/* ExpiryAI – batch tracking, demand forecast, risk prediction, dynamic discounts, loss analysis.
   Pure client-side. Data lives in localStorage. */
const $=s=>document.querySelector(s),$$=s=>document.querySelectorAll(s);
const LS=(k,d)=>{try{const v=JSON.parse(localStorage.getItem(k));return v==null?d:v}catch(e){return d}};
let P=LS('prods',[]),S=LS('sales',{}),W=LS('writeoffs',[]),C=LS('contact',{}),CFG=Object.assign({elasticity:1.6,costPct:70},LS('cfg',{}));
const save=()=>{try{localStorage.setItem('prods',JSON.stringify(P));localStorage.setItem('sales',JSON.stringify(S));localStorage.setItem('writeoffs',JSON.stringify(W));localStorage.setItem('cfg',JSON.stringify(CFG))}catch(e){}};
const uid=()=>Math.random().toString(36).slice(2,9);
const pad=n=>String(n).padStart(2,'0');
const ymd=d=>d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
const pd=s=>new Date(s+'T00:00:00');
const today=()=>{const d=new Date();d.setHours(0,0,0,0);return d};
const addDays=(d,n)=>{const x=new Date(d);x.setDate(x.getDate()+n);return x};
const days=p=>Math.round((pd(p.expiry)-today())/864e5);
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const inr=n=>'₹'+Math.round(n).toLocaleString('en-IN');
const sk=p=>(p.barcode||p.name)+'|'+p.branch;
const byExp=(a,b)=>a.expiry.localeCompare(b.expiry);
const sum=(a,f)=>a.reduce((s,x)=>s+f(x),0);
const tbl=(h,rows)=>rows.length?`<div style="overflow:auto"><table><tr>${h.map(x=>`<th>${x}</th>`).join('')}</tr>${rows.map(r=>`<tr>${r.map(c=>`<td>${c}</td>`).join('')}</tr>`).join('')}</table></div>`:'<p class="muted">No data</p>';
const tag=d=>d<0?'<span class="tag r">Expired</span>':d<=3?`<span class="tag r">${d}d</span>`:d<=7?`<span class="tag o">${d}d</span>`:`<span class="tag g">${d}d</span>`;
const lvlTag=(l,t)=>`<span class="tag ${{High:'r',Medium:'o',Low:'y',Safe:'g'}[l]}">${t||l}</span>`;
const autoBatch=p=>'B'+String(p.expiry||'').replace(/-/g,'').slice(2);

/* ---------- migration of older saved data ---------- */
P.forEach(p=>{p.id=p.id||uid();p.quantity=+p.quantity||0;p.price=+p.price||0;p.batch=p.batch||autoBatch(p);p.disc=+p.disc||0;
 if(p.cost==null||isNaN(+p.cost)){p.cost=+(p.price*CFG.costPct/100).toFixed(2);p.costEst=1}p.cost=+p.cost;p.sales=p.sales==null?1:+p.sales});

/* ---------- statistics helpers ---------- */
const erf=x=>{const s=Math.sign(x);x=Math.abs(x);const t=1/(1+.3275911*x);return s*(1-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-.284496736)*t+.254829592)*t*Math.exp(-x*x))};
const Phi=z=>.5*(1+erf(z/Math.SQRT2)),phi=z=>Math.exp(-z*z/2)/Math.sqrt(2*Math.PI);
/* E[max(D-a,0)] for D~N(mu,sg) */
const Lf=(a,mu,sg)=>{if(sg<1e-9)return Math.max(mu-a,0);const z=(a-mu)/sg;return sg*(phi(z)-z*(1-Phi(z)))};

/* ---------- 2. DEMAND FORECASTING ---------- */
const histOf=k=>Object.entries(S[k]||{}).map(([d,q])=>({d,q:+q})).sort((a,b)=>a.d.localeCompare(b.d));
function buildModel(hist,fb){
 const n=hist.length;
 if(n<7){const m=fb;return{method:'Average daily sales (add 7+ days of history for a smarter forecast)',n,sigma:Math.max(m*.35,.2),f:()=>m,smart:false}}
 const mean=sum(hist,h=>h.q)/n,ws=Array(7).fill(0),wn=Array(7).fill(0);
 hist.forEach(h=>{const w=pd(h.d).getDay();ws[w]+=h.q;wn[w]++});
 let idx=ws.map((s,i)=>!wn[i]||!mean?1:1+((s/wn[i])/mean-1)*wn[i]/(wn[i]+2)); // shrunk weekday index
 const im=sum(idx,x=>x)/7;idx=idx.map(x=>x/im);
 const ds=hist.map(h=>h.q/idx[pd(h.d).getDay()]);                              // de-seasonalised
 let L=ds[0];ds.forEach((v,i)=>{if(i)L=.3*v+.7*L});                             // EWMA level
 const tail=ds.slice(-14),tn=tail.length,tx=(tn-1)/2,ty=sum(tail,x=>x)/tn;let num=0,den=0;
 tail.forEach((v,i)=>{num+=(i-tx)*(v-ty);den+=(i-tx)**2});
 let slope=den?num/den:0;slope=Math.max(-.05*L,Math.min(.05*L,slope));        // bounded trend
 const dm=sum(ds,x=>x)/n,sd=Math.sqrt(sum(ds,v=>(v-dm)**2)/Math.max(n-1,1)),last=pd(hist[n-1].d);
 return{method:'Weekday seasonality + EWMA level + damped trend',n,sigma:Math.max(sd,.2),idx,
  f:date=>{const t=Math.max(0,Math.round((date-last)/864e5));return Math.max(0,L+slope*Math.min(t,14)*.5)*idx[date.getDay()]}}}
function backtest(hist){if(hist.length<14)return null;const m=buildModel(hist.slice(0,-7),1);let e=0,a=0;
 hist.slice(-7).forEach(h=>{e+=Math.abs(m.f(pd(h.d))-h.q);a+=h.q});return a?Math.max(0,1-e/a):null}
const MD={};
function getModel(k){if(MD[k])return MD[k];
 const arr=P.filter(p=>sk(p)===k),fb=arr.length?Math.max(...arr.map(p=>p.sales)):1,hist=histOf(k),M=buildModel(hist,fb);
 const t0=today(),H=400,pre=[0];for(let i=0;i<H;i++)pre.push(pre[i]+M.f(addDays(t0,i)));
 M.cum=h=>pre[Math.min(Math.max(Math.round(h),0),H)];M.hist=hist;M.fb=fb;return MD[k]=M}

/* ---------- 3 & 4. RISK PREDICTION + DYNAMIC DISCOUNT ---------- */
const mult=d=>d>=100?1:Math.pow(1/(1-d/100),CFG.elasticity);   // demand uplift from a discount
let AN=[];
function analyze(){
 Object.keys(MD).forEach(k=>delete MD[k]);
 const groups={};P.forEach(p=>(groups[sk(p)]=groups[sk(p)]||[]).push(p));const res=[];
 for(const [k,arr] of Object.entries(groups)){
  const M=getModel(k);let prevSold=0;                                  // expected units earlier-expiring batches already sold (FEFO)
  arr.filter(p=>days(p)>=0).sort(byExp).forEach((p,rank)=>{
   const h=Math.max(days(p),1),mu=M.cum(h),sg=M.sigma*Math.sqrt(h),q=p.quantity;
   const ev=d=>{const m=mult(d),a=mu*m,s=sg*m,sold=Math.min(q,Math.max(0,Lf(prevSold,a,s)-Lf(prevSold+q,a,s)));
    const prob=s<1e-9?(a<prevSold+q?1:0):Phi((prevSold+q-a)/s);return{sold,unsold:q-sold,prob}};
   const cur=ev(p.disc);
   let bestD=0,bestE=ev(0),bestRev=bestE.sold*p.price;
   for(let d=5;d<=70;d+=5){const e=ev(d),r=e.sold*p.price*(1-d/100);if(r>bestRev*1.01+.5){bestD=d;bestE=e;bestRev=r}}
   const curRev=cur.sold*p.price*(1-p.disc/100);let recD=p.disc,rec=cur,gain=0;
   if(bestD!==p.disc&&bestRev-curRev>Math.max(1,.02*curRev)){recD=bestD;rec=bestE;gain=bestRev-curRev}
   const uPct=q?cur.unsold/q:0,score=Math.round(100*(.5*uPct+.5*cur.prob)),level=score>=60?'High':score>=30?'Medium':score>=10?'Low':'Safe';
   res.push({p,k,days:days(p),h,mu,rank:rank+1,sold:cur.sold,unsold:cur.unsold,uPct,prob:cur.prob,score,level,recD,recUnsold:rec.unsold,gain,curRev});
   prevSold+=cur.sold});
 }
 AN=res;return res}
const anOf=p=>AN.find(a=>a.p===p);
const expiredBatches=()=>P.filter(p=>days(p)<0);

/* ---------- charts ---------- */
function bars(vals,labels,o={}){const w=o.w||640,h=o.h||190,m={l:44,r:8,t:10,b:26},iw=w-m.l-m.r,ih=h-m.t-m.b,mx=Math.max(...vals,1),n=vals.length,bw=iw/n,fmt=o.fmt||(v=>Math.round(v));
 let s=`<svg viewBox="0 0 ${w} ${h}" class="chart" role="img" aria-label="${esc(o.label||'chart')}">`;
 [0,.5,1].forEach(f=>{const y=m.t+ih*(1-f);s+=`<line x1="${m.l}" x2="${w-m.r}" y1="${y}" y2="${y}" class="gl"/><text x="${m.l-5}" y="${y+4}" text-anchor="end" class="ax">${fmt(mx*f)}</text>`});
 vals.forEach((v,i)=>{const bh=ih*v/mx,x=m.l+i*bw+bw*.12;
  s+=`<rect x="${x}" y="${m.t+ih-bh}" width="${bw*.76}" height="${Math.max(bh,0)}" rx="2" style="fill:${o.colors?o.colors[i]:'var(--b)'}"><title>${esc(labels[i])}: ${fmt(v)}</title></rect>`;
  if(n<=16||i%Math.ceil(n/10)==0)s+=`<text x="${x+bw*.38}" y="${h-8}" text-anchor="middle" class="ax">${esc(labels[i])}</text>`});
 return s+'</svg>'}

/* ---------- render ---------- */
function render(){
 analyze();
 const live=P.filter(p=>days(p)>=0),near=live.filter(p=>days(p)<=7).sort(byExp),exp=expiredBatches();
 const realized=sum(exp,p=>p.quantity*p.cost)+sum(W,w=>w.qty*w.cost);
 const expLoss=sum(AN,a=>a.unsold*a.p.cost),recov=sum(AN,a=>a.gain);
 $('#cTotal').textContent=P.length;$('#cNear').textContent=near.length;$('#cExp').textContent=exp.length;
 $('#cLoss').textContent=Math.round(realized).toLocaleString('en-IN');$('#cExpLoss').textContent=Math.round(expLoss).toLocaleString('en-IN');$('#cRec').textContent=Math.round(recov).toLocaleString('en-IN');
 const row=p=>[esc(p.name),esc(p.branch),esc(p.batch),p.quantity,p.expiry,tag(days(p))];
 $('#nearT').innerHTML=tbl(['Product','Branch','Batch','Qty','Expiry','Left'],near.map(row));
 $('#expT').innerHTML=tbl(['Product','Branch','Batch','Qty','Expiry','Status'],exp.map(row));
 $('#topRisk').innerHTML=tbl(['Product','Batch','Left','Risk','Exp. unsold'],[...AN].sort((a,b)=>b.score-a.score).filter(a=>a.score>=10).slice(0,5).map(a=>[esc(a.p.name)+' <span class="muted">'+esc(a.p.branch)+'</span>',esc(a.p.batch),a.days+'d',lvlTag(a.level,a.score),Math.round(a.unsold)+' units']));
 renderBatches();renderForecast();renderRisk();renderFinance();
 $('#fefoT').innerHTML=tbl(['#','Product','Branch','Batch','Qty','Expiry','Action'],[...live].sort(byExp).map((p,i)=>[i+1,esc(p.name),esc(p.branch),esc(p.batch),p.quantity,p.expiry,days(p)<=7?'⬆ Move to FRONT':'Normal']));
 renderReports(realized);alerts();
}

/* 1. batch-wise tracking */
function renderBatches(){
 const skus=[...new Set(P.map(sk))],q=($('#q').value||'').toLowerCase(),sel=$('#sSku'),old=sel.value;
 sel.innerHTML=skus.map(k=>`<option value="${esc(k)}">${esc(skuName(k))}</option>`).join('')||'<option value="">(add stock first)</option>';if(skus.includes(old))sel.value=old;
 let html='';
 skus.forEach(k=>{const arr=P.filter(p=>sk(p)===k).sort(byExp);
  if(q&&!arr.some(p=>(p.name+p.barcode+p.batch+p.branch).toLowerCase().includes(q)))return;
  const liveQ=sum(arr.filter(p=>days(p)>=0),p=>p.quantity),next=arr.find(p=>days(p)>=0);
  html+=`<div class="sku"><div class="skuh"><b>${esc(arr[0].name)}</b> <span class="muted">${esc(arr[0].branch)} · barcode ${esc(arr[0].barcode||'–')}</span><span class="muted">${arr.length} batch${arr.length>1?'es':''} · ${liveQ} units in date${next?' · next expiry '+next.expiry:''}</span></div>`+
  tbl(['Sell order','Batch','Qty','Expiry','Left','Cost / Price','Risk','Discount','Actions'],arr.map(p=>{const a=anOf(p),d=days(p);
   return[a?'#'+a.rank:'–',esc(p.batch),p.quantity,p.expiry,tag(d),'₹'+p.cost+(p.costEst?'*':'')+' / ₹'+p.price,a?lvlTag(a.level,a.score+'% '+a.level):'–',p.disc?p.disc+'%':'–',
    `<a href="#" data-act="${d<0?'wo':'del'}" data-id="${p.id}">${d<0?'🗑 Write off':'✖ Remove'}</a>`]}))+'</div>'});
 $('#allT').innerHTML=html||'<p class="muted">No batches yet. Add stock or load demo data.</p>';
}
const skuName=k=>{const p=P.find(x=>sk(x)===k);return p?p.name+' – '+p.branch+' ('+(p.barcode||'no barcode')+')':k.replace('|',' – ')};

/* 2. forecast tab */
let fSel='';
function renderForecast(){
 const keys=[...new Set([...P.map(sk),...Object.keys(S)])],sel=$('#fSel');
 sel.innerHTML=keys.map(k=>`<option value="${esc(k)}">${esc(skuName(k))}</option>`).join('');
 if(!keys.includes(fSel))fSel=keys[0]||'';sel.value=fSel;
 if(!fSel){$('#fCards').innerHTML='';$('#fChart').innerHTML='<p class="muted">Add stock or import sales history to see a forecast.</p>';$('#fTbl').innerHTML='';$('#planT').innerHTML='<p class="muted">No data</p>';return}
 const M=getModel(fSel),t0=today(),fut=[...Array(14)].map((_,i)=>M.f(addDays(t0,i))),h=M.hist.slice(-14),acc=backtest(M.hist);
 $('#fCards').innerHTML=`<div class="card"><small>Next 7 days</small><b>${Math.round(sum(fut.slice(0,7),x=>x))}</b></div><div class="card"><small>Next 14 days</small><b>${Math.round(sum(fut,x=>x))}</b></div><div class="card"><small>History days</small><b>${M.n}</b></div><div class="card ${acc==null?'':'good'}"><small>Backtest accuracy</small><b>${acc==null?'–':Math.round(acc*100)+'%'}</b></div>`;
 const vals=[...h.map(x=>x.q),...fut],labs=[...h.map(x=>x.d.slice(5)),...fut.map((_,i)=>ymd(addDays(t0,i)).slice(5))],cols=vals.map((_,i)=>i<h.length?'#90a4ae':'var(--b)');
 $('#fChart').innerHTML='<p class="muted">Method: '+esc(M.method)+'. Grey = recent actual sales, blue = forecast.</p>'+bars(vals,labs,{colors:cols,label:'Sales history and forecast',w:760});
 $('#fTbl').innerHTML=tbl(['Date','Day','Forecast units','80% range'],fut.map((v,i)=>{const d=addDays(t0,i),lo=Math.max(0,v-1.28*M.sigma),hi=v+1.28*M.sigma;return[ymd(d),d.toLocaleDateString('en',{weekday:'short'}),v.toFixed(1),lo.toFixed(0)+' – '+hi.toFixed(0)]}));
 // stock planning per SKU
 const rows=[...new Set(P.map(sk))].map(k=>{const m=getModel(k),dm=m.cum(14),safety=1.28*m.sigma*Math.sqrt(14),A=AN.filter(a=>a.k===k);
  const live=P.filter(p=>sk(p)===k&&days(p)>=0),usable=sum(live,p=>{const a=anOf(p);return days(p)>14||!a?p.quantity:a.sold});
  const need=dm+safety,order=Math.ceil(Math.max(0,need-usable));
  return[esc(skuName(k)),sum(live,p=>p.quantity),Math.round(usable),Math.round(dm),Math.round(safety),order>0?`<span class="tag o">Order +${order}</span>`:usable>need*2.2?'<span class="tag r">Reduce ordering</span>':'<span class="tag g">OK</span>']});
 $('#planT').innerHTML=tbl(['Product','In stock','Sellable before expiry','14-day demand','Safety stock','Recommendation'],rows);
}

/* 3&4 risk + discount tab */
function renderRisk(){
 $('#elas').value=CFG.elasticity;
 $('#riskT').innerHTML=tbl(['Product','Branch','Batch','Days left','Qty','Forecast demand','Exp. unsold','P(expires with stock)','Risk'],
  [...AN].sort((a,b)=>b.score-a.score).map(a=>[esc(a.p.name),esc(a.p.branch),esc(a.p.batch),a.days,a.p.quantity,Math.round(a.mu),Math.round(a.unsold)+' ('+Math.round(a.uPct*100)+'%)',Math.round(a.prob*100)+'%',lvlTag(a.level,a.score+' · '+a.level)]));
 const R=AN.filter(a=>a.recD!==a.p.disc);
 $('#discT').innerHTML=tbl(['Product','Branch','Batch','Days left','Price','Now','Suggested','New price','Unsold units','Revenue gain',''],
  R.map(a=>{const p=a.p,below=p.price*(1-a.recD/100)<p.cost;return[esc(p.name),esc(p.branch),esc(p.batch),a.days,'₹'+p.price,p.disc+'%',`<b>${a.recD}%</b>`,'₹'+(p.price*(1-a.recD/100)).toFixed(2)+(below?' <span class="tag y" title="Below cost – still cheaper than writing off">below cost</span>':''),Math.round(a.unsold)+' → '+Math.round(a.recUnsold),a.gain>0?'+'+inr(a.gain):'–',`<a href="#" data-act="apply" data-id="${p.id}">Apply</a>`]}))+
  (AN.some(a=>a.p.disc)?'<p class="muted">Active discounts are included in the risk scores above. Set a batch\'s discount back to 0 from the batch list by removing it, or apply the suggestion again.</p>':'');
}

/* 5. financial loss */
function finData(){
 const exp=expiredBatches(),byB={};
 const B=b=>byB[b]=byB[b]||{stock:0,exp:0,wo:0,expLoss:0,after:0};
 P.forEach(p=>{if(days(p)>=0)B(p.branch).stock+=p.quantity*p.cost;else B(p.branch).exp+=p.quantity*p.cost});
 W.forEach(w=>B(w.branch).wo+=w.qty*w.cost);
 AN.forEach(a=>{B(a.p.branch).expLoss+=a.unsold*a.p.cost;B(a.p.branch).after+=a.recUnsold*a.p.cost});
 return{exp,byB,realized:sum(exp,p=>p.quantity*p.cost)+sum(W,w=>w.qty*w.cost),retail:sum(exp,p=>p.quantity*p.price)+sum(W,w=>w.qty*w.price),
  expLoss:sum(AN,a=>a.unsold*a.p.cost),after:sum(AN,a=>a.recUnsold*a.p.cost),gain:sum(AN,a=>a.gain)}}
function renderFinance(){
 const F=finData();
 $('#finCards').innerHTML=`<div class="card bad"><small>Realized loss (cost)</small><b>${inr(F.realized)}</b></div><div class="card bad"><small>Lost retail value</small><b>${inr(F.retail)}</b></div><div class="card warn"><small>Expected loss if no action</small><b>${inr(F.expLoss)}</b></div><div class="card good"><small>Expected loss after discounts</small><b>${inr(F.after)}</b></div><div class="card good"><small>Revenue recovered by discounts</small><b>${inr(F.gain)}</b></div>`;
 const wk=Array(8).fill(0);AN.forEach(a=>wk[Math.min(7,Math.floor(a.days/7))]+=a.unsold*a.p.cost);
 $('#finChart').innerHTML=bars(wk,wk.map((_,i)=>i==7?'Wk8+':'Wk'+(i+1)),{fmt:v=>'₹'+Math.round(v),label:'Expected loss by week'});
 $('#finBranch').innerHTML=tbl(['Branch','Stock value','Expired','Written off','Expected loss','After discount'],Object.entries(F.byB).map(([b,x])=>[esc(b),inr(x.stock),inr(x.exp),inr(x.wo),inr(x.expLoss),inr(x.after)]));
 const drivers=[...AN.map(a=>({n:a.p.name,br:a.p.branch,b:a.p.batch,t:'Expected',v:a.unsold*a.p.cost,u:a.unsold,d:a.days})),...F.exp.map(p=>({n:p.name,br:p.branch,b:p.batch,t:'Expired',v:p.quantity*p.cost,u:p.quantity,d:days(p)}))].filter(x=>x.v>0).sort((a,b)=>b.v-a.v).slice(0,10);
 $('#finTop').innerHTML=tbl(['Product','Branch','Batch','Type','Units','Loss (cost)'],drivers.map(x=>[esc(x.n),esc(x.br),esc(x.b),x.t=='Expired'?'<span class="tag r">Expired</span>':'<span class="tag o">Expected</span>',Math.round(x.u),inr(x.v)]));
 $('#finLedger').innerHTML=tbl(['Date','Product','Branch','Batch','Qty','Loss (cost)'],W.slice().reverse().map(w=>[w.date,esc(w.name),esc(w.branch),esc(w.batch),w.qty,inr(w.qty*w.cost)]));
}
function renderReports(){
 const br={};P.forEach(p=>{const b=br[p.branch]=br[p.branch]||{n:0,e:0,l:0,t:0,x:0};b.t++;if(days(p)<0){b.e++;b.l+=p.quantity*p.cost}else if(days(p)<=7)b.n++});
 W.forEach(w=>{const b=br[w.branch]=br[w.branch]||{n:0,e:0,l:0,t:0,x:0};b.l+=w.qty*w.cost});
 AN.forEach(a=>{const b=br[a.p.branch];b.x+=a.unsold*a.p.cost});
 window.rep=Object.entries(br);
 $('#repT').innerHTML=tbl(['Branch','Batches','Near expiry','Expired','Realized loss ₹','Expected loss ₹'],rep.map(([k,b])=>[esc(k),b.t,b.n,b.e,b.l.toFixed(0),b.x.toFixed(0)]));
}

/* notifications */
function alerts(){const A=P.filter(p=>[7,3,2,1].includes(days(p))),H=AN.filter(a=>a.level=='High'&&![7,3,2,1].includes(a.days)).map(a=>a.p);
 $('#noteT').innerHTML=tbl(['Product','Branch','Batch','Days left','Reason','Send'],[...A.map(p=>[p,'Expiring in '+days(p)+' day(s)']),...H.map(p=>[p,'High expiry risk'])].map(([p,why])=>{const m=`ALERT: ${p.name} (${p.branch}, batch ${p.batch}) – ${why}. Expires in ${days(p)} day(s). Qty: ${p.quantity}`;
  return[esc(p.name),esc(p.branch),esc(p.batch),days(p),why,`<a target="_blank" rel="noopener" href="mailto:${encodeURIComponent(C.mail||'')}?subject=Expiry Alert&body=${encodeURIComponent(m)}">📧 Email</a> | <a target="_blank" rel="noopener" href="https://wa.me/${(C.wa||'').replace(/\D/g,'')}?text=${encodeURIComponent(m)}">💬 WhatsApp</a>`]}));
 try{if(A.length&&window.Notification&&Notification.permission==='granted'&&!sessionStorage.n){sessionStorage.n=1;new Notification('ExpiryAI',{body:A.length+' batch(es) expiring in 7/3/2/1 days'})}}catch(e){}}

/* ---------- actions ---------- */
document.addEventListener('click',e=>{const a=e.target.closest('[data-act]');if(!a)return;e.preventDefault();
 const id=a.dataset.id,i=P.findIndex(p=>p.id===id);if(i<0)return;const p=P[i];
 if(a.dataset.act==='del'){if(confirm('Remove this batch?'))P.splice(i,1)}
 else if(a.dataset.act==='wo'){W.push({date:ymd(today()),name:p.name,branch:p.branch,batch:p.batch,qty:p.quantity,cost:p.cost,price:p.price});P.splice(i,1)}
 else if(a.dataset.act==='apply'){const r=AN.find(x=>x.p===p);if(r)p.disc=r.recD}
 save();render()});
function addBatch(d){ // add or update (same product+branch+batch+expiry)
 const p={id:uid(),name:d.name,barcode:d.barcode||'',branch:d.branch,batch:d.batch||'',quantity:+d.quantity,price:+d.price,expiry:d.expiry,sales:d.sales===''||d.sales==null?1:+d.sales,disc:0};
 p.batch=p.batch||autoBatch(p);
 if(d.cost===''||d.cost==null||isNaN(+d.cost)){p.cost=+(p.price*CFG.costPct/100).toFixed(2);p.costEst=1}else p.cost=+d.cost;
 const ex=P.find(x=>sk(x)===sk(p)&&x.batch===p.batch&&x.expiry===p.expiry);
 if(ex){Object.assign(ex,{quantity:p.quantity,price:p.price,cost:p.cost,costEst:p.costEst,sales:p.sales})}else P.push(p)}
$('#f').onsubmit=e=>{e.preventDefault();addBatch(Object.fromEntries(new FormData(e.target)));save();e.target.reset();$('#f').sales.value=1;render()};
const parseCSV=t=>{const rows=[];let r=[],c='',q=false;for(let i=0;i<t.length;i++){const ch=t[i];
 if(q){if(ch=='"'){if(t[i+1]=='"'){c+='"';i++}else q=false}else c+=ch}else if(ch=='"')q=true;else if(ch==','){r.push(c);c=''}
 else if(ch=='\n'||ch=='\r'){if(ch=='\r'&&t[i+1]=='\n')i++;r.push(c);c='';if(r.some(x=>x.trim()))rows.push(r);r=[]}else c+=ch}
 r.push(c);if(r.some(x=>x.trim()))rows.push(r);return rows.map(x=>x.map(y=>y.trim()))};
const ALIAS={name:'name',product:'name',barcode:'barcode',branch:'branch',batch:'batch',batch_no:'batch',batch_id:'batch',quantity:'quantity',qty:'quantity',price:'price',selling_price:'price',cost:'cost',cost_price:'cost',expiry:'expiry',expiry_date:'expiry',avg_daily_sales:'sales',sales:'sales',date:'date'};
const readCSV=(file,cb)=>{const r=new FileReader();r.onload=()=>{const rows=parseCSV(String(r.result).replace(/^﻿/,''));if(rows.length<2)return alert('CSV has no data rows');
 const hd=rows[0].map(h=>ALIAS[h.toLowerCase().replace(/[\s-]+/g,'_')]||h.toLowerCase());cb(rows.slice(1).map(c=>Object.fromEntries(hd.map((h,i)=>[h,c[i]]))))};r.readAsText(file)};
const okDate=s=>/^\d{4}-\d{2}-\d{2}$/.test(s||'')&&!isNaN(pd(s));
$('#csv').onchange=e=>{if(!e.target.files[0])return;readCSV(e.target.files[0],rows=>{let ok=0,bad=0;
 rows.forEach(d=>{if(d.name&&d.branch&&okDate(d.expiry)&&!isNaN(+d.quantity)&&d.quantity!==''&&!isNaN(+d.price)&&d.price!==''){addBatch(d);ok++}else bad++});
 save();render();alert('Imported '+ok+' batch(es)'+(bad?', skipped '+bad+' invalid row(s)':'')+' ✔');e.target.value=''})};
$('#hist').onchange=e=>{if(!e.target.files[0])return;readCSV(e.target.files[0],rows=>{let ok=0,bad=0;
 rows.forEach(d=>{const k=P.find(p=>(p.barcode&&p.barcode===d.barcode&&p.branch===d.branch)||(!d.barcode&&p.name===d.name&&p.branch===d.branch)),key=k?sk(k):(d.barcode||d.name)+'|'+d.branch;
  if(d.branch&&okDate(d.date)&&!isNaN(+d.qty)&&d.qty!==undefined){(S[key]=S[key]||{})[d.date]=+d.qty;ok++}else bad++});
 save();render();alert('Imported '+ok+' sales row(s)'+(bad?', skipped '+bad:'')+' ✔');e.target.value=''})};
$('#sDate').value=ymd(today());
$('#sf').onsubmit=e=>{e.preventDefault();const k=$('#sSku').value,date=$('#sDate').value;let q=+$('#sQty').value,sold=0;if(!k||!q||!date)return;
 P.filter(p=>sk(p)===k&&days(p)>=0&&p.quantity>0).sort(byExp).forEach(p=>{const t=Math.min(q,p.quantity);p.quantity-=t;q-=t;sold+=t});
 (S[k]=S[k]||{})[date]=((S[k]||{})[date]||0)+sold;
 P=P.filter(p=>p.quantity>0||days(p)<0); save();render();$('#sMsg').textContent=`Recorded ${sold} unit(s), taken from the earliest-expiry batch first.`+(q>0?` ${q} requested unit(s) were not in stock.`:'');$('#sQty').value=''};
$('#q').oninput=renderBatches;
$('#fSel').onchange=e=>{fSel=e.target.value;renderForecast()};
$('#elas').onchange=e=>{CFG.elasticity=Math.min(4,Math.max(.5,+e.target.value||1.6));save();render()};
$('#clearAll').onclick=()=>{if(confirm('Delete ALL batches, sales history and write-offs from this browser?')){P=[];S={};W=[];save();render()}};
$('#demo').onclick=()=>{if(P.length&&!confirm('Add demo data to your existing data?'))return;
 const t=today();let seed=7;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647,wf=[1.3,.9,.9,.95,1,1.1,1.3];
 const items=[['Milk 500ml','8901001','Chennai',30,[['M-101',18,2],['M-102',40,6]],5,26],['Bread','8901002','Chennai',40,[['BR-55',25,2]],6,30],
  ['Paracetamol','8901003','Madurai',15,[['PCM-9',100,40],['PCM-10',60,150]],3,9],['Curd 200g','8901004','Madurai',25,[['C-77',30,4]],4,18],
  ['Biscuits','8901005','Chennai',10,[['BS-3',200,90]],8,6.5],['Cake','8901006','Coimbatore',350,[['CK-12',12,3]],1,240],
  ['Cheese Slice','8901007','Coimbatore',120,[['CH-4',20,9],['CH-5',30,35]],2,85],['Juice 1L','8901008','Chennai',90,[['J-21',60,12]],4,58]];
 items.forEach(([name,barcode,branch,price,bs,avg,cost])=>{bs.forEach(([batch,quantity,off])=>addBatch({name,barcode,branch,batch,quantity,price,cost,expiry:ymd(addDays(t,off)),sales:avg}));
  const k=barcode+'|'+branch;S[k]=S[k]||{};for(let i=35;i>=1;i--){const d=addDays(t,-i);S[k][ymd(d)]=Math.max(0,Math.round(avg*wf[d.getDay()]*(.75+.5*rnd())))}});
 save();render()};
$$('nav a').forEach(a=>a.onclick=()=>{$$('nav a,.tab').forEach(x=>x.classList.remove('on'));a.classList.add('on');$('#'+a.dataset.t).classList.add('on')});
$('#save').onclick=()=>{C={mail:$('#mail').value,wa:$('#wa').value};localStorage.setItem('contact',JSON.stringify(C));alerts()};
$('#mail').value=C.mail||'';$('#wa').value=C.wa||'';
$('#perm').onclick=()=>window.Notification&&Notification.requestPermission().then(alerts);
const dlCSV=(rows,name)=>{const t=rows.map(r=>r.map(c=>/[",\n]/.test(String(c))?'"'+String(c).replace(/"/g,'""')+'"':c).join(',')).join('\n');const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([t],{type:'text/csv'}));a.download=name;a.click()};
$('#dl').onclick=()=>dlCSV([['Branch','Batches','Near expiry','Expired','Realized loss','Expected loss'],...rep.map(([k,b])=>[k,b.t,b.n,b.e,b.l.toFixed(0),b.x.toFixed(0)])],'expiry_report.csv');
$('#dlB').onclick=()=>dlCSV([['Product','Barcode','Branch','Batch','Qty','Expiry','Days left','Cost','Price','Discount %','Risk score','Risk','Expected unsold','Suggested discount %'],...P.map(p=>{const a=anOf(p);return[p.name,p.barcode,p.branch,p.batch,p.quantity,p.expiry,days(p),p.cost,p.price,p.disc,a?a.score:'',a?a.level:'Expired',a?a.unsold.toFixed(1):p.quantity,a?a.recD:'']})],'batch_report.csv');
$('#dlFin').onclick=()=>{const F=finData();dlCSV([['Branch','Stock value (cost)','Expired loss','Written off','Expected loss','Expected loss after discounts'],...Object.entries(F.byB).map(([b,x])=>[b,x.stock.toFixed(0),x.exp.toFixed(0),x.wo.toFixed(0),x.expLoss.toFixed(0),x.after.toFixed(0)])],'financial_loss.csv')};
$('#scan').onclick=async()=>{if(!('BarcodeDetector' in window))return alert('Barcode scan not supported in this browser. Use Chrome (Android/desktop) or a USB scanner – it types into the Barcode field.');
 try{const v=$('#vid');v.hidden=false;v.srcObject=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}});await v.play();const bd=new BarcodeDetector();
 const t=setInterval(async()=>{const r=await bd.detect(v);if(r.length){$('#bc').value=r[0].rawValue;clearInterval(t);v.srcObject.getTracks().forEach(x=>x.stop());v.hidden=true}},400)}catch(err){alert('Camera not available')}};
render();

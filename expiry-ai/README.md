# ExpiryAI – Smart Expiry Monitoring
Open index.html in Chrome (or run: python3 -m http.server 8000 → http://localhost:8000).
Data is stored in browser localStorage. Click **Add Stock → ✨ Load demo data** for an instant tour, or upload sample.csv (+ sample_sales.csv on the Demand Forecast tab).

## Features
| # | Feature | Where | How it works |
|---|---------|-------|--------------|
| 1 | Batch-wise expiry tracking | Add Stock, Batches | Every stock row is a batch (batch no., qty, expiry, cost, price) grouped by product+branch. "Record a sale" deducts stock First-Expiry-First-Out. Expired batches can be written off to a ledger. |
| 2 | Demand forecasting | Demand Forecast | Per product+branch from sales history: weekday seasonality + EWMA level + damped trend, 80% range, 7-day backtest accuracy. Falls back to avg daily sales when <7 days of history. Also gives 14-day order / reduce-ordering advice with safety stock. |
| 3 | Dynamic discount recommendation | Risk & Discounts | Tests discounts 0–70% per batch with a price-elasticity demand lift (editable) and picks the one with the best expected revenue. Recomputed on every change; "Apply" sets it on the batch. |
| 4 | Expiry risk prediction | Risk & Discounts, Dashboard | Simulates FEFO sell-down of each batch against forecast demand (normal approximation) → expected unsold units, probability of expiring with stock, 0–100 score (Safe/Low/Medium/High). |
| 5 | Financial loss analysis | Financial Loss, Reports | Realized loss (expired + written off, at cost), lost retail value, expected loss with and without discounts, revenue recovered, weekly loss outlook, branch and batch drivers, CSV export. |

## Notes
* CSV columns: name,barcode,branch,batch,quantity,price,cost,expiry_date,avg_daily_sales (batch & cost optional; old files still work). Cost defaults to 70% of price when missing (marked with *).
* Sales CSV: barcode,branch,date,qty.
* A batch is treated as sellable until its expiry date; the model assumes at least 1 selling day.
* Next steps: Node/Flask + MySQL backend, Twilio/WhatsApp Cloud API, SendGrid email, FCM push, Prophet/XGBoost models.

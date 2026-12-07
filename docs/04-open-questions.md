# Phase 5 — What needs your confirmation

Everything below is working with a **safe default**, and each default is a setting or a flagged record — nothing was silently invented. Answers that change stock or purchase figures are marked ★.

| # | Question | What the files show | Default used | Where to change |
|---|---|---|---|---|
| 1 ★ | **What is today’s finished-goods stock per SKU?** | Only 83 Blinkit SKUs have a figure (a hand-typed 83,000 total). No Amazon-only SKU has any. | Missing = 0, flagged ⚠ everywhere. Until entered, most SKUs show *Critical* and the total requirement is **overstated**. | Warehouse → Adjust stock, or SKU Master → Import (“FG Stock (set to)”) |
| 2 ★ | Why does the Amazon sheet round pieces at **0.3** of a box but cartons at **0.2**? | Two different thresholds in `MAIN.1`. | Both reproduced exactly. | Settings → Amazon |
| 3 ★ | What does Blinkit **“Short Qty”** mean? | Column has no definition. | Short **at dispatch** (dispatched = required − short). | Doc 01 #15 — tell us if it is short at receipt |
| 4 ★ | **247 STO lines have no status.** Are they still required? | Blank status and priority. | Counted as *Required* (about 174 still open). | Settings → `blinkit.blank_status_counts_as_required` |
| 5 ★ | **5,000+ Blinkit lines say “Dispatched” but never “Delivered”**, some months old. Real transit or untouched sheet? | They would greatly overstate what is on the road. | Dispatched more than **30 days** ago = stale: shown as an alert, not counted as in transit. | Settings → `blinkit.stale_after_days` |
| 6 ★ | **Sourcing per SKU** — manufacture or buy? | Not in the files. | All *manufacture*. | SKU Master (column “Sourcing”) |
| 7 ★ | **Lead times** (manufacturing and supplier). | Not in the files. | **15 days** placeholder each. | Settings (defaults) or per SKU |
| 8 | **Unit cost** per SKU. | Only selling prices / landing rates exist. | Value shown from landing rate, labelled as such. | SKU Master → Unit cost; Settings → valuation basis |
| 9 ★ | MOQ, safety stock and minimum stock per SKU. | Not in the files. | MOQ 0; safety = 7 days of demand. | SKU Master |
| 10 | 394 Blinkit rows have **no STO number**; 125 Inward rows have **no date**. | Source gaps. | Stored with the batch, listed as “needs attention”, **not** counted. | Import Center → batch rows |
| 11 | One Amazon line is **Dispatched and Cancelled** at once. | Conflict. | Flagged *needs review*; neither counted until someone decides. | Amazon → Shipments (status filter) |
| 12 | Blinkit **warehouse on-hand stock** and **Blinkit sales**. | Not present anywhere. | Warehouse view shows flows only; demand uses dispatches. | — (supply a stock/sales report to improve) |
| 13 | Amazon **daily** sales history. | Only 7/15/30-day totals. | Snapshot-based; daily table stays empty. | Import a sales report later |
| 14 | Which **Amazon FCs** besides `RNFY` should not count as sellable stock? | Only `RNFY` is excluded in the file. | `RNFY` only. | Settings → `amazon.excluded_fc_codes` |
| 15 | **Who may approve** planning, manufacturing and lift Amazon restrictions? | Not stated. | Super Admin only for planning/manufacturing approval; Amazon approve right needed to lift a restriction; Team Members can never approve planning/manufacturing. | Users |
| 16 ★ | **Opening-stock date.** Inward rows dated on/before the stock snapshot are treated as already in the 83,000. | One date for the whole workbook. | Snapshot date you enter on import (default: import day). | Import Center → report date |

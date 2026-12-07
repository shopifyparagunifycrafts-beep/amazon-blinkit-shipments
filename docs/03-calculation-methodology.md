# Phase 4 — Calculation methodology

Every number below is produced by plain TypeScript functions in `src/lib/engine/` (no hidden database maths) and each result carries a **step-by-step trace** (the “How?” button). All constants are rows in `planning_settings`; defaults reproduce the Excel files exactly.

## 1. Demand rate (both channels)

`daily velocity = w7 × (sales7 / 7) + w15 × (sales15 / 15) + w30 × (sales30 / 30)` with weights **0.4 / 0.4 / 0.2** (reverse-engineered from `MAIN.1` and confirmed on 479 SKUs). Weights must add up to 1.

* Amazon uses the 7/15/30-day sales totals of the sales sheet.
* Blinkit has no sales file, so its rate is the same blend of **units dispatched** in the last 7/15/30 days (dispatch date, else delivery date, else STO creation date). Cancelled lines are never counted.

## 2. Amazon replenishment (reproduces `MAIN.1`)

| Excel column | Formula here |
|---|---|
| 30 Days Sale | `velocity × cover days (30)` |
| FBA stock | Σ(`in transit between FC` + `ending balance`) over all FCs |
| RNFY exclude | same, **leaving out** FC codes in `amazon.excluded_fc_codes` (default `RNFY`) |
| Recent shipment | Σ qty of lines in status *planned* (created, not dispatched) |
| In transit | Σ qty of lines in status *dispatched* |
| Rq. Qty. | `30-day sale − sellable FBA − recent shipment − in transit` (negative = surplus) |
| Adjust Qty | round **up** to a whole box when the remainder ≥ **0.3** of a box, otherwise down |
| Adjusted Box Qty | boxes = qty / box size, rounded **up** when the fraction ≥ **0.2** |
| Restricted | recommended quantity is forced to 0 and the reason shown |

The two different thresholds (0.3 for pieces, 0.2 for boxes) are in the source; both are settings. See doc 04, question 2.

## 3. Blinkit status model and alerts

* A line is **open requirement** when its status is *Required* (or blank, if `blinkit.blank_status_counts_as_required` = true). Outstanding = `required − dispatched`.
* **In transit** = dispatched, not delivered, and dispatched within `blinkit.stale_after_days` (30). Older, never-closed dispatches are *not* counted as in transit — over 5,000 lines in the workbook are still “Dispatched” — and raise a `stale dispatch` alert instead.
* Alerts (each with its own threshold setting): low stock (`FG < open requirement + 100`), no stock, requirement unfulfilled, STO pending > 7 days, not delivered > 15 days, stale dispatch, appointment expired, short dispatch, pending delivery, cancelled.
* Cancelled is never incoming. Delivered is never also in transit. A line that appears on several sheets is merged to **one** line using the highest status rank (Required < Dispatched < Delivered; Cancelled/Expired are explicit), and a genuine conflict is flagged *needs review*, not guessed.

## 4. Main purchase & manufacturing engine (`planSku`)

Stock that counts is **factory finished goods only**. Amazon FBA and Blinkit warehouse stock are channel stock and never reduce what the factory must make, except as noted for Amazon’s own cover calculation.

```
Lead time          = SKU's manufacturing (or supplier, if sourced by purchase) lead time, else the default setting
Horizon            = max(forecast days (60), lead time)
Net Available      = FG stock − reserved + confirmed incoming (open manufacturing + purchase orders)
                     reserved = manual reservations + Amazon planned (not yet dispatched) quantity
Immediate demand   = Amazon replenishment at cover days (0 if restricted)
                     + open Blinkit STO outstanding (required − dispatched) + manual fixed-quantity override
Projected demand   = Amazon:  max(immediate, velocity × horizon − sellable FBA − in transit − planned)
                   + Blinkit: max(immediate, velocity × horizon − in transit)
                   + Other:   fixed override + daily-rate override × horizon
Safety stock       = max( per `planning.safety_mode` [days × daily demand | SKU fixed qty | larger of both],
                          SKU minimum stock level )
Net Requirement    = Projected demand + Safety stock − Net Available
Recommended        = max(0, Net Requirement) → raised to MOQ → rounded UP to whole boxes (if enabled)
                     → Manufacture, or Purchase when the SKU is sourced by purchase
```

**No double counting**

* Amazon *planned* (not yet dispatched) quantity is removed from Amazon demand **and** held as reserved factory stock (the units are still on the shelf until dispatch) — counted once.
* Dispatched and delivered lines have already left factory stock through the ledger, so they appear in neither demand nor stock.
* Cancelled lines appear nowhere. Restricted Amazon SKUs contribute zero Amazon demand.

**Priority** (all days are settings): *Critical* when something is recommended **and** (immediate demand exceeds net available stock, **or** cover = net available ÷ daily demand is below 7 days); *Urgent* when cover is below lead time + 7 days; *Normal* otherwise; *No Action* when nothing is recommended. *Overstock* when there is stock and cover exceeds 120 days (or there is no demand at all).

**Valuation** = recommended qty × rate. The rate follows `planning.valuation_basis` (unit cost, landing rate or MRP); if that price is missing it falls back to unit cost, then landing rate, and the screen says so. The files contain **no true unit cost**, so until `unit_cost` is entered the value is based on the landing rate (a selling price) and is labelled “not cost”.

## 5. Decisions, orders and stock

1. **Freeze** — today’s recommendation is saved as an immutable run (inputs, settings and trace included).
2. **Decide** — per SKU: approve (quantity may be changed), hold, exclude, with remarks; bulk actions available. The original recommendation is never edited.
3. **Order** — approved decisions become one manufacturing order (and one purchase order for purchase-sourced SKUs).
4. **Receive** — goods receipts post to the ledger (`receipt_mo` / `receipt_po`), can’t exceed the ordered quantity, and move the order to *in progress* then *received*. Received stock and open orders feed back into the next calculation as stock and confirmed incoming.

## 6. How this was tested

Automated tests (`npm test`; they need the two workbooks, paths via `AZ_FILE` / `BL_FILE`, and run against a real Postgres engine):

* **Amazon** — daily velocity for every SKU of `Daily Velocity`; and stock, in-transit, planned, required, rounded quantity and cartons for each SKU against the cached `MAIN.1` values (479 SKUs); both rounding thresholds; restricted SKUs never recommended.
* **Blinkit** — open requirement per SKU equals the workbook's `Alert Stock` “Current Requirement”; the low-stock rule matches its alert column; no source row is dropped silently; a line on several sheets becomes one line; delivered quantity is not inflated by duplicate rows; the known data problems are reported. Alert rules are unit-tested (7-day pending, 15/30-day undelivered and stale, expired appointment, short dispatch, cancelled).
* **Engine & database** — consolidated planning scenarios (no double counting, MOQ, box rounding, priorities, overstock); re-importing the same workbooks leaves every count unchanged; the stock ledger always reconciles to the balances; recommendations cannot be edited; decisions and orders; SKU master import rules; user-management guard rails; permissions for each role.
* **Not tested against the workbook:** the Blinkit `Shipment Status` roll-up sheet, and the consolidated planning engine (the Excel files have no equivalent) — those are covered by the scenario tests above and by the step-by-step trace on every row.

# Phase 1 — Data Dictionary (from the two source workbooks)

Source files (read-only, never modified):
- `AZ SHIPMENT DETAILS .xlsx` (note the space before `.xlsx`) — 15 sheets, 6 hidden
- `BLINKIT INVENTORY REQUIRMENT.xlsx` — 17 sheets, 8 hidden

Both are **Google Sheets exports**. Many cells are `IMPORTRANGE` / `QUERY` / `FILTER` / `UNIQUE` array formulas
(`__xludf.DUMMYFUNCTION`). Cached values are in the file; the formulas cannot be re-run. The importer therefore
imports **cached values only** and the application recalculates all logic itself.

> The sheet list in the brief mixes the two workbooks. `Delivered`, `Cancelled`, `Additional`, `Shipment Status`,
> `Inward`, `Alert Stock`, `Dashboard`, `S.T.O` exist **only in the Blinkit file**. The Amazon file has no Delivered /
> Cancelled / Inward sheets: Amazon delivery and cancellation live as status columns inside `DED3 - Data`.

---

## A. AZ SHIPMENT DETAILS .xlsx

| Sheet | Hidden | Rows | Role | Key columns / logic |
|---|---|---|---|---|
| **Instruction** | no | 6 | Notes | Says Daily Velocity and MAIN are automated; Inventory is pasted from the Amazon report; Restricted SKU is a manual list; cost sheet = `BOX FEB UPDATED`. |
| **Daily Velocity** | no | 532 SKUs | Sales analysis | `A SKU, B Last 7 Day Sale, C Last 15 Day Sale, D Last 30 Day Sale, E Daily Vel., F 40 DAYS=E*40, G 30 DAYS=E*30, H 60 DAYS=E*60`. A–E are `IMPORTRANGE` from an external Google Sheet (`'Daily Vel.'!A:E`). **E is verified to be `0.4*B/7 + 0.4*C/15 + 0.2*D/30` (max error 1.4e-8 over all 532 rows).** |
| **MAIN.1** | no | 567 SKUs | **Live replenishment sheet** | See formula table below. `A ASIN` and `B SKU` imported from external sheet. |
| **Filter View** | no | ~567 | Working copy of MAIN.1 + manual overrides | Same cols A–P, plus `R Manual Changes Qty`, `S Manual Changes Box` (68 rows filled), `T Adjusted Qty = IF(R="",K,R)`, `U Adjusted Box = IF(S="",N,S)`. Totals in R1/S1. |
| **MAIN** | yes | 349 | Older version of MAIN.1 | Had three shipment columns (`1st SM, 2nd, 3nd`) instead of Recent/In-Transit. Superseded. |
| **Inventory** | no | 1,559 rows / 224 SKUs | **Amazon FBA stock report** (pasted) | `MSKU, In Transit Between Warehouses, Ending Warehouse Balance, Location` (FC code: BLR8, DEL5, HYD8 …). 12,734 units total. No `RNFY` rows currently present. |
| **Restricted  SKU** (two spaces) | no | 161 rows (140 unique SKUs — the rest are repeats) | Restriction list | `SKU, Restricted` — every row = `"No Required"`. Used via `VLOOKUP`. |
| **DED3 - Data** | no | 761 lines / 32 shipments / 233 SKUs | **Shipment lines (transactional)** | `Shipment ID, Appointment Date, Appointment Time, SKU, Qty, Box Qty, Dispatched Status, Dispatch Date, Delivered Status`. |
| **DED3 Shipments 26-07** | no | 44 blocks / 994 lines | Wide planning workspace | Side-by-side 4-column blocks: header row = `shipmentId, "Jul 26 (10:00 AM - 10:30 AM)", "9 SKU - 2026 Qty"`, then `SKU, Qty, Box Qty`. Only 30 of 44 IDs exist in `DED3 - Data` → it is a **draft/working copy, not a system of record**. |
| **BOX FEB UPDATED** | no | 580 rows / 577 SKUs | **Product cost / packing master** | `ASIN, SKU, BAU 2026 PRICE, Declared value(per unit) (S/45%), HSN CODE, GST %, BOX` (BOX = units per carton). |
| **New Shipment, Sheet23, Sheet32, Sheet37** | yes | ~100 each | Historical planning snapshots | Earlier planning runs using 30/35/45-day cover; kept as history. Not imported as live data. |
| **60 DAYS REMOVAL** | yes | 0 | Empty | — |

### MAIN.1 column logic (the Amazon replenishment engine)

| Col | Header | Formula (exact) | Meaning |
|---|---|---|---|
| C | Restricted | `VLOOKUP(SKU,'Restricted SKU'!A:B,2)` | `"No Required"` ⇒ do not ship |
| D | RNFY Exclude | `SUMIFS(Inv!B,SKU,loc<>RNFY)+SUMIFS(Inv!C,SKU,loc<>RNFY)` | FBA stock excluding location `RNFY` |
| E | FBA STOCK | `SUMIFS(Inv!B,SKU)+SUMIFS(Inv!C,SKU)` | FBA stock = *in-transit-between-FCs* **+** *ending balance*, all locations |
| F | 30 Days Sale | `VLOOKUP(SKU,'Daily Velocity'!A:G,7)` | = Daily Vel × 30 (a **forecast**, not actual 30-day sales) |
| G | Recent Shipment | `SUMIFS(DED3!Qty, SKU, status<>"Dispatched", status<>"Cancelled")` | Planned shipments **not yet dispatched** |
| H | In Transit | `SUMIFS(DED3!Qty, SKU, status="Dispatched", Delivered<>"Delivered")` | Dispatched but **not yet delivered** |
| I, J | Future Shipment / Rq. Qty. | `F − D − H − G` | Required = 30-day forecast − FBA(ex-RNFY) − in transit − planned |
| K | Adjust Qty | `IF(MOD(J,L)/L>=0.3, CEILING(J,L), FLOOR(J,L))` | Round to box multiple, **0.3 threshold** |
| L | IN BOX | `VLOOKUP(SKU,'BOX FEB UPDATED'!B:G,6)` | Units per carton |
| M | BOX QTY | `J/L` | Fractional cartons |
| N | Adjusted Box Qty | `IF(MOD(M,1)<0.2, ROUNDDOWN, ROUNDUP)` | Round cartons, **0.2 threshold** (different from K — see open questions) |
| O, P | HSN, Declared value | lookups into `BOX FEB UPDATED` | Needed on the shipment manifest |

Observed state: 215 of 567 SKUs have `Rq. Qty > 0`; 134 have `Adjust Qty > 0`; 124 SKUs restricted.

---

## B. BLINKIT INVENTORY REQUIRMENT.xlsx

| Sheet | Hidden | Rows | Role | Notes |
|---|---|---|---|---|
| **Instruction** | no | 4 | Notes | "Do not add columns / raw / delete header / apply protection". |
| **S.T.O** | no | 288 lines / 31 ROs / 11 warehouses | **Open (new) STO lines** | 24 cols: `Expected Date, Created Date, Warehouse Name, SKU, RO Number, Item Code, HSN CODE, Product UPC, Product Description, Grammage, CGST/SGST/IGST/CESS %, Additional CES, Tax Amount, Landing Rate, Quantity, MRP, Total Amount, Status, Priority, Short Qty, Appointment Expiry`. `SKU` is **derived** by `VLOOKUP(UPC → ItemDataBase!A:B)`. `Expected Date` is empty for every row. Only 41 rows have `Status="Required"`/`Priority="Urgent"`; **247 rows have no status**. |
| **Dispatched S.T.O** | no | 5,502 lines / 349 STOs | Dispatched history | Header row only labels some columns. See *Header mismatch* below. Statuses: Dispatched 5,488, Cancelled 13, `CANCLE` (typo) 1. 890 rows have no warehouse (older records). |
| **Delivered** | no | 6,051 lines / 454 STOs | Delivered history | 397,943 units. Contains a literal `TEst` row. 30 rows have `Status=Cancelled` but sheet status `Delivered`. |
| **Cancelled** | no | 1,493 lines / 546 STOs | Cancelled history | `Actual Cancelled` date in col A; col W = Reason (mostly blank; "Urgent" 332). 4 rows still say `Dispatched`. |
| **Appointment Expired** | no | 54 lines / 7 STOs | Expired appointments | All dispatched 2026-09-12, expiry 2026-09-28, sheet-status `Expired`. |
| **Additional** | yes | 83 | Extra dispatched lines | Compact layout (`S.T.O, Item Code, HSN, UPC, …, Status`). All `Dispatched`. |
| **After 7 Day Not Disp.)** | no | formulas | **Alert report** | `QUERY(S.T.O … created < TODAY()-7 and status='Required')`. |
| **After 15 Days (Not Deli.)** | no | formulas | **Alert report** | STOs created between TODAY()-30 and TODAY()-15 and dispatched, whose STO number is **not** in the GRN-received list imported from an external "FMS" Google Sheet. |
| **All Pending (STO)** | no | 533 | Pending from external FMS | `IMPORTRANGE` of an external sheet: `PO number, Delivery location, Mode of Order, Time Delay, Status`. Time Delay arrives as a corrupted 1900-era date (it is really a day count). |
| **Shipment Status** | yes | 3,156 formulas | STO roll-up | per STO: `Shipment Qty, Status, Require Qty, Dispatch Qty, Short Qty = Require − Dispatch`. |
| **Alert Stock** | yes | 5,640 formulas | **Stock alert engine** | `Stock Balance = ItemDataBase!T (Avail. Pcs)`; `Current Requirement = SUMIFS(S.T.O qty, SKU, status="Required")`; **`IF(Stock < Requirement + 100, "Alert Stock", "Good")`** (hard-coded buffer 100). |
| **Dashboard** | no | formulas | Alert + analysis views | `FILTER(Alert Stock where status = Alert)`; `Stock After Requirement = Stock − Requirement`. |
| **Inward** | yes | 278 rows / 153 dated | **Finished goods inward log** | `Inward Date, Item Name, SKU, Qty, Amount (If needed)`. Dates only 2026-01-18 → 2026-02-09; 242,010 units; amount never filled. |
| **ItemDataBase** | no | 154 UPC rows | **Blinkit product master + FG stock** | Left block (A–N): `UPC, SKU, ITEM CODE, SKU, BOX L/B/H/W, VW, DW, PKG` (carton dims, pcs per carton). Middle (P): warehouse names list (34). Right block (R–T): **`FG - Item Name, SKU, Avail. Pcs`** (125 rows, 83,000 units). `A,B,C,E,F,L…` are `IMPORTRANGE` from an external master. |
| **Took a SS / Sheet12** | no / yes | formulas | Screenshot/helper: per-STO box, volume (VM) and dead-weight (DM) calculation | Uses `ItemDataBase` carton dimensions. Helper only. |

### Header mismatch in history sheets (important for the importer)
In `Dispatched S.T.O`, `Delivered`, `Cancelled`, `Appointment Expired`, header row labels do **not** line up with data:
header `G="UPC"` sits over the **Item Code**, the real UPC is in **column I**, HSN in **H**. Data columns by position:

`A date · B expected · C created · D warehouse · E SKU · F STO · G item code · H HSN · I UPC · J description · K grammage · L CGST · M SGST · N IGST · O CESS · P add. cess · Q tax amt · R landing rate · S qty · T MRP · U total · V status · W created(=C) · X short qty · Y appointment expiry · Z received qty · AA sheet-status`

The importer maps these **by position** with an editable mapping, never by header text.

---

## C. Data-quality findings (must be handled, not hidden)

| # | Finding | Impact | Handling |
|---|---|---|---|
| 1 | `Delivered` has **255 groups of exact duplicate rows** (identical in every column) and 14 more with same qty but different timestamp. | Delivered units over-stated if summed. | Importer fingerprints each line; exact duplicates collapsed and **listed in the preview** for approval. Different-date duplicates flagged, not auto-merged. |
| 2 | 143 (STO,SKU) lines appear in **both** `Dispatched S.T.O` and `Delivered` (167 rows, always identical qty). 10 in Dispatched ∩ Cancelled. | A line moves between sheets by copy, so its status is "which sheet", and it would be counted twice. | One line per (STO, SKU); sheet precedence `Delivered > Cancelled > Appointment Expired > Dispatched > S.T.O`; every superseded sheet-row kept in `import_rows_raw`; status history records the transition. |
| 3 | Status typos / conflicts: `CANCLE`; Delivered-sheet rows with `Cancelled` status (30); Cancelled-sheet rows with `Dispatched` (4); Amazon line `Dispatched / Cancelled` (1). | Wrong status ⇒ wrong in-transit or incoming stock. | Status normaliser + conflict list; conflicts require a human choice, default = **not counted as incoming**. |
| 4 | 247 open STO lines have **no Status/Priority**. | Alert Stock ignores them ⇒ understates Blinkit demand. | Configurable `blinkit.blank_status_counts_as_required` (default **true**), listed in alerts for confirmation. |
| 5 | Same SKU with two UPCs in ItemDataBase (`LUMIA-2200ml`, `INOX-1600ml`, `CUBIX250ML`, `THERMO1000ML`, `20GSAUCEPAN12`). | Ambiguous mapping. | `sku_identifiers` allows many UPCs per SKU; conflicts shown in import review. |
| 6 | Mixed-case / lower-case SKUs (`3Solarabowl18`, `92cornerstand`, `STELO-1600ml`). Inward uses SKUs absent from ItemDataBase (`ROYAL-SS3`, `PROASTER2PC`, `12APPAMAKER`, …). | Silent mismatches. | SKU is normalised (trim + upper-case) for **matching**; the display form of the first-seen spelling is kept. Unmatched SKUs go to a "missing SKU mapping" queue — never dropped. |
| 7 | Only **126 SKUs** are common to both workbooks (Amazon 567, Blinkit 148). 22 Blinkit-only, 441 Amazon-only. | One central SKU master is needed, with channel flags. | `products` + `sku_identifiers`. |
| 8 | `FG stock` in `ItemDataBase!T` is a hand-typed figure (83,000) that is **not** reconciled with `Inward` (242,010) minus dispatches. | Stock balance cannot be proven from the files. | Opening balance imported as a dated **stock-take adjustment**; thereafter only transactions move it. Flagged for confirmation. |
| 9 | `Inventory` sheet is a point-in-time report with no date. | Cannot trend FBA stock. | Snapshot date entered at import. |
| 10 | No Amazon sales history — only pre-aggregated 7/15/30-day totals per SKU from an external sheet. | 7/15/30-day analysis is supported only at snapshot level. | `amazon_sales_snapshots`; daily sales table is created but stays empty until a sales report is supplied. |
| 11 | No Blinkit **warehouse stock** or Blinkit **sales** data anywhere. "Stock Balance" in Blinkit = **factory FG**. | The brief's "Blinkit warehouse stock" cannot be reported as on-hand; only flows (pending / dispatched / received / short) are knowable. | Warehouse view shows flows; an optional "Blinkit warehouse stock" import is provided for when you get that report. |
| 12 | Hard-coded business constants: 0.4/0.4/0.2 weights, 30-day cover, `RNFY` exclusion, 0.3/0.2 rounding thresholds, `+100` alert buffer, 7- and 15-day alert windows. | Hidden assumptions. | All become rows in `planning_settings` (see doc 03). |
| 13 | `Time Delay` column in All Pending (STO) is corrupted to dates in 1900. | Unusable as dates. | Imported as raw text, reinterpreted as day-count; flagged invalid if it cannot be parsed. |
| 14 | The `Restricted  SKU` sheet has 161 rows but only **140 distinct SKUs**. | Counting rows over-states restrictions. | De-duplicated on import; each SKU stored once in `amazon_restrictions`. |
| 15 | Blinkit `Short Qty` (column X / W) has no definition in the file. | Decides whether a short line is "short at dispatch" or "short at receipt". | Treated as **short at dispatch** (dispatched = required − short). Confirm — see doc 04, question 3. |
| 16 | Factory finished-goods stock exists only for 83 Blinkit SKUs; none of the ~480 Amazon-only SKUs has any factory stock figure. | Without it every SKU looks out of stock and is recommended at its full requirement. | SKUs with no stock record are flagged (⚠) everywhere and counted as 0 until opening stock is entered (Warehouse adjustment, or SKU Master import column “FG Stock (set to)”). |

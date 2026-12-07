# Phase 2–3 — SKU relationships and database design

## 1. One identity for every product

```
                    ┌──────────────────────────────────────────────┐
  Amazon "SKU" ────▶│                                              │
  Blinkit "SKU" ───▶│   products.sku  (upper-case, trimmed)  = KEY │◀── factory stock, orders, planning
  Inward "SKU" ────▶│                                              │
                    └──────────────┬───────────────────────────────┘
                                   │ 1 : many
                    ┌──────────────▼───────────────┐
                    │ sku_identifiers (kind, value) │   kind = upc | asin | item_code | alias
                    │ UNIQUE (kind, value)          │   one identifier can never point at two SKUs
                    └───────────────────────────────┘
```

* **SKU is the primary business key.** It is compared ignoring case and surrounding/duplicate spaces. The first spelling seen is kept as `display_sku`.
* **UPC, ASIN and Item Code** are extra identifiers. A SKU may have several UPCs (five such SKUs exist in the Blinkit file); an identifier can belong to only one SKU.
* Anything that cannot be matched goes to `sku_mapping_queue` — **never dropped, never guessed**. A person links it to a SKU in the Import Center; matching STO lines are updated at once.
* Only 126 SKUs appear in both workbooks, so Amazon-only (441) and Blinkit-only (22) SKUs are normal; `sold_on_amazon` / `sold_on_blinkit` carry the channel.

## 2. Table groups (migration `0001_schema.sql`, `0002_settings_stale.sql`)

| Group | Tables | Notes |
|---|---|---|
| Identity & access | `profiles`, `user_module_access` | `profiles.id` = Supabase `auth.users.id`. Super Admin has everything; others have per-module view / write / approve. |
| SKU master | `products`, `sku_identifiers`, `sku_mapping_queue` | Packing (`box_qty`), `moq`, lead times, safety / min stock, `unit_cost`, `landing_rate`, `mrp`, `hsn_code`, `sourcing`. |
| Stock | `warehouses`, `inventory_balances`, `inventory_transactions` | **Append-only ledger.** `balances` can only change through `post_inventory_txn()`; ledger rows cannot be updated or deleted. |
| Imports | `import_batches`, `import_rows_raw` | Every source row is stored exactly as read, with its outcome (`inserted / updated / unchanged / duplicate / superseded / conflict / unmapped / error`). Re-imports are idempotent. |
| Amazon | `amazon_restrictions`, `amazon_sales_snapshots`, `amazon_sales_daily`, `amazon_fba_stock`, `amazon_shipments`, `amazon_shipment_items`, `amazon_plans`, `amazon_plan_items` | A saved plan keeps the **system quantity and the adjusted quantity side by side**. |
| Blinkit | `blinkit_stos`, `blinkit_sto_items`, `inward_records` | One STO line = (STO, SKU or item code). `short_dispatch`, `short_receipt`, `status_blank`, `conflict_note` preserve source quirks. |
| History | `shipment_status_history` | Every status change, who, when, source (`import` / `manual`). Statuses only move forward. |
| Planning | `planning_settings`, `demand_overrides`, `planning_runs`, `purchase_recommendations`, `purchase_decisions` | Recommendations are **immutable** (database trigger). Decisions are separate rows. |
| Orders | `manufacturing_orders/_items`, `purchase_orders/_items` | Items point back to the decision that created them; receipts post to the ledger. |
| Audit | `audit_logs` | Triggers record before / after and the acting user for the tables where a silent edit would hurt. |

## 3. Integrity rules enforced **in the database** (not only in the UI)

| Rule | Mechanism |
|---|---|
| Stock never goes negative; no double posting | `post_inventory_txn()` locks the balance row, checks the result, and ignores a repeated `idempotency_key`. |
| Ledger can't be rewritten | `forbid_mutation` trigger on `inventory_transactions`. |
| System recommendation can't be overwritten | `recommendations_immutable` trigger; manual choices live in `purchase_decisions`. |
| An approved decision needs a quantity | `check (status <> 'approved' or approved_qty is not null)`. |
| A decision can't be edited once an order exists | Service check on `manufacturing_order_items` / `purchase_order_items`. |
| Identifier uniqueness | `unique (kind, value)`. SKU format `check (sku = upper(btrim(sku)))`. |
| Amazon restrictions | `createShipment` rejects restricted SKUs on the server whatever the screen sent. |
| The public REST API is closed | Row-level security is switched on for every table with **no policies**; the browser never talks to the database, only the server does. |

## 4. How the app talks to the database

```
Browser ──▶ Next.js server (pages, server actions, /api/export) ──▶ Postgres (Supabase)
              │  requireAccess(module, level)  ← every page, action and export
              │  Supabase Auth only proves WHO you are
              └─ postgres.js, one transaction per action, `app.actor` set for the audit triggers
```

* Authentication = Supabase Auth. **Authorisation = this app**, checked on the server on every request; hidden buttons are cosmetic.
* The service-role key is used only on the Users page to create or disable sign-ins.
* For automated tests and local use the same SQL runs on PGlite (real Postgres compiled to WASM) behind the same `Db` interface.

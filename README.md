# Parage Ops — Inventory, Shipment & Purchase Planning

One place for **Amazon shipments**, **Blinkit STO inventory** and the **main purchase / manufacturing decision engine** of Parage Unify Crafts.

Stack: Next.js 16 (App Router) · TypeScript · Tailwind 4 · Supabase (Postgres + Auth) · Vercel.

| Read this | For |
|---|---|
| [docs/01-data-dictionary.md](docs/01-data-dictionary.md) | What is in the two Excel workbooks, sheet by sheet |
| [docs/02-relationships-and-schema.md](docs/02-relationships-and-schema.md) | SKU mapping and the database design |
| [docs/03-calculation-methodology.md](docs/03-calculation-methodology.md) | Every formula the planning engine uses |
| [docs/04-open-questions.md](docs/04-open-questions.md) | **Business rules that need your confirmation** |

## What each screen is for

* **Overview** — only what needs action: SKUs to make/buy, Amazon SKUs needing a shipment, Blinkit pending units and urgent alerts, the most urgent SKUs, and items waiting for a human.
* **Shipment Planner** — for Amazon and for Blinkit. Upload ONE sales file (7 / 15 / 30-day columns) and ONE inventory file, set how much weight each period gets, see stock, in transit, shipments (Amazon) or STOs (Blinkit) already created, and how many days of sales each SKU lasts. Amazon: tick SKUs and create a shipment. Every number can be corrected by hand (Edit).
* **Amazon Management → Shipments** — create a shipment by typing SKUs or pasting from Excel, upload a shipment file (many shipments at once), and edit a line's quantity / dates / the shipment's appointment.
* **Blinkit Management** — Edit a planned line's quantity and a STO's expected date.
* No screen shows money values — only quantities and the Blinkit landing rate.

## How it is built (short version)

* **Supabase Auth only proves who you are.** All data is read and written by the server through a direct Postgres connection (`DATABASE_URL`). Row-level security is switched on with *no* policies, so the public REST API cannot read anything.
* **Roles** (Super Admin / Admin / Team Member) are enforced on the server for every page, action and export — hiding a button is never the only protection. Settings and Users are Super-Admin only.
* **Stock is a ledger.** Every movement is an append-only row posted by one database function (`post_inventory_txn`) that locks the balance, refuses negative stock and ignores a repeated idempotency key (a double-click cannot post twice).
* **Recommendations are immutable.** Freezing a planning run stores the calculated figures and their step-by-step trace; approvals, changed quantities, holds and exclusions are separate decision rows. The original recommendation is never overwritten.
* **Audit log** records who changed what (before/after) on all key tables.
* **Imports are idempotent.** The same workbook can be imported again without creating duplicates, and a status never moves backwards (Delivered will not revert to Dispatched).

## Run it on your computer (no Supabase needed)

```powershell
npm install
```

Create `.env.local` with:

```
PARAGE_LOCAL_DB=1
PARAGE_DEV_AUTH=1
```

This uses an embedded Postgres in the `.local-db` folder and signs you in automatically as a development Super Admin. **These two switches are ignored in production builds.**

Load the data from the two workbooks (stop `npm run dev` first — the embedded database allows one process):

```powershell
npm run seed:local -- "C:\Users\you\Downloads\AZ SHIPMENT DETAILS .xlsx" "C:\Users\you\Downloads\BLINKIT INVENTORY REQUIRMENT.xlsx" 2026-12-05
```

The last argument is the **snapshot date** the workbooks represent (used to decide which Blinkit dispatches are really still in transit). To start over, delete the `.local-db` folder.

```powershell
npm run dev
```

Your Excel files are only ever **read**; the app never writes to them.

## Put it on Supabase + Vercel

1. **Create / choose a Supabase project** and run the five migrations in order in the SQL editor:
   `supabase/migrations/0001_schema.sql`, then `0002_settings_stale.sql`, then `0003_planner.sql`, then `0004_blinkit_planner.sql`, then `0005_views_and_boxes.sql` (or just paste `supabase/setup-all.sql`, which holds all five). For a database that already has 0001–0004, run `npx tsx --env-file=.env.remote scripts/update-remote.ts "<BLINKIT.xlsx>"` — it adds 0005 and fills the carton sizes from the workbook.
2. **Authentication → Providers → Email:** turn **off “Allow new users to sign up”**. Users are created by a Super Admin on the Users page.
3. Copy `.env.example` to `.env.local` (and to Vercel → Project → Settings → Environment Variables):

   | Variable | Where to find it |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL` | Project Settings → API |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Project Settings → API (anon / publishable) |
   | `SUPABASE_SERVICE_ROLE_KEY` | Project Settings → API — server only, used only to create/disable users |
   | `DATABASE_URL` | Project Settings → Database → **Transaction pooler** (port 6543) |

   Do **not** set `PARAGE_LOCAL_DB` or `PARAGE_DEV_AUTH` in production.

   **Open-access mode** (`PARAGE_OPEN_ACCESS=1`, no personal accounts, everyone is Super Admin) additionally **requires `PARAGE_OPEN_ACCESS_PASSWORD`** (12+ characters) in production. Visitors enter it once on `/login` and get a signed 7-day cookie; wrong guesses are slowed and limited per server instance. If the password is missing or too short, the app answers every request with an error instead of opening up. Changing the password signs everyone out. Use per-person Supabase accounts instead if you need to know who did what.
4. **First sign-in:** create the first user in Supabase → Authentication → Users, then sign in. *The first person to sign in becomes Super Admin*; everyone else is created from the Users page.
5. **Import the data:** Import Center → upload the Amazon workbook, review the preview (mapping, duplicates, unmapped IDs), confirm; repeat for Blinkit. Re-importing is safe.
6. **Deploy to Vercel:** import the repository, framework preset *Next.js*, add the variables above. The Import page asks for up to 300 s (`maxDuration`) — this needs a Vercel plan that allows it; uploads up to 30 MB are accepted (`next.config.ts`).

## Tests

```powershell
npm test
```

Runs against a real Postgres engine (PGlite) with the production migrations. The workbook-comparison tests read the two Excel files from `Downloads`; point to other copies with the `AZ_FILE` and `BL_FILE` environment variables.

## Known limits (be aware)

* **Finished-goods stock is not in the Excel files for most SKUs.** Until stock is entered (Warehouse → adjustments, or the SKU import column “FG Stock (set to)”), recommendations are *overstated* for those SKUs. They are flagged with ⚠ and a notice on the Planning page.
* **Unit cost is not in the files.** Valuation falls back to the Blinkit landing rate and is labelled “not cost”.
* **Blinkit on-hand stock is not in the files**, so none is invented; the Warehouse view shows flows (pending, dispatched, in transit, received).
* The `xlsx` library has published advisories; the app only parses workbooks uploaded by signed-in staff. Replace it (e.g. with ExcelJS) before opening uploads to anyone else.
* Rules that were unclear are **settings** (Settings page) or listed in [docs/04-open-questions.md](docs/04-open-questions.md) — nothing was silently invented.

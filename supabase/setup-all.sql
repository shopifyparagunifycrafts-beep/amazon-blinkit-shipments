-- =====================================================================
-- Parage Unify Crafts — Inventory, Shipment & Purchase Planning
-- Migration 0001: core schema
--
-- Access model: the Next.js server connects with a privileged database
-- role and enforces role/module permissions in code. Row Level Security is
-- ENABLED on every table with NO policies for anon/authenticated, so the
-- Supabase REST API can never read or write business data directly.
-- =====================================================================


-- ---------- enums ----------------------------------------------------
create type user_role        as enum ('super_admin', 'admin', 'team_member');
create type module_key       as enum ('overview','amazon','blinkit','planning','sku_master','warehouse',
                                      'inward','manufacturing','reports','settings','users','import');
create type warehouse_kind   as enum ('factory', 'amazon_fc', 'blinkit_wh');
create type sourcing_type    as enum ('manufacture', 'purchase', 'both');
create type identifier_kind  as enum ('upc', 'asin', 'item_code', 'alias');
create type txn_type         as enum ('opening_balance','inward','receipt_mo','receipt_po','dispatch_out',
                                      'adjustment','reserve','unreserve','transfer_in','transfer_out');
create type line_status      as enum ('planned','dispatched','delivered','cancelled','expired','needs_review');
create type decision_status  as enum ('pending','approved','held','excluded');
create type order_status     as enum ('draft','approved','in_progress','received','cancelled');
create type import_status    as enum ('previewed','confirmed','failed');

-- ---------- users / roles --------------------------------------------
create table profiles (
  id          uuid primary key,                     -- = auth.users.id
  email       text not null unique,
  full_name   text,
  role        user_role not null default 'team_member',
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

-- module-level grants for admin / team_member (super_admin implicitly has everything)
create table user_module_access (
  user_id     uuid not null references profiles(id) on delete cascade,
  module      module_key not null,
  can_write   boolean not null default false,
  can_approve boolean not null default false,
  primary key (user_id, module)
);

-- ---------- central SKU master ---------------------------------------
create table products (
  id                    uuid primary key default gen_random_uuid(),
  sku                   text not null unique check (sku = upper(btrim(sku)) and sku <> ''),
  display_sku           text not null,
  name                  text,
  category              text,
  hsn_code              text,
  gst_percent           numeric(5,2),
  box_qty               integer not null default 1 check (box_qty > 0),
  landing_rate          numeric(12,2),
  mrp                   numeric(12,2),
  amazon_price          numeric(12,2),
  declared_value        numeric(12,2),              -- per unit, for Amazon manifests
  unit_cost             numeric(12,2),              -- true manufacturing/purchase cost (not in the Excel files)
  sourcing              sourcing_type not null default 'manufacture',
  mfg_lead_time_days    integer check (mfg_lead_time_days >= 0),
  supplier_lead_time_days integer check (supplier_lead_time_days >= 0),
  moq                   integer check (moq >= 0),
  safety_stock_qty      integer check (safety_stock_qty >= 0),
  min_stock_level       integer check (min_stock_level >= 0),
  sold_on_amazon        boolean not null default false,
  sold_on_blinkit       boolean not null default false,
  active                boolean not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index products_active_idx on products (active);

create table sku_identifiers (
  id          uuid primary key default gen_random_uuid(),
  product_id  uuid not null references products(id) on delete cascade,
  kind        identifier_kind not null,
  value       text not null check (value = btrim(value) and value <> ''),
  channel     text,
  created_at  timestamptz not null default now(),
  unique (kind, value)
);
create index sku_identifiers_product_idx on sku_identifiers (product_id);

-- Values we could not map to a product. Never dropped; resolved by a person.
create table sku_mapping_queue (
  id                  bigserial primary key,
  raw_value           text not null,
  kind                text not null,                 -- 'sku' | 'upc' | 'asin' | 'item_code'
  source              text not null,                 -- sheet / module that produced it
  context             jsonb,
  batch_id            uuid,
  resolved_product_id uuid references products(id),
  resolved_by         uuid,
  resolved_at         timestamptz,
  created_at          timestamptz not null default now(),
  unique (kind, raw_value, source)
);

-- ---------- warehouses & stock ledger ---------------------------------
create table warehouses (
  id        uuid primary key default gen_random_uuid(),
  code      text not null unique,
  name      text not null,
  kind      warehouse_kind not null,
  active    boolean not null default true
);
create unique index warehouses_name_kind_idx on warehouses (lower(name), kind);

create table inventory_balances (
  product_id    uuid not null references products(id),
  warehouse_id  uuid not null references warehouses(id),
  qty_on_hand   integer not null default 0,
  qty_reserved  integer not null default 0 check (qty_reserved >= 0),
  updated_at    timestamptz not null default now(),
  primary key (product_id, warehouse_id)
);

-- Append-only ledger. Balances change ONLY through post_inventory_txn().
create table inventory_transactions (
  id               bigserial primary key,
  product_id       uuid not null references products(id),
  warehouse_id     uuid not null references warehouses(id),
  txn_type         txn_type not null,
  qty_delta        integer not null default 0,       -- change in on-hand
  reserved_delta   integer not null default 0,       -- change in reserved
  occurred_at      timestamptz not null default now(),
  ref_type         text,
  ref_id           text,
  remarks          text,
  idempotency_key  text unique,
  created_by       uuid,
  created_at       timestamptz not null default now(),
  check (qty_delta <> 0 or reserved_delta <> 0)
);
create index inv_txn_product_idx on inventory_transactions (product_id, occurred_at desc);
create index inv_txn_ref_idx on inventory_transactions (ref_type, ref_id);

create or replace function post_inventory_txn(
  p_product      uuid,
  p_warehouse    uuid,
  p_type         txn_type,
  p_qty_delta    integer,
  p_reserved     integer,
  p_occurred     timestamptz,
  p_ref_type     text,
  p_ref_id       text,
  p_remarks      text,
  p_idem         text,
  p_actor        uuid,
  p_allow_negative boolean default false
) returns bigint
language plpgsql
as $$
declare
  v_id bigint;
  v_on_hand integer;
  v_reserved integer;
begin
  if p_idem is not null then
    select id into v_id from inventory_transactions where idempotency_key = p_idem;
    if found then return v_id; end if;            -- repeat import / retry: no double posting
  end if;

  insert into inventory_balances (product_id, warehouse_id)
  values (p_product, p_warehouse)
  on conflict do nothing;

  select qty_on_hand, qty_reserved into v_on_hand, v_reserved
    from inventory_balances
   where product_id = p_product and warehouse_id = p_warehouse
   for update;                                     -- serialise concurrent postings

  if not p_allow_negative and v_on_hand + p_qty_delta < 0 then
    raise exception 'Insufficient stock: on hand % , change %', v_on_hand, p_qty_delta
      using errcode = 'P0001';
  end if;
  if v_reserved + coalesce(p_reserved,0) < 0 then
    raise exception 'Cannot release more than reserved (% reserved)', v_reserved
      using errcode = 'P0001';
  end if;

  insert into inventory_transactions
    (product_id, warehouse_id, txn_type, qty_delta, reserved_delta, occurred_at,
     ref_type, ref_id, remarks, idempotency_key, created_by)
  values
    (p_product, p_warehouse, p_type, p_qty_delta, coalesce(p_reserved,0), coalesce(p_occurred, now()),
     p_ref_type, p_ref_id, p_remarks, p_idem, p_actor)
  returning id into v_id;

  update inventory_balances
     set qty_on_hand  = qty_on_hand + p_qty_delta,
         qty_reserved = qty_reserved + coalesce(p_reserved,0),
         updated_at   = now()
   where product_id = p_product and warehouse_id = p_warehouse;

  return v_id;
end $$;

-- Ledger rows are immutable.
create or replace function forbid_mutation() returns trigger language plpgsql as $$
begin
  raise exception '% on % is not allowed (append-only)', tg_op, tg_table_name;
end $$;
create trigger inventory_transactions_immutable
  before update or delete on inventory_transactions
  for each row execute function forbid_mutation();

-- ---------- imports (source preservation) ----------------------------
create table import_batches (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null,                      -- 'amazon_workbook' | 'blinkit_workbook' | 'sku_master' ...
  source_file   text not null,
  file_sha256   text not null,
  status        import_status not null default 'previewed',
  mapping       jsonb,
  summary       jsonb,
  created_by    uuid,
  created_at    timestamptz not null default now(),
  confirmed_at  timestamptz
);
create index import_batches_hash_idx on import_batches (file_sha256);

-- Every source row, exactly as read from Excel (values only), with its outcome.
create table import_rows_raw (
  id         bigserial primary key,
  batch_id   uuid not null references import_batches(id) on delete cascade,
  sheet      text not null,
  row_no     integer not null,
  row_hash   text not null,
  raw        jsonb not null,
  outcome    text not null,                          -- inserted|updated|unchanged|duplicate|superseded|error|unmapped|conflict
  message    text
);
create index import_rows_batch_idx on import_rows_raw (batch_id, sheet);
create index import_rows_hash_idx  on import_rows_raw (row_hash);

-- ---------- Amazon ----------------------------------------------------
create table amazon_restrictions (
  product_id  uuid primary key references products(id) on delete cascade,
  restricted  boolean not null default true,
  reason      text,
  changed_by  uuid,
  changed_at  timestamptz not null default now()
);

create table amazon_sales_snapshots (
  product_id    uuid not null references products(id) on delete cascade,
  snapshot_date date not null,
  sales_7d      numeric(12,2) not null default 0,
  sales_15d     numeric(12,2) not null default 0,
  sales_30d     numeric(12,2) not null default 0,
  source        text,
  primary key (product_id, snapshot_date)
);

create table amazon_sales_daily (                  -- filled only when a daily sales report is supplied
  product_id  uuid not null references products(id) on delete cascade,
  sales_date  date not null,
  units       integer not null,
  primary key (product_id, sales_date)
);

create table amazon_fba_stock (
  snapshot_date     date not null,
  product_id        uuid not null references products(id) on delete cascade,
  fc_code           text not null,
  in_transit_between_fc integer not null default 0,
  ending_balance    integer not null default 0,
  primary key (snapshot_date, product_id, fc_code)
);
create index amazon_fba_stock_product_idx on amazon_fba_stock (product_id, snapshot_date desc);

create table amazon_shipments (
  id               uuid primary key default gen_random_uuid(),
  shipment_ref     text not null unique,               -- FBA15xxxx
  destination_fc   text,
  appointment_date date,
  appointment_time text,
  notes            text,
  source_batch     uuid references import_batches(id),
  created_by       uuid,
  created_at       timestamptz not null default now()
);

create table amazon_shipment_items (
  id               uuid primary key default gen_random_uuid(),
  shipment_id      uuid not null references amazon_shipments(id) on delete cascade,
  product_id       uuid not null references products(id),
  qty              integer not null check (qty >= 0),
  box_qty          integer,
  status           line_status not null default 'planned',
  dispatch_date    date,
  delivered_date   date,
  conflict_note    text,
  source_hash      text,
  unique (shipment_id, product_id)
);
create index amazon_items_product_status_idx on amazon_shipment_items (product_id, status);
create index amazon_items_status_idx on amazon_shipment_items (status);

-- Saved replenishment plans (system suggestion kept separate from manual adjustment)
create table amazon_plans (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  settings    jsonb not null,                           -- settings snapshot used
  created_by  uuid,
  created_at  timestamptz not null default now(),
  exported_at timestamptz
);
create table amazon_plan_items (
  plan_id          uuid not null references amazon_plans(id) on delete cascade,
  product_id       uuid not null references products(id),
  system_required  numeric(14,3) not null,
  system_qty       integer not null,
  system_boxes     integer not null,
  adjusted_qty     integer,
  adjusted_boxes   integer,
  remarks          text,
  calc             jsonb not null,
  primary key (plan_id, product_id)
);

-- ---------- Blinkit ---------------------------------------------------
create table blinkit_stos (
  id                 uuid primary key default gen_random_uuid(),
  ro_number          text not null unique,
  warehouse_id       uuid references warehouses(id),
  created_date       date,
  expected_date      date,
  appointment_expiry date,
  priority           text,
  source_batch       uuid references import_batches(id),
  created_at         timestamptz not null default now()
);
create index blinkit_stos_wh_idx on blinkit_stos (warehouse_id);
create index blinkit_stos_created_idx on blinkit_stos (created_date);

create table blinkit_sto_items (
  id               uuid primary key default gen_random_uuid(),
  sto_id           uuid not null references blinkit_stos(id) on delete cascade,
  product_id       uuid references products(id),        -- null = unmapped, sits in sku_mapping_queue
  line_key         text not null,                       -- upc|item_code|sku — natural key within an STO
  upc              text,
  item_code        text,
  hsn_code         text,
  description      text,
  grammage         text,
  cgst_pct numeric(6,2), sgst_pct numeric(6,2), igst_pct numeric(6,2), cess_pct numeric(6,2),
  tax_amount       numeric(12,2),
  landing_rate     numeric(12,2),
  mrp              numeric(12,2),
  qty_required     integer not null default 0,          -- what Blinkit asked for
  qty_dispatched   integer not null default 0,
  qty_received     integer not null default 0,
  short_dispatch   integer not null default 0,          -- required - dispatched
  short_receipt    integer not null default 0,          -- dispatched - received (GRN shortage)
  total_amount     numeric(14,2),
  status           line_status not null default 'planned',   -- planned = "Required"
  dispatch_date    date,
  delivered_date   date,
  cancelled_date   date,
  cancel_reason    text,
  status_blank     boolean not null default false,      -- source row had no status (see settings)
  conflict_note    text,
  source_hash      text,
  unique (sto_id, line_key)
);
create index blinkit_items_product_status_idx on blinkit_sto_items (product_id, status);
create index blinkit_items_status_idx on blinkit_sto_items (status);
create index blinkit_items_sto_idx on blinkit_sto_items (sto_id);

create table shipment_status_history (
  id           bigserial primary key,
  entity_type  text not null,                           -- 'amazon_item' | 'blinkit_item'
  entity_id    uuid not null,
  from_status  text,
  to_status    text not null,
  changed_at   timestamptz not null default now(),
  changed_by   uuid,
  source       text,                                    -- 'import:<sheet>' | 'manual'
  batch_id     uuid
);
create index status_hist_entity_idx on shipment_status_history (entity_type, entity_id, changed_at);

-- ---------- inward (finished goods) -----------------------------------
create table inward_records (
  id           uuid primary key default gen_random_uuid(),
  inward_date  date not null,
  product_id   uuid not null references products(id),
  warehouse_id uuid not null references warehouses(id),
  qty          integer not null check (qty > 0),
  amount       numeric(14,2),
  source       text,
  remarks      text,
  txn_id       bigint references inventory_transactions(id),
  import_key   text unique,                             -- idempotency for re-imports
  created_by   uuid,
  created_at   timestamptz not null default now()
);
create index inward_product_idx on inward_records (product_id, inward_date desc);

-- ---------- planning --------------------------------------------------
create table planning_settings (
  key         text primary key,
  value       jsonb not null,
  description text,
  updated_by  uuid,
  updated_at  timestamptz not null default now()
);

create table demand_overrides (                         -- manual overrides & "other channel" demand
  id          uuid primary key default gen_random_uuid(),
  product_id  uuid not null references products(id) on delete cascade,
  channel     text not null default 'other',
  kind        text not null check (kind in ('daily_rate','fixed_qty')),
  value       numeric(14,3) not null check (value >= 0),
  valid_from  date,
  valid_to    date,
  note        text,
  created_by  uuid,
  created_at  timestamptz not null default now()
);

create table planning_runs (
  id          uuid primary key default gen_random_uuid(),
  created_by  uuid,
  created_at  timestamptz not null default now(),
  as_of       date not null,
  settings    jsonb not null,
  summary     jsonb
);

-- IMMUTABLE system output (see trigger below). Manual choices live in purchase_decisions.
create table purchase_recommendations (
  id                      uuid primary key default gen_random_uuid(),
  run_id                  uuid not null references planning_runs(id) on delete cascade,
  product_id              uuid not null references products(id),
  amazon_requirement      numeric(14,3) not null,
  blinkit_requirement     numeric(14,3) not null,
  other_requirement       numeric(14,3) not null,
  gross_requirement       numeric(14,3) not null,
  fg_stock                integer not null,
  reserved_stock          integer not null,
  available_stock         integer not null,
  confirmed_incoming      integer not null,
  net_available           integer not null,
  projected_demand        numeric(14,3) not null,
  safety_stock            numeric(14,3) not null,
  net_requirement         numeric(14,3) not null,
  recommended_qty         integer not null,
  recommended_purchase    integer not null,
  recommended_manufacture integer not null,
  est_value               numeric(16,2),
  priority                text not null,
  overstock               boolean not null default false,
  inputs                  jsonb not null,
  calc                    jsonb not null,               -- step-by-step trace shown in the UI
  unique (run_id, product_id)
);
create index recs_run_priority_idx on purchase_recommendations (run_id, priority);

create or replace function recommendations_immutable() returns trigger language plpgsql as $$
begin
  raise exception 'purchase_recommendations are immutable; record changes in purchase_decisions';
end $$;
create trigger recommendations_no_update before update on purchase_recommendations
  for each row execute function recommendations_immutable();

create table purchase_decisions (
  id                 uuid primary key default gen_random_uuid(),
  recommendation_id  uuid not null unique references purchase_recommendations(id) on delete cascade,
  status             decision_status not null default 'pending',
  approved_qty       integer check (approved_qty >= 0),
  remarks            text,
  decided_by         uuid,
  decided_at         timestamptz,
  check (status <> 'approved' or approved_qty is not null)
);

create table manufacturing_orders (
  id            uuid primary key default gen_random_uuid(),
  mo_number     text not null unique,
  status        order_status not null default 'draft',
  expected_date date,
  notes         text,
  created_by    uuid,
  approved_by   uuid,
  created_at    timestamptz not null default now()
);
create table manufacturing_order_items (
  id           uuid primary key default gen_random_uuid(),
  mo_id        uuid not null references manufacturing_orders(id) on delete cascade,
  product_id   uuid not null references products(id),
  decision_id  uuid references purchase_decisions(id),
  qty_ordered  integer not null check (qty_ordered > 0),
  qty_received integer not null default 0 check (qty_received >= 0),
  unique (mo_id, product_id)
);
create index mo_items_product_idx on manufacturing_order_items (product_id);

create table purchase_orders (
  id            uuid primary key default gen_random_uuid(),
  po_number     text not null unique,
  supplier      text,
  status        order_status not null default 'draft',
  expected_date date,
  notes         text,
  created_by    uuid,
  approved_by   uuid,
  created_at    timestamptz not null default now()
);
create table purchase_order_items (
  id           uuid primary key default gen_random_uuid(),
  po_id        uuid not null references purchase_orders(id) on delete cascade,
  product_id   uuid not null references products(id),
  decision_id  uuid references purchase_decisions(id),
  qty_ordered  integer not null check (qty_ordered > 0),
  qty_received integer not null default 0 check (qty_received >= 0),
  unit_price   numeric(12,2),
  unique (po_id, product_id)
);
create index po_items_product_idx on purchase_order_items (product_id);

create sequence mo_number_seq;
create sequence po_number_seq;

-- ---------- audit -----------------------------------------------------
create table audit_logs (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  actor       uuid,
  actor_email text,
  action      text not null,
  entity      text not null,
  entity_id   text,
  before      jsonb,
  after       jsonb,
  detail      jsonb
);
create index audit_entity_idx on audit_logs (entity, entity_id, at desc);
create index audit_actor_idx on audit_logs (actor, at desc);

-- Row-change audit for the tables where silent edits would be dangerous.
-- The app sets  select set_config('app.actor', '<uuid>', true)  at the start of each transaction.
create or replace function audit_row_change() returns trigger language plpgsql as $$
declare
  v_actor uuid := nullif(current_setting('app.actor', true), '')::uuid;
  v_id text;
begin
  if tg_op = 'DELETE' then
    v_id := coalesce(to_jsonb(old)->>'id', to_jsonb(old)->>'product_id', to_jsonb(old)->>'key', to_jsonb(old)->>'user_id');
    insert into audit_logs(actor, action, entity, entity_id, before) values (v_actor, 'delete', tg_table_name, v_id, to_jsonb(old));
    return old;
  elsif tg_op = 'UPDATE' then
    if to_jsonb(new) = to_jsonb(old) then return new; end if;
    v_id := coalesce(to_jsonb(new)->>'id', to_jsonb(new)->>'product_id', to_jsonb(new)->>'key', to_jsonb(new)->>'user_id');
    insert into audit_logs(actor, action, entity, entity_id, before, after) values (v_actor, 'update', tg_table_name, v_id, to_jsonb(old), to_jsonb(new));
    return new;
  else
    v_id := coalesce(to_jsonb(new)->>'id', to_jsonb(new)->>'product_id', to_jsonb(new)->>'key', to_jsonb(new)->>'user_id');
    insert into audit_logs(actor, action, entity, entity_id, after) values (v_actor, 'insert', tg_table_name, v_id, to_jsonb(new));
    return new;
  end if;
end $$;

do $$
declare t text;
begin
  foreach t in array array['products','sku_identifiers','planning_settings','purchase_decisions',
                           'manufacturing_orders','manufacturing_order_items','purchase_orders','purchase_order_items',
                           'amazon_restrictions','amazon_shipment_items','blinkit_sto_items','demand_overrides',
                           'profiles','user_module_access','warehouses','inward_records']
  loop
    execute format('create trigger %I after insert or update or delete on %I for each row execute function audit_row_change()',
                   'audit_' || t, t);
  end loop;
end $$;

create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
create trigger products_touch before update on products for each row execute function touch_updated_at();

-- ---------- lock down the REST API ------------------------------------
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
  end loop;
end $$;

-- ---------- default planning settings ---------------------------------
insert into planning_settings (key, value, description) values
 ('velocity.weight_7d',   '0.4',  'Weight of 7-day sales rate in blended daily demand (Excel: 0.4)'),
 ('velocity.weight_15d',  '0.4',  'Weight of 15-day sales rate (Excel: 0.4)'),
 ('velocity.weight_30d',  '0.2',  'Weight of 30-day sales rate (Excel: 0.2)'),
 ('amazon.cover_days',    '30',   'Days of sales an FBA replenishment should cover (Excel: 30)'),
 ('amazon.excluded_fc_codes', '["RNFY"]', 'FBA locations NOT counted as sellable stock (Excel: RNFY)'),
 ('amazon.round_qty_threshold', '0.3', 'Round shipment qty UP to next box multiple when remainder/box >= this (Excel Adjust Qty: 0.3)'),
 ('amazon.round_box_threshold', '0.2', 'Round carton count UP when fraction >= this (Excel Adjusted Box Qty: 0.2)'),
 ('blinkit.low_stock_buffer', '100', 'Alert when FG stock < open requirement + buffer (Excel: 100)'),
 ('blinkit.pending_alert_days', '7',  'STO still Required after N days (Excel: 7)'),
 ('blinkit.undelivered_alert_days', '15', 'Dispatched but not delivered after N days (Excel: 15)'),
 ('blinkit.blank_status_counts_as_required', 'true', '247 open STO lines have no status in the source. true = treat as Required'),
 ('blinkit.subtract_in_transit_from_forecast', 'true', 'Dispatched-not-delivered STO qty offsets Blinkit forecast demand'),
 ('planning.forecast_days',      '60', 'Forecast horizon in days (must be >= lead time)'),
 ('planning.safety_days',        '7',  'Safety stock expressed as days of demand'),
 ('planning.safety_mode',        '"max"', 'safety stock = "days" | "fixed" (per-SKU qty) | "max" of both'),
 ('planning.default_mfg_lead_time_days', '15', 'Used when a SKU has no lead time of its own — CONFIRM'),
 ('planning.default_supplier_lead_time_days', '15', 'Used when a SKU has no supplier lead time — CONFIRM'),
 ('planning.default_moq',        '0',  'Default minimum order quantity'),
 ('planning.round_to_box',       'true', 'Round recommended order UP to a multiple of the box quantity'),
 ('planning.critical_cover_days', '7', 'Critical when net cover days < this'),
 ('planning.urgent_buffer_days',  '7', 'Urgent when net cover days < lead time + this'),
 ('planning.overstock_days',      '120', 'Overstock when net cover days > this'),
 ('planning.valuation_basis',    '"landing_rate"', 'unit_cost | landing_rate | mrp — no cost data exists in the Excel files'),
 ('planning.count_pending_amazon_as_reserved', 'true', 'Planned (not dispatched) Amazon shipment qty still sits in factory stock → treated as reserved')
on conflict (key) do nothing;
-- Dispatched Blinkit lines with no delivery record after this many days are "stale": excluded from in-transit stock,
-- surfaced as alerts instead. (The Delivered sheet in the source workbook only begins in June 2026.)
insert into planning_settings (key, value, description) values
 ('blinkit.stale_after_days', '30', 'Dispatched but no delivery record after N days → stale: not counted as in transit, shown for confirmation')
on conflict (key) do nothing;
-- Shipment Planner: history of the simple sales / inventory / shipment files people upload.
-- (The data itself goes into the existing amazon_sales_snapshots / amazon_fba_stock / amazon_shipments tables,
--  so the Amazon screens, the planner and the purchase planning engine all read the same numbers.)
create table planner_uploads (
  id             uuid primary key default gen_random_uuid(),
  kind           text not null,                     -- sales7 | sales15 | sales30 | sales_all | inventory | shipments
  file_name      text not null,
  file_sha256    text not null,
  snapshot_date  date not null,
  rows_read      integer not null default 0,
  skus_matched   integer not null default 0,
  rows_unmatched integer not null default 0,
  rows_invalid   integer not null default 0,
  summary        jsonb,
  created_by     uuid,
  created_at     timestamptz not null default now()
);
create index planner_uploads_kind_idx on planner_uploads (kind, created_at desc);
alter table planner_uploads enable row level security;
-- Blinkit planner: the same sales / stock files as the Amazon planner.
-- Blinkit has no on-hand stock or sales in the source workbooks, so they come from the uploaded files.
create table blinkit_sales_snapshots (
  product_id    uuid not null references products(id),
  snapshot_date date not null,
  sales_7d      numeric(12,2) not null default 0,
  sales_15d     numeric(12,2) not null default 0,
  sales_30d     numeric(12,2) not null default 0,
  source        text,
  created_at    timestamptz not null default now(),
  primary key (product_id, snapshot_date)
);

create table blinkit_stock_snapshots (
  snapshot_date date not null,
  product_id    uuid not null references products(id),
  warehouse     text not null default 'ALL',
  qty           integer not null default 0,
  created_at    timestamptz not null default now(),
  primary key (snapshot_date, product_id, warehouse)
);
create index blinkit_stock_product_idx on blinkit_stock_snapshots (product_id, snapshot_date desc);

alter table planner_uploads add column channel text not null default 'amazon';
create index planner_uploads_channel_idx on planner_uploads (channel, kind, created_at desc);

alter table blinkit_sales_snapshots enable row level security;
alter table blinkit_stock_snapshots enable row level security;

-- ===== Migration 0005: saved views + carton sizes =====
-- Saved table views (search + filters + sort), shared with everybody who can open the screen.
create table saved_views (
  id              uuid primary key default gen_random_uuid(),
  scope           text not null,                    -- which table, e.g. 'amazon-plan'
  name            text not null,
  config          jsonb not null,
  created_by      uuid,
  created_by_name text,
  created_at      timestamptz not null default now()
);
create unique index saved_views_scope_name_idx on saved_views (scope, lower(name));
alter table saved_views enable row level security;

-- Carton size and weight per SKU (inches / kg), used by the Blinkit "dispatch summary" (volume and weight of an STO).
alter table products
  add column if not exists box_l numeric(8,2),
  add column if not exists box_b numeric(8,2),
  add column if not exists box_h numeric(8,2),
  add column if not exists box_weight numeric(8,3);

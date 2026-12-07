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

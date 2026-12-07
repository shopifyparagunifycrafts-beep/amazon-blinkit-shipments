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

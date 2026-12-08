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

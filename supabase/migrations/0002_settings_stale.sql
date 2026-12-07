-- Dispatched Blinkit lines with no delivery record after this many days are "stale": excluded from in-transit stock,
-- surfaced as alerts instead. (The Delivered sheet in the source workbook only begins in June 2026.)
insert into planning_settings (key, value, description) values
 ('blinkit.stale_after_days', '30', 'Dispatched but no delivery record after N days → stale: not counted as in transit, shown for confirmation')
on conflict (key) do nothing;

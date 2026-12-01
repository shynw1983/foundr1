create table if not exists store_relay_scale_diagnostics (
  station_id uuid not null references store_relay_stations(id) on delete cascade,
  source text not null check (source in ('android', 'pos', 'server')),
  id uuid not null,
  occurred_at timestamptz not null,
  received_at timestamptz not null default clock_timestamp(),
  code text not null check (char_length(code) between 1 and 80),
  session_id uuid,
  client_version integer check (client_version > 0),
  detail integer check (detail between 0 and 3600000),
  primary key(station_id, source, id)
);
create index if not exists store_relay_scale_diagnostics_station_time
  on store_relay_scale_diagnostics(station_id, occurred_at desc, id);
create index if not exists store_relay_scale_diagnostics_expiry
  on store_relay_scale_diagnostics(received_at);

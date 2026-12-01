alter table local_bridge_execution_routes
  add column if not exists execution_enabled boolean not null default false;

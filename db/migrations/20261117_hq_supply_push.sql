-- Native OS HQ supply notifications. Store phone-alert registration and data are separate.
create table if not exists hq_supply_push_devices (
  installation_id uuid primary key,
  employee_id uuid not null references employees(id) on delete cascade,
  session_id uuid not null references employee_sessions(id) on delete cascade,
  scope_store_id uuid references stores(id) on delete cascade,
  token text not null check (length(token) between 20 and 4096),
  token_hash text not null unique,
  binding_id uuid not null default gen_random_uuid(),
  revoked_at timestamptz
);

-- The owner permission is locked on; manager is allowed unless disabled explicitly.
-- Mirror module.hq_supply_orders in lib/role-permissions.ts; check current DB state at send time.
create or replace view hq_supply_push_active_sessions as
select s.id as session_id, e.id as employee_id
from employee_sessions s
join employees e on e.id = s.employee_id
where s.revoked_at is null and s.expires_at > now()
  and e.status = 'active' and e.session_version = s.session_version
  and (e.role = 'owner' or (e.role = 'manager' and not exists (
    select 1 from role_permissions p
    where p.role = 'manager' and p.permission_key = 'module.hq_supply_orders' and not p.is_enabled
  )));

create table if not exists hq_supply_push_outbox (
  order_id uuid primary key references hq_supply_orders(id) on delete cascade,
  created_at timestamptz not null default now(),
  fanout_at timestamptz
);
create index if not exists hq_supply_push_outbox_due_idx
  on hq_supply_push_outbox(created_at) where fanout_at is null;
create index if not exists hq_supply_push_outbox_retention_idx on hq_supply_push_outbox(created_at);

create table if not exists hq_supply_push_deliveries (
  order_id uuid not null references hq_supply_push_outbox(order_id) on delete cascade,
  installation_id uuid not null references hq_supply_push_devices(installation_id) on delete cascade,
  binding_id uuid not null,
  -- A replacement worker can recover a crashed claim without overwriting the replacement.
  claim_id uuid,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  finished_at timestamptz,
  primary key (order_id, installation_id)
);
create index if not exists hq_supply_push_delivery_due_idx
  on hq_supply_push_deliveries(next_attempt_at) where finished_at is null and attempts < 3;
create unique index if not exists hq_supply_push_delivery_claim_idx
  on hq_supply_push_deliveries(claim_id) where claim_id is not null;
create index if not exists hq_supply_push_device_session_idx on hq_supply_push_devices(session_id);
create index if not exists hq_supply_push_delivery_installation_idx on hq_supply_push_deliveries(installation_id);

create or replace function hq_supply_enqueue_new_order_push() returns trigger language plpgsql as $$
begin
  if current_setting('foundr1.hq_supply_push', true) = 'on' then
    insert into hq_supply_push_outbox(order_id) values (new.id) on conflict do nothing;
  end if;
  return new;
end
$$;

drop trigger if exists hq_supply_enqueue_new_order_push on hq_supply_orders;
create trigger hq_supply_enqueue_new_order_push after insert on hq_supply_orders
for each row when (new.status = 'requested') execute function hq_supply_enqueue_new_order_push();

-- Enable the insert trigger only for production app writes with the feature enabled.
-- Set the flag only within this transaction and restore its previous value after the call.
create or replace function hq_supply_order_with_push(target_store uuid, actor uuid, payload jsonb)
returns uuid language plpgsql as $$
declare
  previous_push text := current_setting('foundr1.hq_supply_push', true);
  result_id uuid;
begin
  perform set_config('foundr1.hq_supply_push', 'on', true);
  result_id := hq_supply_apply_with_schedule(target_store, actor, 'order', payload);
  perform set_config('foundr1.hq_supply_push', coalesce(previous_push, ''), true);
  return result_id;
end
$$;

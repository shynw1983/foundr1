begin;

create index if not exists hq_supply_notification_source_idx on os_notifications(source_key);

-- Default preserves registrations created by already published OS clients.
alter table hq_supply_push_devices
  add column if not exists surface text not null default 'os' check (surface in ('os', 'store')),
  add column if not exists last_test_at timestamptz;

-- Inbox visibility is independent of whether any phone is enrolled or push is enabled.
-- Store inbox rows belong to scoped franchise managers; HQ inbox rows use HQ rights.
create or replace function hq_supply_notice_recipients(target_store uuid, target_surface text)
returns table(employee_id uuid) language sql stable as $$
  select e.id from employees e join stores s on s.id = target_store and s.status = 'active'
  where e.status = 'active' and (
    (target_surface = 'os' and (
      e.role = 'owner' or (e.role = 'manager' and not exists (
        select 1 from role_permissions p
        where p.role = e.role and p.permission_key = 'module.hq_supply_orders' and not p.is_enabled
      ))
    ))
    or (target_surface = 'store' and e.role in ('store_owner', 'store_manager')
      and not exists (
        select 1 from role_permissions p where p.role = e.role and p.permission_key = 'module.orders' and not p.is_enabled
      ) and exists (
        select 1 from employee_scopes scope
        where scope.employee_id = e.id and scope.scope_type = 'store' and scope.store_id = target_store
      )
    )
  )
$$;

-- The existing INSERT trigger applies equally to old and new app writers.
-- Completed/replayed old orders never fire it, so this creates no historical backfill.
create or replace function hq_supply_enqueue_new_order_push() returns trigger language plpgsql as $$
begin
  insert into os_notifications(recipient_employee_id, notification_type, title, message, href, source_key)
  select recipient.employee_id, 'hq_supply_order', '本部発注', '新しい発注が届きました。',
    '/os/supply-orders?storeId=' || new.store_id::text || '&orderId=' || new.id::text, 'hq-supply-order:' || new.id::text
  from hq_supply_notice_recipients(new.store_id, 'os') recipient
  on conflict (recipient_employee_id, source_key) where source_key <> '' do nothing;
  if current_setting('foundr1.hq_supply_push', true) = 'on' then
    insert into hq_supply_push_outbox(order_id) values (new.id) on conflict do nothing;
  end if;
  return new;
end
$$;

-- The Store enrollment is independent of customer-order geofence/away alerts.
-- Mirror module.orders defaults/owner lock and getSessionStoreScope on every send.
create or replace view hq_supply_push_active_store_sessions as
select s.id as session_id, e.id as employee_id, store.id as store_id
from employee_sessions s
join employees e on e.id = s.employee_id
join stores store on store.status = 'active'
where s.revoked_at is null and s.expires_at > now()
  and e.status = 'active' and e.session_version = s.session_version
  and e.role in ('owner', 'manager', 'store_owner', 'store_manager')
  and (e.role = 'owner' or not exists (
    select 1 from role_permissions p where p.role = e.role and p.permission_key = 'module.orders' and not p.is_enabled
  ))
  and (e.role in ('owner', 'manager') or exists (
    select 1 from employee_scopes scope
    where scope.employee_id = e.id and scope.scope_type = 'store' and scope.store_id = store.id
  ));

create or replace view hq_supply_push_eligible_devices as
select d.* from hq_supply_push_devices d
join hq_supply_push_active_sessions a on a.employee_id = d.employee_id and a.session_id = d.session_id
where d.surface = 'os' and d.revoked_at is null
union all
select d.* from hq_supply_push_devices d
join hq_supply_push_active_store_sessions a on a.employee_id = d.employee_id and a.session_id = d.session_id
  and a.store_id = d.scope_store_id
where d.surface = 'store' and d.revoked_at is null;

-- Preserve original new-order deliveries, including completed/claimed retry state.
alter table hq_supply_push_deliveries
  add column if not exists provider_outcome text
    check (provider_outcome in ('pending', 'sending', 'sent', 'retry', 'failed', 'expired', 'skipped')),
  add column if not exists error_code text check (length(error_code) <= 80),
  add column if not exists last_attempt_at timestamptz;
alter table hq_supply_push_deliveries alter column provider_outcome set default 'pending';

create table if not exists hq_supply_change_push_outbox (
  change_id uuid primary key references hq_supply_order_changes(id) on delete cascade,
  event_type text not null check (event_type in ('hq_supply_change_requested', 'hq_supply_change_applied')),
  created_at timestamptz not null default now(),
  fanout_at timestamptz
);
create index if not exists hq_supply_change_push_outbox_due_idx
  on hq_supply_change_push_outbox(created_at) where fanout_at is null;
create index if not exists hq_supply_change_push_outbox_retention_idx on hq_supply_change_push_outbox(created_at);

create table if not exists hq_supply_change_push_deliveries (
  change_id uuid not null references hq_supply_change_push_outbox(change_id) on delete cascade,
  installation_id uuid not null references hq_supply_push_devices(installation_id) on delete cascade,
  binding_id uuid not null,
  claim_id uuid,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  finished_at timestamptz,
  provider_outcome text not null default 'pending'
    check (provider_outcome in ('pending', 'sending', 'sent', 'retry', 'failed', 'expired', 'skipped')),
  error_code text check (length(error_code) <= 80),
  last_attempt_at timestamptz,
  primary key (change_id, installation_id)
);
create index if not exists hq_supply_change_push_delivery_due_idx
  on hq_supply_change_push_deliveries(next_attempt_at) where finished_at is null and attempts < 3;
create unique index if not exists hq_supply_change_push_delivery_claim_idx
  on hq_supply_change_push_deliveries(claim_id) where claim_id is not null;
create index if not exists hq_supply_change_push_delivery_installation_idx
  on hq_supply_change_push_deliveries(installation_id);

create or replace function hq_supply_enqueue_change_push() returns trigger language plpgsql as $$
declare
  event_type text;
  target_store uuid;
  target_surface text;
begin
  if new.source = 'store' and new.status = 'pending' then
    event_type := 'hq_supply_change_requested';
    target_surface := 'os';
  elsif new.source = 'headquarters' and new.status = 'applied' then
    event_type := 'hq_supply_change_applied';
    target_surface := 'store';
  else
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.source = new.source and old.status = new.status then return new; end if;
  end if;
  select store_id into target_store from hq_supply_orders where id = new.order_id;
  insert into os_notifications(recipient_employee_id, notification_type, title, message, href, source_key)
  select recipient.employee_id, event_type, '本部発注',
    case when target_surface = 'os' then '発注の変更申請が届きました。'
      else '本部が発注内容を変更しました。確認してください。' end,
    '/' || target_surface || '/supply-orders?storeId=' || target_store::text || '&orderId=' || new.order_id::text,
    'hq-supply-change:' || new.id::text
  from hq_supply_notice_recipients(target_store, target_surface) recipient
  on conflict (recipient_employee_id, source_key) where source_key <> '' do nothing;
  if current_setting('foundr1.hq_supply_change_push', true) = 'on' then
    insert into hq_supply_change_push_outbox(change_id, event_type) values (new.id, event_type)
      on conflict do nothing;
  end if;
  return new;
end
$$;

drop trigger if exists hq_supply_enqueue_change_push on hq_supply_order_changes;
create trigger hq_supply_enqueue_change_push after insert or update on hq_supply_order_changes
for each row execute function hq_supply_enqueue_change_push();

-- Old server deployments still use hq_supply_change_action unchanged. A feature-disabled
-- writer does not enqueue, and no historical requests are backfilled at migration time.
create or replace function hq_supply_change_with_push(target_store uuid, actor uuid, operation text, payload jsonb)
returns uuid language plpgsql as $$
declare
  previous_push text := current_setting('foundr1.hq_supply_change_push', true);
  result_id uuid;
begin
  perform set_config('foundr1.hq_supply_change_push', 'on', true);
  result_id := hq_supply_change_action(target_store, actor, operation, payload);
  perform set_config('foundr1.hq_supply_change_push', coalesce(previous_push, ''), true);
  return result_id;
end
$$;

commit;

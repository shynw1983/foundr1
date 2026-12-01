begin;

alter table hq_supply_orders
  add column if not exists fulfillment_method text check (fulfillment_method in ('delivery', 'pickup')),
  add column if not exists preferred_at timestamp without time zone
    check (preferred_at is null or fulfillment_method is not null),
  add column if not exists scheduled_at timestamp without time zone;

-- The timestamps are Japanese local date/times. Keep the schedule and the
-- existing order or acceptance in one transaction and under the same lock.
create or replace function hq_supply_apply_with_schedule(target_store uuid, actor uuid, operation text, payload jsonb)
returns uuid language plpgsql as $$
declare
  previous_order hq_supply_orders%rowtype;
  result_id uuid;
  method text;
  preference timestamp without time zone;
  schedule timestamp without time zone;
begin
  if operation not in ('order', 'accept') then
    return hq_supply_apply(target_store, actor, operation, payload);
  end if;

  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  if operation = 'order' then
    method := payload->>'fulfillmentMethod';
    preference := (payload->>'preferredAt')::timestamp;
    select * into previous_order from hq_supply_orders
      where store_id = target_store and request_id = (payload->>'requestId')::uuid;
    if found and (previous_order.fulfillment_method is distinct from method
      or previous_order.preferred_at is distinct from preference) then
      return null;
    end if;
  else
    schedule := (payload->>'scheduledAt')::timestamp;
    select * into previous_order from hq_supply_orders
      where store_id = target_store and id = (payload->>'orderId')::uuid;
    if found then
      if previous_order.fulfillment_method = 'pickup' and payload->>'expectedDate' is not null then return null; end if;
      if previous_order.status <> 'requested' and previous_order.scheduled_at is distinct from schedule then return null; end if;
    end if;
  end if;

  result_id := hq_supply_apply(target_store, actor, operation, payload);
  if result_id is null then return null; end if;

  if operation = 'order' and previous_order.id is null then
    update hq_supply_orders set fulfillment_method = method, preferred_at = preference where id = result_id;
  elsif operation = 'accept' and previous_order.status = 'requested' then
    update hq_supply_orders set scheduled_at = schedule where id = result_id and status = 'accepted';
  end if;
  return result_id;
end
$$;

commit;

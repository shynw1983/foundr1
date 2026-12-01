begin;

-- Preserve the value recorded by the initial shipment so an earlier shipment
-- request can be replayed exactly even after a date correction.
alter table hq_supply_deliveries add column if not exists original_shipped_at timestamptz;

create or replace function hq_supply_correct_handover_time(target_store uuid, actor uuid, payload jsonb)
returns uuid language plpgsql as $$
declare
  delivery_row hq_supply_deliveries%rowtype;
  target_delivery uuid := (payload->>'deliveryId')::uuid;
  action_id uuid := (payload->>'requestId')::uuid;
  expected_time timestamptz := (payload->>'expectedShippedAt')::timestamptz;
  actual_time timestamptz := hq_supply_jst_minute(payload->>'shippedAt');
  audit_action constant text := 'hq_supply.handover_time_corrected';
begin
  if actor is null or action_id is null or expected_time is null or actual_time is null
    or actual_time > clock_timestamp() then return null; end if;

  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  perform 1 from stores where id = target_store and status = 'active' for share;
  if not found then return null; end if;
  select d.* into delivery_row from hq_supply_deliveries d
    join hq_supply_order_items i on i.id = d.order_item_id
    join hq_supply_orders o on o.id = i.order_id
    where d.id = target_delivery and o.store_id = target_store for update of d;
  if not found then return null; end if;

  if exists (select 1 from os_audit_logs where id = action_id) then
    if exists (
      select 1 from os_audit_logs a where a.id = action_id and a.action = audit_action
        and a.actor_employee_id = actor and a.target_type = 'hq_supply_delivery'
        and a.target_id = target_delivery::text and a.metadata->>'storeId' = target_store::text
        and (a.metadata->>'previousShippedAt')::timestamptz = expected_time
        and (a.metadata->>'shippedAt')::timestamptz = actual_time
    ) then return target_delivery; end if;
    return null;
  end if;

  if delivery_row.shipped_at <> expected_time then return null; end if;
  -- Minute precision is intentional. Selecting the displayed minute again
  -- does not rewrite the originally recorded seconds.
  if actual_time = date_trunc('minute', delivery_row.shipped_at) then return target_delivery; end if;
  if actual_time > delivery_row.received_at then
    raise exception 'hq_supply_handover_after_receipt' using errcode = 'P0001';
  end if;

  update hq_supply_deliveries set shipped_at = actual_time,
    original_shipped_at = coalesce(delivery_row.original_shipped_at, delivery_row.shipped_at)
    where id = target_delivery;
  insert into os_audit_logs(id, actor_employee_id, action, target_type, target_id, metadata)
    values (action_id, actor, audit_action, 'hq_supply_delivery', target_delivery::text,
      jsonb_build_object('storeId', target_store, 'previousShippedAt', delivery_row.shipped_at, 'shippedAt', actual_time));
  return target_delivery;
end
$$;

create or replace function hq_supply_record_delivery(target_store uuid, actor uuid, operation text, payload jsonb)
returns uuid language plpgsql as $$
declare
  delivery_row hq_supply_deliveries%rowtype;
  result_id uuid;
  target_id uuid;
  event_request_id uuid;
  event_quantity integer;
  actual_time timestamptz;
begin
  if operation not in ('ship', 'receive') then return null; end if;
  if operation = 'ship' and payload->>'shippedAt' is null then
    return hq_supply_change_action(target_store, actor, operation, payload);
  elsif operation = 'receive' and payload->>'receivedAt' is null then
    return hq_supply_apply(target_store, actor, operation, payload);
  end if;

  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  perform 1 from stores where id = target_store and status = 'active' for share;
  if not found then return null; end if;
  if coalesce(payload->>'quantity', '') !~ '^[0-9]{1,3}$' then return null; end if;
  event_quantity := (payload->>'quantity')::integer;
  actual_time := hq_supply_jst_minute(payload->>(case when operation = 'ship' then 'shippedAt' else 'receivedAt' end));
  if actual_time is null or actual_time > clock_timestamp() then return null; end if;

  if operation = 'ship' then
    if event_quantity not between 1 and 999 then return null; end if;
    target_id := (payload->>'itemId')::uuid;
    event_request_id := (payload->>'requestId')::uuid;
    select * into delivery_row from hq_supply_deliveries d where d.request_id = event_request_id for update;
    if found then
      if delivery_row.order_item_id = target_id and delivery_row.quantity = event_quantity and delivery_row.shipped_by = actor
        and coalesce(delivery_row.original_shipped_at, delivery_row.shipped_at) = actual_time and exists (
          select 1 from hq_supply_order_items i join hq_supply_orders o on o.id = i.order_id
          where i.id = target_id and o.store_id = target_store
        ) then return delivery_row.id; end if;
      return null;
    end if;
    -- The original writer and insert guard own remaining-quantity, closed-order
    -- and plan-consumption rules. Only this new, still-locked row gets actual time.
    result_id := hq_supply_change_action(target_store, actor, operation, payload);
    if result_id is null then return null; end if;
    update hq_supply_deliveries d set shipped_at = actual_time,
      shipped_recorded_at = coalesce(d.shipped_recorded_at, clock_timestamp())
      where d.id = result_id;
    return result_id;
  end if;

  target_id := (payload->>'deliveryId')::uuid;
  select d.* into delivery_row from hq_supply_deliveries d
    join hq_supply_order_items i on i.id = d.order_item_id
    join hq_supply_orders o on o.id = i.order_id
    where d.id = target_id and o.store_id = target_store for update of d;
  if not found or event_quantity > delivery_row.quantity then return null; end if;
  if actual_time < (date_trunc('minute', delivery_row.shipped_at at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo')
    then return null; end if;
  if delivery_row.received_at is not null then
    -- An explicit receipt replay still matches its selected minute after a later
    -- correction to the handover, including receipts clamped to the old seconds.
    if delivery_row.received_quantity = event_quantity and delivery_row.received_by = actor
      and (delivery_row.received_at = greatest(actual_time, delivery_row.shipped_at)
        or (delivery_row.received_recorded_at is not null
          and actual_time = date_trunc('minute', delivery_row.received_at))) then return delivery_row.id; end if;
    return null;
  end if;
  -- An existing full-precision handover at 10:00:40 and a user selecting 10:00
  -- refer to the same minute. Preserve chronology by retaining the later instant.
  actual_time := greatest(actual_time, delivery_row.shipped_at);
  if actual_time > clock_timestamp() then return null; end if;
  if exists (select 1 from hq_supply_invoice_deliveries where delivery_id = target_id) then return null; end if;
  result_id := hq_supply_apply(target_store, actor, operation, payload);
  if result_id is null then return null; end if;
  -- We checked it was unconfirmed before calling the original receipt writer.
  -- Replays and issued invoice records never enter this update.
  update hq_supply_deliveries d set received_at = actual_time, received_recorded_at = clock_timestamp()
    where d.id = result_id;
  -- No existing invoice is changed. Backdated, still-unbilled receipts retain the
  -- established cutoff rule and are collected by the next eligible invoice.
  return result_id;
end
$$;

commit;

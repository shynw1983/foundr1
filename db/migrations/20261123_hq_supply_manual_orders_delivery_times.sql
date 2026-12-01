begin;

-- Actual order time remains created_at; entry/audit time is separate. Do not
-- stamp legacy records with the migration clock: readers fall back to created_at.
alter table hq_supply_orders
  add column if not exists source text not null default 'store' check (source in ('store', 'headquarters_manual')),
  add column if not exists entered_at timestamptz,
  add column if not exists entered_by uuid references employees(id) on delete set null,
  add column if not exists manual_reason text check (manual_reason is null or length(btrim(manual_reason)) between 1 and 240),
  add column if not exists manual_request jsonb check (manual_request is null or jsonb_typeof(manual_request) = 'object');
alter table hq_supply_orders alter column entered_at set default clock_timestamp();

-- Explicit actual handover/receipt times must not impersonate the moment an
-- operator entered the record. Old rows retain NULL and their original clocks.
alter table hq_supply_deliveries
  add column if not exists shipped_recorded_at timestamptz,
  add column if not exists received_recorded_at timestamptz;
alter table hq_supply_deliveries alter column shipped_recorded_at set default clock_timestamp();

-- The API and schedules use Japanese local minute inputs, regardless of the
-- connection's timezone. Reject normalized/overflow dates instead of guessing.
create or replace function hq_supply_jst_minute(value text)
returns timestamptz language plpgsql immutable strict as $$
declare
  local_time timestamp without time zone;
begin
  if value !~ '^[2-9][0-9]{3}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]$' then return null; end if;
  local_time := value::timestamp without time zone;
  if to_char(local_time, 'YYYY-MM-DD"T"HH24:MI') <> value then return null; end if;
  return local_time at time zone 'Asia/Tokyo';
exception when invalid_datetime_format or datetime_field_overflow then
  return null;
end
$$;

-- Called only after current HQ permission and target-store authorization.
-- Enter the outside-system agreement already accepted; the existing new-order
-- notification trigger runs only for INSERT status=requested, so this emits none.
create or replace function hq_supply_manual_order(target_store uuid, actor uuid, payload jsonb)
returns uuid language plpgsql as $$
declare
  previous_order hq_supply_orders%rowtype;
  result_id uuid;
  entry_time timestamptz := clock_timestamp();
  actual_order_time timestamptz;
  schedule_time timestamptz;
  method text := payload->>'fulfillmentMethod';
  reason text := nullif(btrim(payload->>'reason'), '');
  canonical_items jsonb;
  request_document jsonb;
  expected_lines integer;
  actual_lines integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  perform 1 from stores where id = target_store and status = 'active' for share;
  if not found then return null; end if;
  if actor is null or method is null or method not in ('pickup', 'delivery')
    or coalesce(payload->>'requestId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or jsonb_typeof(payload->'items') is distinct from 'array'
    or (payload->>'reason' is not null and jsonb_typeof(payload->'reason') <> 'string')
    or length(coalesce(reason, '')) > 240 then return null; end if;
  expected_lines := jsonb_array_length(payload->'items');
  if expected_lines not between 1 and 100 then return null; end if;
  if exists (
    select 1 from jsonb_array_elements(payload->'items') entry
    where jsonb_typeof(entry) is distinct from 'object'
      or coalesce(entry->>'productId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or jsonb_typeof(entry->'quantity') is distinct from 'number'
      or coalesce(entry->>'quantity', '') !~ '^[1-9][0-9]{0,2}$'
      or jsonb_typeof(entry->'unitPrice') is distinct from 'number'
      or coalesce(entry->>'unitPrice', '') !~ '^[1-9][0-9]{0,8}$'
      or jsonb_typeof(entry->'unit') is distinct from 'string'
      or length(btrim(coalesce(entry->>'unit', ''))) not between 1 and 200
  ) then return null; end if;
  if exists (
    select 1 from jsonb_array_elements(payload->'items') entry
    where (entry->>'unitPrice')::integer > 100000000
  ) or (
    select count(distinct (entry->>'productId')::uuid) from jsonb_array_elements(payload->'items') entry
  ) <> expected_lines then return null; end if;

  actual_order_time := case when payload->>'orderedAt' is null then entry_time
    else hq_supply_jst_minute(payload->>'orderedAt') end;
  schedule_time := hq_supply_jst_minute(payload->>'scheduledAt');
  if actual_order_time is null or actual_order_time > clock_timestamp()
    or (payload->>'scheduledAt' is not null and schedule_time is null) then return null; end if;

  select jsonb_agg(jsonb_build_object(
      'productId', (entry->>'productId')::uuid, 'quantity', (entry->>'quantity')::integer,
      'unitPrice', (entry->>'unitPrice')::integer, 'unit', entry->>'unit'
    ) order by (entry->>'productId')::uuid)
    into canonical_items from jsonb_array_elements(payload->'items') entry;
  request_document := jsonb_build_object('items', canonical_items, 'orderedAt', payload->>'orderedAt',
    'fulfillmentMethod', method, 'scheduledAt', payload->>'scheduledAt', 'reason', reason);
  select * into previous_order from hq_supply_orders
    where store_id = target_store and request_id = (payload->>'requestId')::uuid;
  if found then
    if previous_order.source = 'headquarters_manual' and previous_order.entered_by = actor
      and previous_order.manual_request = request_document then return previous_order.id; end if;
    return null;
  end if;

  perform 1 from products p where p.id in (
    select (entry->>'productId')::uuid from jsonb_array_elements(canonical_items) entry
  ) order by p.id for share;
  insert into hq_supply_orders(store_id, requested_by, request_id, request_items, status,
    fulfillment_method, scheduled_at, confirmed_by, confirmed_at, created_at,
    source, entered_at, entered_by, manual_reason, manual_request)
  values (target_store, actor, (payload->>'requestId')::uuid, canonical_items, 'accepted',
    method, schedule_time at time zone 'Asia/Tokyo', actor, entry_time, actual_order_time,
    'headquarters_manual', entry_time, actor, reason, request_document)
  returning id into result_id;

  insert into hq_supply_order_items(order_id, product_id, name, unit, unit_price,
    requested_quantity, accepted_quantity, effective_quantity)
  select result_id, p.product_id, p.name, offer.unit, offer.unit_price,
    (entry->>'quantity')::integer, (entry->>'quantity')::integer, (entry->>'quantity')::integer
  from jsonb_array_elements(canonical_items) entry
  join hq_supply_offers offer on offer.store_id = target_store and offer.product_id = (entry->>'productId')::uuid
  join hq_supply_eligible_products(target_store) p on p.product_id = offer.product_id and p.unit = offer.unit
  where offer.active and offer.unit_price = (entry->>'unitPrice')::integer and offer.unit = entry->>'unit';
  get diagnostics actual_lines = row_count;
  if actual_lines <> expected_lines then
    raise exception 'hq_supply_catalog_changed' using errcode = 'P0001';
  end if;
  return result_id;
end
$$;

-- Explicit event times only. Omitted/null input delegates to the original writer,
-- retaining its full-precision clock and legacy replay behavior.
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
        and delivery_row.shipped_at = actual_time and exists (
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
  -- An existing full-precision handover at 10:00:40 and a user selecting 10:00
  -- refer to the same minute. Preserve chronology by retaining the later instant.
  actual_time := greatest(actual_time, delivery_row.shipped_at);
  if actual_time > clock_timestamp() then return null; end if;
  if delivery_row.received_at is not null then
    if delivery_row.received_quantity = event_quantity and delivery_row.received_by = actor
      and delivery_row.received_at = actual_time then return delivery_row.id; end if;
    return null;
  end if;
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

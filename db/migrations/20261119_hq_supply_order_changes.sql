begin;

alter table hq_supply_orders
  add column if not exists revision integer not null default 0 check (revision >= 0),
  add column if not exists close_reason text check (close_reason in ('cancelled', 'replaced')),
  add column if not exists replaces_order_id uuid references hq_supply_orders(id);

alter table hq_supply_order_items
  add column if not exists effective_quantity integer check (effective_quantity between 0 and 999);

create table if not exists hq_supply_order_changes (
  id uuid primary key,
  order_id uuid not null references hq_supply_orders(id),
  source text not null check (source in ('store', 'headquarters')),
  kind text not null check (kind in ('amend', 'cancel', 'replace')),
  reason text not null check (length(btrim(reason)) between 1 and 240),
  lines jsonb not null check (jsonb_typeof(lines) = 'array'),
  request_payload jsonb not null,
  status text not null check (status in ('pending', 'applied', 'rejected')),
  requested_by uuid references employees(id) on delete set null,
  requested_at timestamptz not null default clock_timestamp(),
  expected_revision integer not null check (expected_revision >= 0),
  resolved_by uuid references employees(id) on delete set null,
  resolved_at timestamptz,
  resolution_reason text,
  replacement_order_id uuid references hq_supply_orders(id),
  check ((status = 'pending') = (resolved_at is null))
);
create index if not exists hq_supply_order_changes_order_idx
  on hq_supply_order_changes(order_id, requested_at desc);
create unique index if not exists hq_supply_order_changes_pending_idx
  on hq_supply_order_changes(order_id) where status = 'pending';
create unique index if not exists hq_supply_orders_replaces_idx
  on hq_supply_orders(replaces_order_id) where replaces_order_id is not null;

-- Plans describe only quantities still awaiting handover. Actual handovers and
-- store confirmations remain immutable records in hq_supply_deliveries.
create table if not exists hq_supply_delivery_plans (
  id uuid primary key default gen_random_uuid(),
  order_item_id uuid not null references hq_supply_order_items(id),
  scheduled_at timestamp without time zone,
  quantity integer not null check (quantity between 1 and 999)
);
create index if not exists hq_supply_delivery_plans_item_idx
  on hq_supply_delivery_plans(order_item_id, scheduled_at, id);

-- Enforce the effective quantity for old and new app deployments alike. A
-- pending handover reserves its whole quantity until the store confirms it.
create or replace function hq_supply_guard_delivery_insert() returns trigger language plpgsql as $$
declare
  target_store uuid;
  order_row hq_supply_orders%rowtype;
  item_row hq_supply_order_items%rowtype;
  accounted integer;
  unplanned integer;
  consumed integer;
  plan_row hq_supply_delivery_plans%rowtype;
begin
  select o.store_id into target_store from hq_supply_order_items i
    join hq_supply_orders o on o.id = i.order_id where i.id = new.order_item_id;
  if target_store is null then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));

  select * into item_row from hq_supply_order_items where id = new.order_item_id;
  select * into order_row from hq_supply_orders where id = item_row.order_id;
  select coalesce(sum(coalesce(received_quantity, quantity)), 0)::integer into accounted
    from hq_supply_deliveries where order_item_id = item_row.id;
  if order_row.status <> 'accepted' or order_row.close_reason is not null
    or new.quantity > coalesce(item_row.effective_quantity, item_row.accepted_quantity, item_row.requested_quantity) - accounted then
    raise exception 'hq_supply_quantity_changed' using errcode = 'P0001';
  end if;

  unplanned := new.quantity;
  for plan_row in select * from hq_supply_delivery_plans where order_item_id = item_row.id
    order by scheduled_at nulls last, id for update
  loop
    exit when unplanned = 0;
    consumed := least(unplanned, plan_row.quantity);
    if consumed = plan_row.quantity then
      delete from hq_supply_delivery_plans where id = plan_row.id;
    else
      update hq_supply_delivery_plans set quantity = quantity - consumed where id = plan_row.id;
    end if;
    unplanned := unplanned - consumed;
  end loop;
  return new;
end
$$;

drop trigger if exists hq_supply_guard_delivery_insert on hq_supply_deliveries;
create trigger hq_supply_guard_delivery_insert before insert on hq_supply_deliveries
for each row execute function hq_supply_guard_delivery_insert();

create or replace function hq_supply_change_action(target_store uuid, actor uuid, operation text, payload jsonb)
returns uuid language plpgsql as $$
declare
  order_row hq_supply_orders%rowtype;
  item_row hq_supply_order_items%rowtype;
  change_row hq_supply_order_changes%rowtype;
  delivery_row hq_supply_deliveries%rowtype;
  line jsonb;
  batch jsonb;
  change_lines jsonb;
  request_document jsonb;
  action_id uuid;
  target_order_id uuid;
  target_item_id uuid;
  replacement_id uuid;
  replacement_item_id uuid;
  mode text;
  change_reason text;
  decision text;
  scheduled timestamp without time zone;
  expected integer;
  expected_status text;
  accounted integer;
  requested integer;
  batch_quantity integer;
  remaining integer;
  total_remaining integer := 0;
  total_effective integer := 0;
  new_order_items jsonb := '[]'::jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  perform 1 from stores where id = target_store and status = 'active' for share;
  if not found then return null; end if;

  if operation = 'ship' then
    target_item_id := (payload->>'itemId')::uuid;
    action_id := (payload->>'requestId')::uuid;
    requested := (payload->>'quantity')::integer;
    select * into item_row from hq_supply_order_items where id = target_item_id;
    select * into order_row from hq_supply_orders where id = item_row.order_id and store_id = target_store;
    if not found then return null; end if;
    select * into delivery_row from hq_supply_deliveries d where d.request_id = action_id;
    if found then
      if delivery_row.order_item_id = target_item_id and delivery_row.quantity = requested and delivery_row.shipped_by = actor then
        return delivery_row.id;
      end if;
      return null;
    end if;
    if order_row.status <> 'accepted' or order_row.close_reason is not null or requested not between 1 and 999 then return null; end if;
    select coalesce(sum(coalesce(received_quantity, quantity)), 0)::integer into accounted
      from hq_supply_deliveries where order_item_id = target_item_id;
    if requested > coalesce(item_row.effective_quantity, item_row.accepted_quantity, item_row.requested_quantity) - accounted then
      return null;
    end if;
    insert into hq_supply_deliveries(order_item_id, request_id, quantity, shipped_by)
      values (target_item_id, action_id, requested, actor) returning id into action_id;
    return action_id;
  end if;

  if operation = 'resolveChange' then
    action_id := (payload->>'changeId')::uuid;
    decision := payload->>'decision';
    if decision is null or decision not in ('approve', 'reject') then return null; end if;
    select c.* into change_row from hq_supply_order_changes c
      join hq_supply_orders o on o.id = c.order_id
      where c.id = action_id and o.store_id = target_store and c.source = 'store';
    if not found then return null; end if;
    if change_row.status <> 'pending' then
      if (decision = 'approve' and change_row.status = 'applied') or (decision = 'reject' and change_row.status = 'rejected') then
        return action_id;
      end if;
      return null;
    end if;
    if decision = 'reject' then
      update hq_supply_order_changes set status = 'rejected', resolved_by = actor, resolved_at = clock_timestamp()
        where id = action_id;
      return action_id;
    end if;
    target_order_id := change_row.order_id;
    mode := change_row.kind;
    change_reason := change_row.reason;
    expected := change_row.expected_revision;
    expected_status := change_row.request_payload->>'expectedStatus';
    change_lines := change_row.lines;
    request_document := change_row.request_payload;
  elsif operation in ('requestChange', 'applyChange') then
    action_id := (payload->>'requestId')::uuid;
    target_order_id := (payload->>'orderId')::uuid;
    mode := payload->>'mode';
    change_reason := btrim(payload->>'reason');
    expected := (payload->>'expectedRevision')::integer;
    expected_status := payload->>'expectedStatus';
    change_lines := payload->'items';
    if action_id is null or target_order_id is null or mode is null or mode not in ('amend', 'cancel', 'replace')
      or change_reason is null or length(change_reason) not between 1 and 240 or expected is null or expected < 0
      or expected_status is null or expected_status not in ('requested', 'accepted')
      or jsonb_typeof(change_lines) is distinct from 'array' then return null; end if;
    request_document := jsonb_build_object('orderId', target_order_id, 'requestId', action_id, 'mode', mode,
      'reason', change_reason, 'expectedRevision', expected, 'expectedStatus', expected_status, 'items', change_lines);
    select c.* into change_row from hq_supply_order_changes c join hq_supply_orders o on o.id = c.order_id
      where c.id = action_id and o.store_id = target_store;
    if found then
      if change_row.order_id = target_order_id and change_row.requested_by = actor and change_row.request_payload = request_document
        and change_row.source = (case when operation = 'requestChange' then 'store' else 'headquarters' end) then
        return action_id;
      end if;
      return null;
    end if;
  else
    return null;
  end if;

  select * into order_row from hq_supply_orders o where o.id = target_order_id and o.store_id = target_store;
  if not found or order_row.close_reason is not null or order_row.status = 'declined'
    or order_row.revision <> expected or order_row.status <> expected_status then return null; end if;
  if jsonb_array_length(change_lines) <> (select count(*) from hq_supply_order_items i where i.order_id = target_order_id)
    or (select count(distinct entry->>'itemId') from jsonb_array_elements(change_lines) entry) <> jsonb_array_length(change_lines)
    then return null; end if;

  -- The accounted snapshot protects both confirmed receipts and handovers still
  -- awaiting confirmation. A changed receipt invalidates an older proposal.
  for line in select value from jsonb_array_elements(change_lines)
  loop
    target_item_id := (line->>'itemId')::uuid;
    select * into item_row from hq_supply_order_items i where i.id = target_item_id and i.order_id = target_order_id;
    if not found or jsonb_typeof(line->'batches') is distinct from 'array'
      or coalesce(line->>'accountedQuantity', '') !~ '^[0-9]{1,3}$' then return null; end if;
    if jsonb_array_length(line->'batches') > 12 then return null; end if;
    select coalesce(sum(coalesce(received_quantity, quantity)), 0)::integer into accounted
      from hq_supply_deliveries where order_item_id = target_item_id;
    if accounted <> (line->>'accountedQuantity')::integer then return null; end if;
    remaining := 0;
    for batch in select value from jsonb_array_elements(line->'batches')
    loop
      if coalesce(batch->>'quantity', '') !~ '^[0-9]{1,3}$' then return null; end if;
      batch_quantity := (batch->>'quantity')::integer;
      if batch_quantity < 1 then return null; end if;
      if batch->>'scheduledAt' is not null then
        if batch->>'scheduledAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$' then return null; end if;
        scheduled := (batch->>'scheduledAt')::timestamp;
        if to_char(scheduled, 'YYYY-MM-DD"T"HH24:MI') <> batch->>'scheduledAt' then return null; end if;
      end if;
      remaining := remaining + batch_quantity;
    end loop;
    if remaining + (case when mode = 'replace' then 0 else accounted end) > 999
      or (mode = 'cancel' and remaining <> 0) then return null; end if;
    total_remaining := total_remaining + remaining;
    total_effective := total_effective + accounted + remaining;
    if mode = 'replace' and remaining > 0 then
      new_order_items := new_order_items || jsonb_build_array(jsonb_build_object(
        'productId', item_row.product_id, 'quantity', remaining, 'unitPrice', item_row.unit_price, 'unit', item_row.unit));
    end if;
  end loop;
  if mode = 'replace' and (total_remaining = 0 or exists (
    select 1 from hq_supply_orders o where o.store_id = target_store and o.request_id = action_id
  )) then return null; end if;

  if operation = 'requestChange' then
    if exists (select 1 from hq_supply_order_changes c where c.order_id = target_order_id and c.status = 'pending') then return null; end if;
    insert into hq_supply_order_changes(id, order_id, source, kind, reason, lines, request_payload, status, requested_by, expected_revision)
      values (action_id, target_order_id, 'store', mode, change_reason, change_lines, request_document, 'pending', actor, expected);
    return action_id;
  end if;

  if mode = 'replace' then
    insert into hq_supply_orders(store_id, requested_by, request_id, request_items, status, fulfillment_method,
      confirmed_by, confirmed_at, revision, replaces_order_id)
      values (target_store, coalesce(order_row.requested_by, actor), action_id, new_order_items, 'accepted', order_row.fulfillment_method,
        actor, clock_timestamp(), 1, target_order_id) returning id into replacement_id;
  end if;

  delete from hq_supply_delivery_plans p using hq_supply_order_items i where p.order_item_id = i.id and i.order_id = target_order_id;
  for line in select value from jsonb_array_elements(change_lines)
  loop
    target_item_id := (line->>'itemId')::uuid;
    accounted := (line->>'accountedQuantity')::integer;
    select coalesce(sum((b->>'quantity')::integer), 0)::integer into remaining from jsonb_array_elements(line->'batches') b;
    select * into item_row from hq_supply_order_items i where i.id = target_item_id;
    update hq_supply_order_items i
      set effective_quantity = accounted + case when mode = 'amend' then remaining else 0 end
      where i.id = target_item_id;
    if mode = 'replace' and remaining > 0 then
      insert into hq_supply_order_items(order_id, product_id, name, unit, unit_price, requested_quantity, accepted_quantity, effective_quantity)
        values (replacement_id, item_row.product_id, item_row.name, item_row.unit, item_row.unit_price, remaining, remaining, remaining)
        returning id into replacement_item_id;
    end if;
    if mode = 'amend' or (mode = 'replace' and remaining > 0) then
      for batch in select value from jsonb_array_elements(line->'batches')
      loop
        insert into hq_supply_delivery_plans(order_item_id, scheduled_at, quantity)
          values (case when mode = 'amend' then target_item_id else replacement_item_id end,
            (batch->>'scheduledAt')::timestamp, (batch->>'quantity')::integer);
      end loop;
    end if;
  end loop;

  update hq_supply_orders o set revision = revision + 1,
    close_reason = case mode when 'cancel' then 'cancelled' when 'replace' then 'replaced' else null end,
    status = case when order_row.status = 'requested' then
      case when mode = 'amend' and total_effective > 0 then 'accepted' else 'declined' end else o.status end,
    confirmed_by = case when order_row.status = 'requested' then actor else o.confirmed_by end,
    confirmed_at = case when order_row.status = 'requested' then clock_timestamp() else o.confirmed_at end
    where o.id = target_order_id;

  if operation = 'applyChange' then
    update hq_supply_order_changes c set status = 'rejected', resolved_by = actor, resolved_at = clock_timestamp(),
      resolution_reason = 'superseded_by_headquarters' where c.order_id = target_order_id and c.status = 'pending';
    insert into hq_supply_order_changes(id, order_id, source, kind, reason, lines, request_payload, status,
      requested_by, expected_revision, resolved_by, resolved_at, replacement_order_id)
      values (action_id, target_order_id, 'headquarters', mode, change_reason, change_lines, request_document, 'applied',
        actor, expected, actor, clock_timestamp(), replacement_id);
  else
    update hq_supply_order_changes set status = 'applied', resolved_by = actor, resolved_at = clock_timestamp(),
      replacement_order_id = replacement_id where id = action_id;
  end if;
  return action_id;
end
$$;

commit;

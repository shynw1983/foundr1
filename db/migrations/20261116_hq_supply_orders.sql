begin;

create table if not exists hq_supply_offers (
  store_id uuid not null references stores(id),
  product_id uuid not null references products(id) on delete cascade,
  unit text not null check (btrim(unit) <> ''),
  unit_price integer not null check (unit_price between 1 and 100000000),
  active boolean not null default true,
  updated_by uuid references employees(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (store_id, product_id)
);

create table if not exists hq_supply_orders (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  requested_by uuid references employees(id) on delete set null,
  request_id uuid not null,
  request_items jsonb not null,
  status text not null default 'requested' check (status in ('requested', 'accepted', 'declined')),
  expected_date date,
  confirmed_by uuid references employees(id) on delete set null,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (store_id, request_id)
);
create index if not exists hq_supply_orders_store_created_idx on hq_supply_orders (store_id, created_at desc);

create table if not exists hq_supply_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references hq_supply_orders(id),
  product_id uuid not null, -- SKU snapshot remains stable when the master is removed
  name text not null,
  unit text not null,
  unit_price integer not null check (unit_price between 1 and 100000000),
  requested_quantity integer not null check (requested_quantity between 1 and 999),
  accepted_quantity integer check (accepted_quantity between 0 and requested_quantity)
);
create index if not exists hq_supply_order_items_order_idx on hq_supply_order_items (order_id);

create table if not exists hq_supply_deliveries (
  id uuid primary key default gen_random_uuid(),
  order_item_id uuid not null references hq_supply_order_items(id),
  request_id uuid not null unique,
  quantity integer not null check (quantity between 1 and 999),
  shipped_by uuid references employees(id) on delete set null,
  shipped_at timestamptz not null default clock_timestamp(),
  received_quantity integer check (received_quantity between 0 and quantity),
  received_by uuid references employees(id) on delete set null,
  received_at timestamptz,
  check ((received_quantity is null) = (received_at is null))
);
create index if not exists hq_supply_deliveries_item_idx on hq_supply_deliveries (order_item_id);

create table if not exists hq_supply_invoices (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  billing_month date not null check (extract(day from billing_month) = 1),
  issued_by uuid references employees(id) on delete set null,
  issued_at timestamptz not null default clock_timestamp(),
  paid_by uuid references employees(id) on delete set null,
  paid_at timestamptz,
  unique (store_id, billing_month)
);

create table if not exists hq_supply_invoice_deliveries (
  invoice_id uuid not null references hq_supply_invoices(id),
  delivery_id uuid primary key references hq_supply_deliveries(id)
);
create index if not exists hq_supply_invoice_deliveries_invoice_idx on hq_supply_invoice_deliveries (invoice_id);

-- A supply offer requires the SKU's current publication and orderability at that store.
create or replace function hq_supply_eligible_products(target_store uuid)
returns table (product_id uuid, name text, unit text)
language sql stable as $$
  select p.id, p.name, p.unit
  from products p
  left join lateral (
    select count(*) as total, bool_or(usage.is_orderable) as enabled
    from product_brand_usages usage
    join store_brands sb on sb.brand_id = usage.brand_id and sb.store_id = target_store
    where usage.product_id = p.id
  ) brand on true
  where p.is_orderable and btrim(p.unit) <> ''
    and (p.brand_scope = 'common' or (p.brand_scope = 'specific' and brand.total > 0))
    and (brand.total = 0 or brand.enabled)
    and (p.catalog_visibility = 'brand_stores' or (
      p.catalog_visibility = 'selected_stores' and exists (
        select 1 from product_catalog_store_grants g where g.store_id = target_store and g.product_id = p.id
      )
    ))
$$;

create or replace function hq_supply_billable_deliveries(target_store uuid)
returns table (delivery_id uuid, received_at timestamptz, quantity integer, amount bigint)
language sql stable as $$
  select d.id, d.received_at, d.received_quantity, d.received_quantity::bigint * i.unit_price
  from hq_supply_deliveries d
  join hq_supply_order_items i on i.id = d.order_item_id
  join hq_supply_orders o on o.id = i.order_id
  where o.store_id = target_store and d.received_quantity > 0
    and not exists (select 1 from hq_supply_invoice_deliveries b where b.delivery_id = d.id)
$$;

-- Called after application authorization. A store lock serializes acceptance,
-- shipments, receipt confirmation and billing, including concurrent retry requests.
create or replace function hq_supply_apply(target_store uuid, actor uuid, operation text, payload jsonb)
returns uuid language plpgsql as $$
declare
  result_id uuid;
  target_id uuid;
  requested_qty integer;
  billing_period date;
  promise_date date;
  expected_lines integer;
  actual_lines integer;
  order_row hq_supply_orders%rowtype;
  delivery_row hq_supply_deliveries%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  perform 1 from stores where id = target_store and status = 'active' for share;
  if not found then return null; end if;

  case operation
    when 'catalog' then
      target_id := (payload->>'productId')::uuid;
      if not (payload->>'active')::boolean then
        update hq_supply_offers set active = false, updated_by = actor, updated_at = clock_timestamp()
          where store_id = target_store and product_id = target_id returning product_id into result_id;
        return result_id;
      end if;
      perform 1 from products where id = target_id for share;
      insert into hq_supply_offers(store_id, product_id, unit, unit_price, active, updated_by)
        select target_store, p.product_id, p.unit, (payload->>'unitPrice')::integer, true, actor
        from hq_supply_eligible_products(target_store) p where p.product_id = target_id
        on conflict (store_id, product_id) do update
          set unit = excluded.unit, unit_price = excluded.unit_price, active = true,
              updated_by = actor, updated_at = clock_timestamp()
        returning product_id into result_id;

    when 'order' then
      select * into order_row from hq_supply_orders
        where store_id = target_store and request_id = (payload->>'requestId')::uuid;
      if found then
        if order_row.requested_by = actor and order_row.request_items = payload->'items' then return order_row.id; end if;
        return null;
      end if;
      expected_lines := jsonb_array_length(payload->'items');
      perform 1 from products p where p.id in (
        select (entry->>'productId')::uuid from jsonb_array_elements(payload->'items') entry
      ) order by p.id for share;
      insert into hq_supply_orders(store_id, requested_by, request_id, request_items)
        values (target_store, actor, (payload->>'requestId')::uuid, payload->'items')
        returning id into result_id;
      insert into hq_supply_order_items(order_id, product_id, name, unit, unit_price, requested_quantity)
        select result_id, p.product_id, p.name, offer.unit, offer.unit_price, (entry->>'quantity')::integer
        from jsonb_array_elements(payload->'items') entry
        join hq_supply_offers offer on offer.store_id = target_store and offer.product_id = (entry->>'productId')::uuid
        join hq_supply_eligible_products(target_store) p on p.product_id = offer.product_id and p.unit = offer.unit
        where offer.active and offer.unit_price = (entry->>'unitPrice')::integer and offer.unit = entry->>'unit';
      get diagnostics actual_lines = row_count;
      if actual_lines <> expected_lines then
        raise exception 'hq_supply_catalog_changed' using errcode = 'P0001';
      end if;

    when 'accept' then
      target_id := (payload->>'orderId')::uuid;
      promise_date := (payload->>'expectedDate')::date;
      select * into order_row from hq_supply_orders where store_id = target_store and id = target_id;
      if not found then return null; end if;
      expected_lines := (select count(*) from hq_supply_order_items where order_id = target_id);
      if expected_lines <> jsonb_array_length(payload->'items') then return null; end if;
      select count(*) into actual_lines
      from jsonb_array_elements(payload->'items') entry
      join hq_supply_order_items i on i.id = (entry->>'itemId')::uuid and i.order_id = target_id
      where (entry->>'quantity')::integer between 0 and i.requested_quantity
        and (order_row.status = 'requested' or i.accepted_quantity = (entry->>'quantity')::integer);
      if actual_lines <> expected_lines then return null; end if;
      if order_row.status <> 'requested' then
        if order_row.expected_date is not distinct from promise_date then return target_id; end if;
        return null;
      end if;
      update hq_supply_order_items i set accepted_quantity = (entry->>'quantity')::integer
        from jsonb_array_elements(payload->'items') entry where i.order_id = target_id and i.id = (entry->>'itemId')::uuid;
      update hq_supply_orders
        set status = case when exists (select 1 from hq_supply_order_items where order_id = target_id and accepted_quantity > 0)
                          then 'accepted' else 'declined' end,
            expected_date = promise_date, confirmed_at = clock_timestamp(), confirmed_by = actor
        where id = target_id returning id into result_id;

    when 'ship' then
      target_id := (payload->>'itemId')::uuid;
      requested_qty := (payload->>'quantity')::integer;
      perform 1 from hq_supply_order_items i join hq_supply_orders o on o.id = i.order_id
        where i.id = target_id and o.store_id = target_store and o.status = 'accepted';
      if not found then return null; end if;
      select * into delivery_row from hq_supply_deliveries where request_id = (payload->>'requestId')::uuid;
      if found then
        if delivery_row.order_item_id = target_id and delivery_row.quantity = requested_qty and delivery_row.shipped_by = actor
          then return delivery_row.id; end if;
        return null;
      end if;
      insert into hq_supply_deliveries(order_item_id, request_id, quantity, shipped_by)
        select i.id, (payload->>'requestId')::uuid, requested_qty, actor
        from hq_supply_order_items i where i.id = target_id and requested_qty <= i.accepted_quantity - coalesce((
          select sum(coalesce(d.received_quantity, d.quantity)) from hq_supply_deliveries d where d.order_item_id = i.id
        ), 0) returning id into result_id;

    when 'receive' then
      target_id := (payload->>'deliveryId')::uuid;
      requested_qty := (payload->>'quantity')::integer;
      select d.* into delivery_row
      from hq_supply_deliveries d join hq_supply_order_items i on i.id = d.order_item_id
      join hq_supply_orders o on o.id = i.order_id where o.store_id = target_store and d.id = target_id;
      if not found or requested_qty > delivery_row.quantity then return null; end if;
      if delivery_row.received_at is not null then
        if delivery_row.received_quantity = requested_qty then return delivery_row.id; end if;
        return null;
      end if;
      update hq_supply_deliveries set received_quantity = requested_qty, received_by = actor, received_at = clock_timestamp()
        where id = target_id returning id into result_id;

    when 'invoice' then
      billing_period := (payload->>'month' || '-01')::date;
      if billing_period >= date_trunc('month', clock_timestamp() at time zone 'Asia/Tokyo')::date then return null; end if;
      select id into result_id from hq_supply_invoices where store_id = target_store and billing_month = billing_period;
      if found then return result_id; end if;
      if exists (select 1 from hq_supply_invoices where store_id = target_store and billing_month > billing_period)
        then return null; end if;
      insert into hq_supply_invoices(store_id, billing_month, issued_by)
        select target_store, billing_period, actor where exists (
          select 1 from hq_supply_billable_deliveries(target_store)
          where received_at < ((billing_period + interval '1 month') at time zone 'Asia/Tokyo')
        ) returning id into result_id;
      if result_id is not null then
        insert into hq_supply_invoice_deliveries(invoice_id, delivery_id)
          select result_id, delivery_id from hq_supply_billable_deliveries(target_store)
          where received_at < ((billing_period + interval '1 month') at time zone 'Asia/Tokyo');
      end if;

    when 'paid' then
      update hq_supply_invoices
        set paid_by = case when paid_at is null then actor else paid_by end,
            paid_at = coalesce(paid_at, clock_timestamp())
        where store_id = target_store and id = (payload->>'invoiceId')::uuid returning id into result_id;

    else return null;
  end case;
  return result_id;
end
$$;

commit;

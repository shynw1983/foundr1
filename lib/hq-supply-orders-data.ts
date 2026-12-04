import { sql } from "./db";

// Keep catalog images on the existing authenticated product-photo route.
function supplyPhotoUrl(value: string | null): string | null {
  if (!value) return null;
  const origin = "https://foundr1.invalid";
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin || url.pathname !== "/api/products/photo/view") return null;
    const path = url.searchParams.get("pathname");
    if (!path?.startsWith("products/") || path.split("/").some(part => !part || part === "." || part === "..")) return null;
    const version = url.searchParams.get("v");
    const search = new URLSearchParams({ pathname: path });
    if (version && /^\d+$/.test(version)) search.set("v", version);
    return `/api/products/photo/view?${search}`;
  } catch {
    return null;
  }
}

function normalizeCatalogPhotos<T extends { photoUrl: string | null }>(items: T[]) {
  return items.map(item => ({ ...item, photoUrl: supplyPhotoUrl(item.photoUrl) }));
}

export async function listHqSupplyStores(scope: { allStores: boolean; storeIds: string[] }) {
  const rows = await sql`
    select id::text, name from stores
    where status = 'active' and (${scope.allStores} or id = any(${scope.storeIds}::uuid[]))
    order by name, id
  `;
  return rows as Array<{ id: string; name: string }>;
}

export async function readHqSupplyOrders(storeId: string, headquarters: boolean, dailyStoreIds: string[] = []) {
  const [row] = await sql`
    with eligible as (
      select e.*, p.photo_url
      from hq_supply_eligible_products(${storeId}::uuid) e
      join products p on p.id = e.product_id
    ), priced as (
      select offer.product_id as "productId", p.name, offer.unit, offer.unit_price as "unitPrice", e.photo_url as "photoUrl",
        (offer.active and e.product_id is not null and e.unit = offer.unit) as active
      from hq_supply_offers offer
      join products p on p.id = offer.product_id
      left join eligible e on e.product_id = offer.product_id
      where offer.store_id = ${storeId}::uuid
    ), fulfillment_orders as (
      select * from hq_supply_orders
      where store_id = ${storeId}::uuid or (${headquarters} and store_id = any(${dailyStoreIds}::uuid[]))
    ), active_store_orders as (
      select * from fulfillment_orders where store_id = ${storeId}::uuid
    ), delivery_counts as (
      select d.order_item_id, sum(coalesce(d.received_quantity, d.quantity))::int as accounted
      from hq_supply_deliveries d
      join hq_supply_order_items i on i.id = d.order_item_id
      join fulfillment_orders o on o.id = i.order_id
      group by d.order_item_id
    ), item_totals as (
      select i.*, coalesce(d.accounted, 0) as accounted,
        case
          when o.close_reason is not null then coalesce(d.accounted, 0)
          when o.status = 'declined' then 0
          else coalesce(i.effective_quantity, i.accepted_quantity, i.requested_quantity)
        end as effective_total
      from hq_supply_order_items i
      join fulfillment_orders o on o.id = i.order_id
      left join delivery_counts d on d.order_item_id = i.id
    ), item_plans as (
      select p.order_item_id, sum(p.quantity)::int as planned,
        jsonb_agg(jsonb_build_object('id', p.id, 'quantity', p.quantity,
          'scheduledAt', to_char(p.scheduled_at, 'YYYY-MM-DD"T"HH24:MI')) order by p.scheduled_at nulls last, p.id) as batches
      from hq_supply_delivery_plans p join item_totals i on i.id = p.order_item_id
      group by p.order_item_id
    ), billed as (
      select b.*, sum(d.received_quantity::bigint * i.unit_price) as total
      from hq_supply_invoices b
      join hq_supply_invoice_deliveries l on l.invoice_id = b.id
      join hq_supply_deliveries d on d.id = l.delivery_id
      join hq_supply_order_items i on i.id = d.order_item_id
      where b.store_id = ${storeId}::uuid
      group by b.id
    )
    select
      coalesce((select jsonb_agg(to_jsonb(p) order by p.name, p."productId") from priced p
        where ${headquarters} or p.active), '[]') as catalog,
      case when ${headquarters} then coalesce((
        select jsonb_agg(jsonb_build_object('productId', e.product_id, 'name', e.name, 'unit', e.unit, 'photoUrl', e.photo_url)
          order by e.name, e.product_id) from eligible e
      ), '[]') else '[]'::jsonb end as products,
      coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', o.id, 'createdAt', o.created_at, 'status', o.status, 'expectedDate', o.expected_date,
          'source', case when o.manual_request ? 'manualHandover' then 'headquarters_handover' else o.source end,
          'enteredAt', case when ${headquarters} then o.entered_at end,
          'enteredByName', case when ${headquarters} then submitter.name end,
          'manualReason', case when ${headquarters} then o.manual_reason end,
          'fulfillmentMethod', o.fulfillment_method,
          'preferredAt', to_char(o.preferred_at, 'YYYY-MM-DD"T"HH24:MI'),
          'scheduledAt', to_char(o.scheduled_at, 'YYYY-MM-DD"T"HH24:MI'),
          'revision', o.revision, 'closeReason', o.close_reason, 'replacesOrderId', o.replaces_order_id,
          'replacedByOrderId', (select next_order.id from active_store_orders next_order where next_order.replaces_order_id = o.id),
          'changes', coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', c.id, 'mode', c.kind, 'source', c.source, 'status', c.status, 'reason', c.reason,
              'requestedAt', c.requested_at, 'resolvedAt', c.resolved_at, 'items', c.lines,
              'replacementOrderId', c.replacement_order_id, 'expectedRevision', c.expected_revision,
              'requesterName', requester.name, 'reviewerName', reviewer.name, 'resolutionReason', c.resolution_reason
            ) order by c.requested_at desc, c.id)
            from hq_supply_order_changes c
            left join employees requester on requester.id = c.requested_by
            left join employees reviewer on reviewer.id = c.resolved_by
            where c.order_id = o.id
          ), '[]'),
          'items', coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', i.id, 'productId', i.product_id, 'name', i.name, 'unit', i.unit,
              'unitPrice', i.unit_price, 'requestedQuantity', i.requested_quantity, 'acceptedQuantity', i.accepted_quantity,
              'effectiveQuantity', i.effective_total, 'planBatches', coalesce(p.batches, '[]'),
              'deliveries', coalesce((
                select jsonb_agg(jsonb_build_object(
                  'id', d.id, 'quantity', d.quantity, 'shippedAt', d.shipped_at,
                  'receivedQuantity', d.received_quantity, 'receivedAt', d.received_at
                ) order by d.shipped_at, d.id) from hq_supply_deliveries d where d.order_item_id = i.id
              ), '[]')
            ) order by i.name, i.id) from item_totals i left join item_plans p on p.order_item_id = i.id where i.order_id = o.id
          ), '[]')
        ) order by o.created_at desc, o.id) from active_store_orders o
        left join employees submitter on ${headquarters} and submitter.id = o.entered_by
      ), '[]') as orders,
      coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', b.id, 'month', to_char(b.billing_month, 'YYYY-MM'), 'issuedAt', b.issued_at, 'paidAt', b.paid_at,
          'total', b.total, 'lines', details.lines
        ) order by b.billing_month desc)
        from billed b cross join lateral (
          select coalesce(jsonb_agg(jsonb_build_object(
              'orderId', i.order_id, 'name', i.name, 'unit', i.unit,
              'quantity', d.received_quantity, 'unitPrice', i.unit_price, 'receivedAt', d.received_at,
              'amount', d.received_quantity::bigint * i.unit_price
            ) order by d.received_at, d.id), '[]') as lines
          from hq_supply_invoice_deliveries link
          join hq_supply_deliveries d on d.id = link.delivery_id
          join hq_supply_order_items i on i.id = d.order_item_id
          where link.invoice_id = b.id
        ) details where b.store_id = ${storeId}::uuid
      ), '[]') as invoices,
      case when ${headquarters} then coalesce((
        select jsonb_agg(to_jsonb(t) order by t.month)
        from (
          select to_char(received_at at time zone 'Asia/Tokyo', 'YYYY-MM') as month,
            sum(amount) as amount, sum(quantity) as quantity
          from hq_supply_billable_deliveries(${storeId}::uuid) group by 1
        ) t
      ), '[]') else '[]'::jsonb end as unbilled,
      case when ${headquarters} then coalesce((
        with product_events as (
          select to_char(o.created_at at time zone 'Asia/Tokyo', 'YYYY-MM') as month,
            i.product_id, i.name, i.unit, i.requested_quantity as requested, i.effective_total as effective, 0 as received, o.created_at as event_at
          from active_store_orders o join item_totals i on i.order_id = o.id
          union all
          select to_char(d.received_at at time zone 'Asia/Tokyo', 'YYYY-MM'),
            i.product_id, i.name, i.unit, 0, 0, d.received_quantity, d.received_at
          from active_store_orders o join hq_supply_order_items i on i.order_id = o.id
          join hq_supply_deliveries d on d.order_item_id = i.id where d.received_quantity > 0
        ), quantities as (
          select month, product_id as "productId", (array_agg(name order by event_at desc, name))[1] as name, unit,
            sum(requested) as "requestedQuantity", sum(effective) as "effectiveQuantity", sum(received) as "receivedQuantity"
          from product_events group by month, product_id, unit
        ), product_months as (
          select month, jsonb_agg(to_jsonb(q) - 'month' order by q.name, q.unit, q."productId") as products
          from quantities q group by month
        )
        select jsonb_agg(jsonb_build_object(
          'month', coalesce(p.month, to_char(b.billing_month, 'YYYY-MM')),
          'products', coalesce(p.products, '[]'),
          'billedAmount', coalesce(b.total, 0),
          'paidAmount', case when b.paid_at is not null then b.total else 0 end
        ) order by coalesce(p.month, to_char(b.billing_month, 'YYYY-MM')) desc)
        from product_months p full join billed b on p.month = to_char(b.billing_month, 'YYYY-MM')
      ), '[]') else '[]'::jsonb end as "monthlyStats",
      case when ${headquarters} then coalesce((
        with daily as (
          select p.scheduled_at::date as day, i.product_id, i.name, i.unit,
            p.quantity as pending, 0 as handed_over, 0 as received
          from hq_supply_delivery_plans p join item_totals i on i.id = p.order_item_id
          join fulfillment_orders o on o.id = i.order_id and o.status = 'accepted' and o.close_reason is null
          union all
          select case when o.revision = 0 and o.replaces_order_id is null then o.scheduled_at::date end,
            i.product_id, i.name, i.unit, i.effective_total - i.accounted - coalesce(p.planned, 0), 0, 0
          from item_totals i join fulfillment_orders o on o.id = i.order_id
          left join item_plans p on p.order_item_id = i.id
          where o.status = 'accepted' and o.close_reason is null and i.effective_total - i.accounted > coalesce(p.planned, 0)
          union all
          select (d.shipped_at at time zone 'Asia/Tokyo')::date, i.product_id, i.name, i.unit, 0, d.quantity, 0
          from hq_supply_deliveries d join item_totals i on i.id = d.order_item_id
          union all
          select (d.received_at at time zone 'Asia/Tokyo')::date, i.product_id, i.name, i.unit, 0, 0, d.received_quantity
          from hq_supply_deliveries d join item_totals i on i.id = d.order_item_id where d.received_quantity > 0
        ), totals as (
          select day as date, product_id as "productId", max(name) as name, unit, sum(pending) as "pendingQuantity",
            sum(handed_over) as "handedOverQuantity", sum(received) as "receivedQuantity"
          from daily group by day, product_id, unit
        )
        select jsonb_agg(to_jsonb(t) order by date desc nulls last, name, "productId", unit) from totals t
      ), '[]') else '[]'::jsonb end as "dailyFulfillment"
  `;
  return {
    ...row,
    catalog: normalizeCatalogPhotos(row.catalog),
    products: normalizeCatalogPhotos(row.products),
  };
}

export async function applyHqSupplyAction(storeId: string, employeeId: string, action: string, payload: Record<string, unknown>, enqueuePush = false) {
  const serialized = JSON.stringify(payload);
  if (action === "manualDelivery") {
    const [row] = await sql`select hq_supply_manual_handover(${storeId}::uuid, ${employeeId}::uuid, ${serialized}::jsonb)::text as id`;
    return typeof row?.id === "string" ? row.id : null;
  }
  if (action === "manualOrder") {
    const [row] = await sql`select hq_supply_manual_order(${storeId}::uuid, ${employeeId}::uuid, ${serialized}::jsonb)::text as id`;
    return typeof row?.id === "string" ? row.id : null;
  }
  if (action === "correctHandoverTime") {
    const [row] = await sql`select hq_supply_correct_handover_time(${storeId}::uuid, ${employeeId}::uuid, ${serialized}::jsonb)::text as id`;
    return typeof row?.id === "string" ? row.id : null;
  }
  if (action === "confirmReceipt") {
    // Read the delivery only after acquiring the same store lock used for handover corrections.
    // A separate statement gets a fresh snapshot after waiting for that lock.
    const [, receipts] = await sql.transaction([
      sql`select pg_advisory_xact_lock(hashtextextended('hq-supply:' || ${storeId}::text, 0))`,
      sql`select (case
          when d.received_quantity = d.quantity then d.id
          when d.received_at is null then hq_supply_record_delivery(${storeId}::uuid, ${employeeId}::uuid, 'receive',
            jsonb_build_object('deliveryId', d.id, 'quantity', d.quantity,
              'receivedAt', to_char(d.shipped_at at time zone 'Asia/Tokyo', 'YYYY-MM-DD"T"HH24:MI')))
        end)::text as id
        from hq_supply_deliveries d
        join hq_supply_order_items i on i.id = d.order_item_id
        join hq_supply_orders o on o.id = i.order_id
        join stores s on s.id = o.store_id and s.status = 'active'
        where o.store_id = ${storeId}::uuid and d.id = ${payload.deliveryId}::uuid`
    ]);
    return typeof receipts[0]?.id === "string" ? receipts[0].id : null;
  }
  if ((action === "ship" && payload.shippedAt != null) || (action === "receive" && payload.receivedAt != null)) {
    const [row] = await sql`select hq_supply_record_delivery(${storeId}::uuid, ${employeeId}::uuid, ${action}, ${serialized}::jsonb)::text as id`;
    return typeof row?.id === "string" ? row.id : null;
  }
  if (["ship", "requestChange", "applyChange", "resolveChange"].includes(action)) {
    const [row] = enqueuePush
      ? await sql`select hq_supply_change_with_push(${storeId}::uuid, ${employeeId}::uuid, ${action}, ${serialized}::jsonb)::text as id`
      : await sql`select hq_supply_change_action(${storeId}::uuid, ${employeeId}::uuid, ${action}, ${serialized}::jsonb)::text as id`;
    return typeof row?.id === "string" ? row.id : null;
  }
  const [row] = action === "order" && enqueuePush
    ? await sql`select hq_supply_order_with_push(${storeId}::uuid, ${employeeId}::uuid, ${serialized}::jsonb)::text as id`
    : await sql`select hq_supply_apply_with_schedule(${storeId}::uuid, ${employeeId}::uuid, ${action}, ${serialized}::jsonb)::text as id`;
  return typeof row?.id === "string" ? row.id : null;
}

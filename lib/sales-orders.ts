import { sql } from "./db";
import { safeSyncInventoryOrderUsage } from "./inventory-order-usage";

export async function syncWebReservationToSalesOrder(orderId: string) {
  // Inventory reads complete original rows, independently of this rebuildable
  // sales projection. It is idempotent and cannot fail the core order sync.
  await safeSyncInventoryOrderUsage(orderId);
  const orderRows = await sql`
    select
      id,
      brand_id,
      store_id,
      order_source,
      source_external_id,
      pickup_code,
      status,
      payment_status,
      payment_provider,
      payment_account_id,
      payment_session_id,
      payment_id,
      payment_receipt_url,
      square_order_id,
      square_payment_id,
      square_receipt_url,
      pickup_date,
      pickup_time,
      amount,
      currency,
      customer_summary,
      paid_at,
      preparing_at,
      ready_at,
      completed_at,
      cancelled_at,
      created_at,
      updated_at
    from store_customer_orders
    where id = ${orderId}
    limit 1
  `;
  const order = orderRows[0] as any;
  if (!order) return null;

  const web = order.order_source === "maamaa_web" && order.customer_summary?.webPricing;
  const discount = web ? Number(order.customer_summary.webDiscountAmount || order.customer_summary.couponDiscountAmount || 0) : 0;
  const orderedAt = order.created_at ?? new Date();
  const isPosOrder = order.order_source === "store_pos";
  const isDeliveryOrder = ["uber_eats", "rocket_now", "demae_can", "wolt"].includes(order.order_source);
  const salesOrderRows = await sql`
    insert into sales_orders (
      source_order_id,
      source_external_id,
      brand_id,
      store_id,
      channel,
      source_platform,
      order_no,
      pickup_code,
      status,
      payment_status,
      ordered_at,
      paid_at,
      preparing_at,
      ready_at,
      completed_at,
      cancelled_at,
      subtotal,
      discount,
      total,
      currency,
      payment_provider,
      payment_reference,
      receipt_url,
      metadata,
      updated_at
    )
    values (
      ${order.id},
      ${order.source_external_id || null},
      ${order.brand_id},
      ${order.store_id},
      ${isPosOrder ? "in_store" : isDeliveryOrder ? "delivery" : "web_reservation"},
      ${isPosOrder ? "pos" : order.order_source || "nanacha_web"},
      ${order.pickup_code},
      ${order.pickup_code},
      ${order.status},
      ${order.payment_status},
      ${orderedAt},
      ${order.paid_at},
      ${order.preparing_at},
      ${order.ready_at},
      ${order.completed_at},
      ${order.cancelled_at},
      ${web ? order.customer_summary.subtotalAmount : order.amount},
      ${discount},
      ${web && order.payment_status === "refunded" ? 0 : order.amount},
      ${order.currency || "JPY"},
      ${order.payment_provider || "square"},
      ${order.payment_id || order.payment_session_id || order.square_payment_id || order.square_order_id || null},
      ${order.payment_receipt_url || order.square_receipt_url || null},
      ${JSON.stringify({
        pickupDate: order.pickup_date,
        pickupTime: order.pickup_time,
        paymentProvider: order.payment_provider,
        paymentAccountId: order.payment_account_id,
        paymentSessionId: order.payment_session_id,
        paymentId: order.payment_id,
        squareOrderId: order.square_order_id,
        squarePaymentId: order.square_payment_id,
        customerSummary: order.customer_summary ?? {}
      })},
      now()
    )
    on conflict (source_order_id)
    do update set
      brand_id = excluded.brand_id,
      store_id = excluded.store_id,
      source_external_id = excluded.source_external_id,
      channel = excluded.channel,
      source_platform = excluded.source_platform,
      order_no = excluded.order_no,
      pickup_code = excluded.pickup_code,
      status = excluded.status,
      payment_status = excluded.payment_status,
      paid_at = excluded.paid_at,
      preparing_at = excluded.preparing_at,
      ready_at = excluded.ready_at,
      completed_at = excluded.completed_at,
      cancelled_at = excluded.cancelled_at,
      subtotal = excluded.subtotal,
      discount = case when ${Boolean(web)} then excluded.discount else sales_orders.discount end,
      total = excluded.total,
      currency = excluded.currency,
      payment_reference = excluded.payment_reference,
      receipt_url = excluded.receipt_url,
      metadata = excluded.metadata,
      updated_at = now()
    returning id::text
  `;
  const salesOrderId = salesOrderRows[0]?.id as string | undefined;
  if (!salesOrderId) return null;

  const itemRows = await sql`
    select
      store_customer_order_items.id,
      store_customer_order_items.menu_catalog_item_id,
      store_customer_order_items.item_name,
      coalesce(menu_catalog_items.category, '') as category,
      store_customer_order_items.size_key,
      store_customer_order_items.size_label,
      store_customer_order_items.temperature,
      store_customer_order_items.sweetness,
      store_customer_order_items.ice,
      store_customer_order_items.option_key,
      store_customer_order_items.option_label,
      store_customer_order_items.topping_keys,
      store_customer_order_items.topping_labels,
      coalesce(store_customer_order_items.customizations, '[]'::jsonb) as customizations,
      coalesce(store_customer_order_items.quantity, 1) as quantity,
      store_customer_order_items.measured_quantity::float as measured_quantity,
      coalesce(store_customer_order_items.measured_unit, '') as measured_unit,
      store_customer_order_items.measured_unit_price::float as measured_unit_price,
      case when ${Boolean(web)} then greatest(0,store_customer_order_items.paid_amount-store_customer_order_items.refunded_amount)
        when store_customer_order_items.refund_snapshot is not null
        then greatest(0,(store_customer_order_items.refund_snapshot->>'paidAmount')::int-store_customer_order_items.refunded_amount)
        else store_customer_order_items.amount end as amount,
      store_customer_order_items.refunded_amount,
      store_customer_order_items.sort_order
    from store_customer_order_items
    left join menu_catalog_items on menu_catalog_items.id = store_customer_order_items.menu_catalog_item_id
    where store_customer_order_items.order_id = ${orderId}
      and coalesce(store_customer_order_items.refund_status, '') <> 'refunded'
    order by store_customer_order_items.sort_order
  `;

  await sql`delete from sales_order_items where sales_order_id = ${salesOrderId}`;

  for (const item of itemRows as any[]) {
    await sql`
      insert into sales_order_items (
        sales_order_id,
        source_item_id,
        menu_catalog_item_id,
        product_name_snapshot,
        category_snapshot,
        quantity,
        unit_price,
        option_total,
        line_total,
        modifiers_json,
        sort_order
      )
      values (
        ${salesOrderId},
        ${item.id},
        ${item.menu_catalog_item_id},
        ${item.item_name},
        ${item.category || null},
        ${item.measured_quantity ?? item.quantity ?? 1},
        ${item.measured_unit_price ? Math.round(Number(item.measured_unit_price)) : Math.round(Number(item.amount ?? 0) / Math.max(1, Number(item.quantity ?? 1)))},
        0,
        ${item.amount},
        ${JSON.stringify({
          measured: {
            quantity: item.measured_quantity ?? null,
            unit: item.measured_unit || "",
            unitPrice: item.measured_unit_price ?? null
          },
          size: { key: item.size_key, label: item.size_label },
          temperature: item.temperature,
          sweetness: item.sweetness,
          ice: item.ice,
          option: { key: item.option_key, label: item.option_label },
          toppings: { keys: item.topping_keys ?? [], labels: item.topping_labels ?? [] },
          customizations: item.customizations ?? [],
          refundedAmount: item.refunded_amount ?? 0
        })},
        ${item.sort_order ?? 0}
      )
      on conflict (source_item_id)
      do update set
        sales_order_id = excluded.sales_order_id,
        menu_catalog_item_id = excluded.menu_catalog_item_id,
        product_name_snapshot = excluded.product_name_snapshot,
        category_snapshot = excluded.category_snapshot,
        quantity = excluded.quantity,
        unit_price = excluded.unit_price,
        line_total = excluded.line_total,
        modifiers_json = excluded.modifiers_json,
        sort_order = excluded.sort_order
    `;
  }

  return salesOrderId;
}

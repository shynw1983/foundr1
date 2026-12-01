import { sql } from "./db";
import { getNetPosOrderItems, getPosSummaryItemKey, type PosDailyItem } from "./pos-daily-summary";
import { getStoreCashBusinessDayState } from "./store-business-hours";

const daysMs = 24 * 60 * 60 * 1000;
const japanOffsetMs = 9 * 60 * 60 * 1000;
const deliveryFeeRate = 0.385; // Existing 経営分析 deposit estimate; never treat it as settlement.
const deliveryPlatforms = ["uber_eats", "rocket_now", "demae_can", "wolt"];
const soupGroupKeys = new Set(["soup-selection", "soup", "soup_base", "broth"]);
const detailLimit = 10;
export type StoreOverviewChannel = "all" | "pos" | "web" | "delivery" | "manual";
type Channel = Exclude<StoreOverviewChannel, "all">;
type Metrics = { total: number; orderCount: number; bowls: number; average: number };
type OrderItem = PosDailyItem & { customizations: unknown; pickupCode: string };
type OrderSnapshot = {
  id: string;
  occurredAt: string;
  businessDate: string | null;
  pickupCode: string;
  orderNo: string;
  source: string;
  platform: string;
  amount: number;
  items: OrderItem[] | null;
};
type RankDetail = {
  businessDate: string;
  orderedAt: string;
  orderNo: string;
  pickupCode: string;
  quantity: number;
  amount: number | null;
};
type Ranking = {
  key: string;
  name: string;
  groupName?: string;
  isBowl: boolean;
  quantity: number;
  total: number | null;
  average: number | null;
  orderCount: number;
  details: RankDetail[];
};
type RankIdentity = Pick<Ranking, "key" | "name" | "groupName" | "isBowl">;
type RankChange = { identity: RankIdentity; quantity: number; amount: number | null; pickupCodes: Set<string> };
type OverviewInput = { storeId: string; businessHours: unknown; startDate: string; endDate: string; asOf: Date; channel: StoreOverviewChannel };

function shiftDay(date: string, days: number) {
  return new Date(new Date(`${date}T00:00:00Z`).getTime() + days * daysMs).toISOString().slice(0, 10);
}
function jstMidnight(date: string) {
  return new Date(`${date}T00:00:00+09:00`);
}
function jstParts(timestamp: number) {
  return new Date(timestamp + japanOffsetMs).toISOString();
}
function metrics(): Metrics {
  return { total: 0, orderCount: 0, bowls: 0, average: 0 };
}
function addMetrics(to: Metrics, amount: number, bowls: number) {
  to.total += amount;
  to.orderCount++;
  to.bowls += bowls;
  to.average = Math.round(to.total / to.orderCount);
}
function channelFor(o: OrderSnapshot): Channel {
  if (o.items !== null) return "pos";
  if (o.source === "delivery" || deliveryPlatforms.includes(o.platform)) return "delivery";
  return o.source === "web_reservation" ? "web" : "manual";
}
function object(value: unknown) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function string(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}
function selections(rawGroups: unknown) {
  const options = [];
  for (const rawGroup of array(rawGroups)) {
    const g = object(rawGroup);
    const groupName = string(g.groupName);
    const groupKey = string(g.groupKey);
    const prefix = string(g.storeMenuGroupId) || string(g.groupId) || groupKey || groupName;
    if (!prefix) continue;
    const localIds = array(g.storeMenuOptionIds);
    const optionIds = array(g.optionIds);
    const optionKeys = array(g.optionKeys);
    for (const [i, label] of array(g.optionLabels).entries()) {
      const name = string(label);
      if (!name) continue;
      const localId = string(localIds[i]);
      const optionId = string(optionIds[i]);
      const optionKey = string(optionKeys[i]);
      const key = JSON.stringify([prefix, localId || optionId || optionKey || name]);
      // Multi-portion selections are stored as repeated selections, not as the
      // grams or inventory quantity in linkedItems/localOptions.
      options.push({ key, name, groupName, soup: soupGroupKeys.has(groupKey) });
    }
  }
  return options;
}
function addRankingChange(to: Map<string, RankChange>, identity: RankIdentity, quantity: number, amount: number | null, pickupCode: string) {
  const existing = to.get(identity.key);
  if (existing) {
    existing.quantity += quantity;
    if (existing.amount !== null && amount !== null) existing.amount += amount;
    if (pickupCode) existing.pickupCodes.add(pickupCode);
  } else {
    to.set(identity.key, { identity, quantity, amount, pickupCodes: new Set(pickupCode ? [pickupCode] : []) });
  }
}
function applyRankingChanges(to: Map<string, Ranking>, changes: Map<string, RankChange>, ref: Omit<RankDetail, "quantity" | "amount">) {
  for (const { identity, quantity, amount, pickupCodes } of changes.values()) {
    const previous = to.get(identity.key);
    const row = previous ?? { ...identity, quantity: 0, total: amount === null ? null : 0, average: null, orderCount: 0, details: [] };
    row.quantity += quantity;
    row.orderCount++;
    if (row.total !== null && amount !== null) {
      row.total += amount;
      row.average = Math.round(row.total / row.quantity);
    }
    if (row.details.length < detailLimit) {
      row.details.push({ ...ref, pickupCode: [...pickupCodes].sort().join("、") || ref.pickupCode, quantity, amount });
    }
    if (!previous) to.set(row.key, row);
  }
}
function sortedRanking(rows: Map<string, Ranking>) {
  return [...rows.values()].sort((a, b) => b.quantity - a.quantity || (b.total ?? 0) - (a.total ?? 0) || a.name.localeCompare(b.name, "ja") || a.key.localeCompare(b.key));
}

function getPeriod(input: OverviewInput) {
  const { startDate, endDate, asOf, businessHours } = input;
  const todayDate = getStoreCashBusinessDayState(businessHours, asOf).businessDate;
  const comparisonDate = shiftDay(todayDate, -7);
  const comparisonAsOf = new Date(asOf.getTime() - 7 * daysMs);
  return { startDate, endDate, asOf, todayDate, comparisonDate, comparisonAsOf };
}

export function summarizeStoreOverviewSales(input: OverviewInput, snapshots: OrderSnapshot[], imports: Record<string, string>) {
  const { startDate, endDate, asOf, todayDate, comparisonDate, comparisonAsOf } = getPeriod(input);
  const today = { ...metrics(), businessDate: todayDate, asOf: asOf.toISOString() };
  const comparison = { ...metrics(), businessDate: comparisonDate, asOf: comparisonAsOf.toISOString() };
  const days = new Map<string, Metrics>();
  for (let date = startDate; date <= endDate; date = shiftDay(date, 1)) days.set(date, metrics());
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, ...metrics() }));
  const channels = new Map<string, { key: Channel; platform: string; estimatedDeposit: number | null; latestImportedAt: string | null } & Metrics>();
  const products = new Map<string, Ranking>();
  const soups = new Map<string, Ranking>();
  const options = new Map<string, Ranking>();
  const totals = metrics();
  const review = { ordersWithoutItems: 0, bowlsWithoutSoup: 0 };
  const dayCutoffs = new Map<string, { date: string; close: string }>();
  const asOfMs = asOf.getTime();
  const previousAsOfMs = comparisonAsOf.getTime();
  const timeline = snapshots.map(row => ({ row, at: new Date(row.occurredAt).getTime() }))
    .filter(({ at }) => Number.isFinite(at) && at <= asOfMs)
    .sort((a, b) => b.at - a.at || a.row.id.localeCompare(b.row.id));
  for (const { row, at } of timeline) {
    const channel = channelFor(row);
    if (input.channel !== "all" && input.channel !== channel) continue;
    const clock = jstParts(at);
    const calendarDate = clock.slice(0, 10);
    if (!dayCutoffs.has(calendarDate)) {
      const midnight = getStoreCashBusinessDayState(input.businessHours, jstMidnight(calendarDate));
      dayCutoffs.set(calendarDate, { date: midnight.businessDate, close: midnight.closeAt.slice(11, 16) });
    }
    const cutoff = dayCutoffs.get(calendarDate)!;
    const time = clock.slice(11, 16);
    const businessDate = row.businessDate || (cutoff.date !== calendarDate && time <= cutoff.close ? cutoff.date : calendarDate);
    const day = days.get(businessDate);
    if (!day && businessDate !== todayDate && businessDate !== comparisonDate) continue;
    const items = row.items ? getNetPosOrderItems({ amount: row.amount, items: row.items }) : [];
    const bowls = items.reduce((sum, { item, quantity }) => sum + (item.isBowl ? quantity : 0), 0);
    if (businessDate === todayDate) addMetrics(today, row.amount, bowls);
    if (businessDate === comparisonDate && at <= previousAsOfMs) addMetrics(comparison, row.amount, bowls);
    if (!day) continue;
    addMetrics(day, row.amount, bowls);
    addMetrics(hours[Number(clock.slice(11, 13))], row.amount, bowls);
    addMetrics(totals, row.amount, bowls);
    const channelKey = `${channel}:${row.platform}`;
    let channelRow = channels.get(channelKey);
    if (!channelRow) {
      channelRow = { ...metrics(), key: channel, platform: row.platform, estimatedDeposit: null, latestImportedAt: channel === "delivery" ? imports[row.platform] || null : null };
      channels.set(channelKey, channelRow);
    }
    addMetrics(channelRow, row.amount, bowls);
    if (channel === "delivery") channelRow.estimatedDeposit = channelRow.total - Math.round(channelRow.total * deliveryFeeRate);
    if (row.items && !row.items.length) review.ordersWithoutItems++;
    const ref = { businessDate, orderedAt: new Date(at).toISOString(), orderNo: row.orderNo, pickupCode: row.pickupCode };
    const productChanges = new Map<string, RankChange>();
    const soupChanges = new Map<string, RankChange>();
    const optionChanges = new Map<string, RankChange>();
    for (const { item, quantity, amount } of items) {
      addRankingChange(productChanges, { key: getPosSummaryItemKey(item), name: item.name, isBowl: item.isBowl }, quantity, amount, item.pickupCode);
      const chosen = selections(item.customizations);
      for (const { key, name, groupName } of chosen) {
        addRankingChange(optionChanges, { key, name, groupName, isBowl: false }, quantity, null, item.pickupCode);
      }
      if (item.isBowl) {
        const selectedSoup = new Map(chosen.filter(option => option.soup).map(option => [option.key, option]));
        if (selectedSoup.size === 1) {
          const { key, name, groupName } = selectedSoup.values().next().value!;
          addRankingChange(soupChanges, { key, name, groupName, isBowl: true }, quantity, amount, item.pickupCode);
        } else {
          review.bowlsWithoutSoup += quantity;
        }
      }
    }
    applyRankingChanges(products, productChanges, ref);
    applyRankingChanges(soups, soupChanges, ref);
    applyRankingChanges(options, optionChanges, ref);
  }
  return {
    today,
    comparison,
    period: {
      ...totals,
      asOf: asOf.toISOString(),
      daily: [...days].map(([date, values]) => ({ date, ...values })),
      hourly: hours,
      channels: [...channels.values()].sort((a, b) => b.total - a.total || a.platform.localeCompare(b.platform)),
      products: sortedRanking(products),
      soups: sortedRanking(soups),
      options: sortedRanking(options)
    },
    review,
    deliveryFeeRate
  };
}
export type StoreOverviewSales = ReturnType<typeof summarizeStoreOverviewSales>;

export async function readStoreOverviewSales(input: OverviewInput): Promise<StoreOverviewSales> {
  const { storeId, channel } = input;
  const { startDate, endDate, asOf, todayDate, comparisonDate, comparisonAsOf } = getPeriod(input);
  const dates = [{
    start: jstMidnight(startDate).toISOString(),
    end: new Date(Math.min(jstMidnight(shiftDay(endDate, 2)).getTime(), asOf.getTime() + 1)).toISOString()
  }, {
    start: jstMidnight(todayDate).toISOString(),
    end: new Date(asOf.getTime() + 1).toISOString()
  }, {
    start: jstMidnight(comparisonDate).toISOString(),
    end: new Date(comparisonAsOf.getTime() + 1).toISOString()
  }];
  // Calendar timestamp ranges bound the scan for records without session dates.
  // The linked session is authoritative even if a register closed late or was
  // opened manually; its store must match the scoped order.
  const [posRows, projectedRows, importRows] = await Promise.all([
    channel === "all" || channel === "pos" ? sql`
      with date_windows as (
        select w.start::timestamptz lo, w."end"::timestamptz hi
        from jsonb_to_recordset(${JSON.stringify(dates)}::jsonb) as w(start text, "end" text)
      ), pos_orders as (
        select o.id, o.amount, o.customer_summary, o.pickup_code, o.order_source,
          coalesce(o.offline_created_at, o.paid_at, o.created_at) occurred_at,
          c.business_date
        from store_customer_orders o
        left join pos_cash_sessions c on c.id = o.pos_cash_session_id and c.store_id = o.store_id
        where o.store_id = ${storeId}::uuid and o.order_source in ('store_pos', 'table_qr')
          and o.currency = 'JPY'
          and o.status not in ('cancelled', 'refund_pending')
          and o.payment_status in ('paid', 'partial_refunded')
          and (
            (c.business_date between ${startDate}::date and ${endDate}::date
              or c.business_date in (${todayDate}::date,${comparisonDate}::date))
            or (c.business_date is null and exists (
              select 1 from date_windows w where coalesce(o.offline_created_at, o.paid_at, o.created_at) >= w.lo
                and coalesce(o.offline_created_at, o.paid_at, o.created_at) < w.hi
            ))
          )
      )
      select o.id::text, o.amount::int, o.business_date::text as "businessDate", o.occurred_at as "occurredAt",
        coalesce(o.customer_summary->>'orderNo', o.pickup_code, '') as "orderNo",
        case when o.order_source = 'table_qr' then coalesce(o.pickup_code, '') else '' end as "pickupCode",
        'in_store' as source, case when o.order_source = 'table_qr' then 'table_qr' else 'pos' end as platform,
        coalesce(jsonb_agg(jsonb_build_object(
          'id', i.id::text, 'catalogId', coalesce(i.menu_catalog_item_id::text,
            o.customer_summary->'items'->i.sort_order->>'menuCatalogItemId', ''),
          'localId', coalesce(o.customer_summary->'items'->i.sort_order->>'storeMenuItemId', ''),
          'name', i.item_name, 'pickupCode', coalesce(i.pickup_code, ''),
          'isBowl', case when o.customer_summary->'items'->i.sort_order->>'productionType' in ('bowl','drink','item')
            then o.customer_summary->'items'->i.sort_order->>'productionType' = 'bowl'
            else coalesce(i.pickup_code, '') <> '' end,
          'quantity', i.quantity, 'refundedQuantity', i.refunded_quantity,
          'refundStatus', i.refund_status, 'refundedAmount', i.refunded_amount,
          'paidAmount', case when i.gross_amount > 0 or i.discount_amount > 0 or i.coupon_discount_amount > 0
            then i.paid_amount else i.amount end,
          'snapshotPaidAmount', i.refund_snapshot->'paidAmount',
          'customizations', (
            select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
              'groupKey', g->'groupKey', 'groupName', g->'groupName',
              'groupId', g->'groupId', 'storeMenuGroupId', g->'storeMenuGroupId',
              'storeMenuOptionIds', g->'storeMenuOptionIds', 'optionIds', g->'optionIds',
              'optionKeys', g->'optionKeys', 'optionLabels', g->'optionLabels'
            )))
            from jsonb_array_elements(case when jsonb_typeof(i.customizations) = 'array' then i.customizations else '[]'::jsonb end) as g
          )
        ) order by i.id) filter (where i.id is not null), '[]'::jsonb) as items
      from pos_orders o
      left join store_customer_order_items i on i.order_id = o.id
      where o.occurred_at <= ${asOf.toISOString()}::timestamptz
      group by o.id, o.amount, o.business_date, o.occurred_at, o.customer_summary, o.pickup_code, o.order_source
    ` : [],
    channel !== "pos" ? sql`
      with date_windows as (
        select w.start::timestamptz lo, w."end"::timestamptz hi
        from jsonb_to_recordset(${JSON.stringify(dates)}::jsonb) as w(start text, "end" text)
      )
      select s.id::text, s.total::int as amount, null::text as "businessDate",
        s.ordered_at as "occurredAt", s.order_no as "orderNo", coalesce(s.pickup_code, '') as "pickupCode",
        s.channel as source, s.source_platform as platform, null::jsonb as items
      from sales_orders s
      where s.store_id = ${storeId}::uuid and s.currency = 'JPY'
        and s.status not in ('cancelled', 'refund_pending')
        and s.payment_status in ('paid', 'partial_refunded')
        and s.source_platform not in ('pos','store_pos','table_qr')
        and not (s.source_order_id is not null and s.source_platform = any(${deliveryPlatforms}::text[]))
        and exists (select 1 from date_windows w where s.ordered_at >= w.lo and s.ordered_at < w.hi)
        and case ${channel}::text
          when 'delivery' then s.channel = 'delivery' or s.source_platform = any(${deliveryPlatforms}::text[])
          when 'web' then s.channel = 'web_reservation' and s.source_platform <> all(${deliveryPlatforms}::text[])
          when 'manual' then s.channel not in ('delivery', 'web_reservation') and s.source_platform <> all(${deliveryPlatforms}::text[])
          else true end
    ` : [],
    channel === "all" || channel === "delivery" ? sql`
      select source_platform as platform, max(created_at) as "importedAt"
      from sales_import_batches
      where store_id = ${storeId}::uuid and status = 'completed'
        and import_month between ${startDate.slice(0, 7)} and ${endDate.slice(0, 7)}
        and created_at <= ${asOf.toISOString()}::timestamptz
      group by source_platform
    ` : []
  ]);
  const imports = Object.fromEntries(importRows.map(row => [String(row.platform), new Date(row.importedAt).toISOString()]));
  return summarizeStoreOverviewSales(input, [...posRows, ...projectedRows] as OrderSnapshot[], imports);
}

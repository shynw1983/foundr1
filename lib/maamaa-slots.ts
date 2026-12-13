import { sql } from "./db";
import type { ReservationWindow } from "./store-reservation-windows";

export function capacity() {
  const n = Number(process.env.MAAMAA_BOWLS_PER_15_MINUTES);
  return Number.isInteger(n) && n > 0 && n <= 100 ? n : 3;
}

export const holdMinutes = 10;

function hhmm(minute: number) {
  return [Math.floor(minute / 60), minute % 60].map(v => String(v).padStart(2, "0")).join(":");
}

// Windows use inclusive minute boundaries. A closure excludes [start, end).
export async function availableMaamaaWindows(storeId: string, windows: ReservationWindow[]) {
  if (!windows.length) return [];
  const days = windows.map(w => w.date).sort();
  const [closures, loads] = await Promise.all([
    sql`select starts_at as start, ends_at as finish from store_temporary_closures
        where store_id=${storeId} and status='active' and ends_at>=now()
        and starts_at < ${days.at(-1) + "T00:00:00+09:00"}::timestamptz + interval '1 day'`,
    sql`select pickup_date::text as day, pickup_time as time,
          coalesce((customer_summary->>'bowlCount')::int,1) as bowls
        from store_customer_orders where order_source='maamaa_web' and store_id=${storeId}
        and pickup_date=any(${days}::date[]) and status not in ('cancelled','checkout_failed','payment_failed','refund_pending')
        and (payment_status in ('paid','partial_refunded') or
          (status='pending_payment' and created_at>now()-make_interval(mins=>${holdMinutes})))`
  ]);
  const full = new Map<string, number>();
  const bucket = (day: string, time: string) => day + time.slice(0, 2) + Math.floor(+time.slice(3,5)/15);
  for (const row of loads) {
    const key = bucket(row.day, row.time);
    full.set(key, (full.get(key) ?? 0) + Number(row.bowls));
  }
  const blocked = closures.map(c => [Date.parse(c.start), Date.parse(c.finish)]);
  const limit = capacity();
  type WindowWithRoom = ReservationWindow & {remainingBowls: number};
  const result: WindowWithRoom[] = [];
  for (const w of windows) {
    let segment: WindowWithRoom | undefined;
    const midnight = Date.parse(w.date + "T00:00:00+09:00");
    for (let n=0; n<1440; n++) {
      const time = hhmm(n);
      if (time < w.start || time > w.end) continue;
      const t = midnight + n * 60000;
      const remainingBowls = limit - (full.get(bucket(w.date, time)) ?? 0);
      if (remainingBowls <= 0 || blocked.some(([a,b]) => a<=t && t<b)) {
        segment = undefined;
      } else if (segment && segment.remainingBowls === remainingBowls) segment.end = time;
      else {
        segment = { date:w.date, start:time, end:time, remainingBowls };
        result.push(segment);
      }
    }
  }
  return result;
}

// Lock first, then read in a separate statement (READ COMMITTED snapshot).
// No connection or transaction is held while calling the payment provider.
export function checkoutGuards(input: {
  storeId: string; pickupDate: string; pickupTime: string; pickupCode: string;
  items: unknown[];
}) {
  const { storeId, pickupDate, pickupTime, pickupCode } = input;
  const bucket = Math.floor((Number(pickupTime.slice(0,2))*60 + Number(pickupTime.slice(3))) / 15);
  return [
    sql`select pg_advisory_xact_lock(hashtextextended(${"maamaa:"+storeId+":"+pickupDate},0))`,
    sql`select 1 / case when not exists (
        select 1 from store_operations op where op.store_id=${storeId}
          and coalesce(op.temporary_status_until,'infinity')>now()
          and (op.reservation_acceptance_mode='force_closed' or
            (op.reservation_acceptance_mode<>'force_open' and not op.reservations_enabled))
      ) and not exists (
        select 1 from store_temporary_closures c where c.store_id=${storeId} and c.status='active'
          and tstzrange(c.starts_at,c.ends_at,'[)') @> ${pickupDate + "T" + pickupTime + ":00+09:00"}::timestamptz
      ) then 1 else 0 end as accepting`,
    sql`select 1 / case when not exists (
        select 1 from store_customer_orders where store_id=${storeId}
        and pickup_date=${pickupDate} and pickup_code=${pickupCode}
      ) then 1 else 0 end as code_free`,
    sql`select 1 / case when coalesce(sum(coalesce((customer_summary->>'bowlCount')::int,1)),0)
          + ${input.items.length}::int <= ${capacity()}::int
        then 1 else 0 end as space_free
      from store_customer_orders where store_id=${storeId} and order_source='maamaa_web'
        and pickup_date=${pickupDate}
        and substring(pickup_time,1,2)::int*4 + substring(pickup_time,4,2)::int/15=${bucket}
        and status not in ('cancelled','checkout_failed','payment_failed','refund_pending')
        and (payment_status in ('paid','partial_refunded') or
          (status='pending_payment' and created_at>now()-make_interval(mins=>${holdMinutes})))`
  ];
}

export function reserveCoupon(orderId: string, memberId: string, couponId: string) {
  return sql`with held as (
    update member_coupons set status='reserved', used_order_id=${orderId}
    where id=${couponId} and member_id=${memberId} and status='available'
      and (expires_at is null or expires_at>now()) returning id
  ) select 1 / count(*)::int as coupon_reserved from held`;
}

export async function expireMaamaaHolds() {
  return sql`with expired as (
    update store_customer_orders set status='checkout_failed', payment_status='failed', updated_at=now()
    where order_source='maamaa_web' and status='pending_payment'
      and created_at<=now()-make_interval(mins=>${holdMinutes}) returning id
  )
  update member_coupons set status='available', used_order_id=null
  where status='reserved' and (used_order_id in (select id from expired) or exists (
    select 1 from store_customer_orders o where o.id=used_order_id
    and o.order_source='maamaa_web' and o.status in ('cancelled','checkout_failed','payment_failed','refund_pending')
  )) returning id`;
}

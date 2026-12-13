import { createHash } from "node:crypto";
import { sql } from "./db";

export type PriceRow = {
  key: string; name: string; category: string; shared: number | null;
  rocket: number | null; saved: number | null;
};

export async function readWebPrices(store: string, brand: string) {
  const [rows, settings, refs] = await Promise.all([
    sql`select 'item:'||i.id as key, i.name, i.category, coalesce(s.price_override,i.base_price)::float as shared
        from menu_catalog_items i left join menu_store_settings s
          on s.menu_catalog_item_id=i.id and s.store_id=${store} and s.brand_id=i.brand_id
        where i.brand_id=${brand} and i.is_active and (i.store_id is null or i.store_id=${store})
          and i.item_kind<>'information' and coalesce(s.website_enabled,true)
          and coalesce(i.variable_schema->>'websiteEnabled','true')<>'false'
          and coalesce(i.variable_schema->>'storeDineInOnly','false')<>'true'
        union all
        select 'option:'||o.id, o.name,g.name,o.price_delta::float
        from menu_options o join menu_option_groups g on g.id=o.option_group_id
        where g.brand_id=${brand} and o.is_active and g.is_active and
          (g.menu_catalog_item_id is null or exists (select 1 from menu_catalog_items i
            where i.id=g.menu_catalog_item_id and i.brand_id=g.brand_id and i.is_active
              and coalesce(i.variable_schema->>'storeDineInOnly','false')<>'true'
              and (i.store_id is null or i.store_id=${store})))`,
    sql`select revision,discount_percent,prices from maamaa_web_pricing
        where store_id=${store} and brand_id=${brand}`,
    // Only the last successful native readback, never the planned publication price.
    // Multiple physical records must agree; unmatched IDs need manual review.
    sql`with latest as (
      select c.completed_at, c.result, s.id from local_bridge_commands c
      join menu_uber_sources s on s.id::text=c.payload->>'sourceId' and s.store_id=c.store_id
      where c.store_id=${store} and s.brand_id=${brand} and c.platform='rocket_now'
        and c.command_type='publish_menu_changes' and c.status='succeeded'
        and c.payload->>'brandId'=s.brand_id::text and c.payload->>'storeId'=s.store_id::text
        and c.payload->>'merchantId'=s.publish_config#>>'{rocket_now,merchantId}'
        and c.payload->>'authoritativePublication'='true'
        and c.result->>'outcome'='applied'
      order by c.completed_at desc nulls last limit 1
    )
    select m.kind||':'||m.target_id as key, min((o->>'price')::numeric)::float as price,
      to_char(l.completed_at at time zone 'Asia/Tokyo','YYYY-MM-DD HH24:MI') as observed
    from latest l cross join lateral jsonb_array_elements(l.result->'observations') o
      join menu_uber_objects m on m.source_id=l.id and m.source_key=o->>'sourceKey' and not m.archived
    where o->>'exists'='true' and m.kind in ('item','option')
    group by m.kind,m.target_id,l.completed_at
    having count(distinct o->>'price')=1 and bool_and(coalesce(jsonb_typeof(o->'price')='number'
      and o->>'price' ~ '^[0-9]{1,6}$' and o->>'structureVerified'='true',false))`
  ]);
  const byKey = new Map(refs.map(r => [String(r.key), Number(r.price)]));
  const sheet = settings[0];
  const entries = rows.map(r => ({
    key: String(r.key), name: String(r.name), category: String(r.category ?? ""),
    shared: r.shared as number | null, rocket: byKey.get(String(r.key)) ?? null,
    saved: (sheet?.prices[r.key] ?? null) as number | null
  })).sort((a,b) => a.key.localeCompare(b.key));
  return {
    revision: Number(sheet?.revision ?? 0), percent: Number(sheet?.discount_percent ?? 20),
    observed: refs[0]?.observed as string | undefined, entries,
    fingerprint: createHash("sha256").update(JSON.stringify(entries)).digest("hex")
  };
}

export async function saveWebPrices(store: string, brand: string, employee: string, revision: number,
  percent: number, prices: Record<string, number>) {
  const [, saved] = await sql.transaction([
    sql`select pg_advisory_xact_lock(hashtextextended(${"maamaa-price:"+store},0))`,
    sql`insert into maamaa_web_pricing (store_id,brand_id,prices,discount_percent,updated_by)
      select store_id,brand_id,${JSON.stringify(prices)}::jsonb,${percent},${employee}
      from store_brands where store_id=${store} and brand_id=${brand}
        and (${revision}::int=0 or exists (select 1 from maamaa_web_pricing
          where store_id=${store} and brand_id=${brand} and revision=${revision}))
      on conflict (store_id,brand_id) do update set prices=excluded.prices,discount_percent=excluded.discount_percent,
        revision=maamaa_web_pricing.revision+1, updated_by=excluded.updated_by, updated_at=now()
      where maamaa_web_pricing.revision=${revision} returning revision`
  ]);
  return saved.length === 1;
}

export async function monthlyWebSales(store: string, brand: string, month: string) {
  const [report] = await sql`
    with paid as (
      select id, payment_status, coalesce((customer_summary->>'subtotalAmount')::int,amount) as gross,
        coalesce((customer_summary->>'webDiscountAmount')::int,0) as promo,
        coalesce((customer_summary->>'couponDiscountAmount')::int,0) as coupon,
        coalesce((customer_summary->>'capturedAmount')::int,(customer_summary->>'total')::int,amount) as captured,
        case when payment_status='refunded' then 0 else amount end as balance
      from store_customer_orders where store_id=${store} and brand_id=${brand} and order_source='maamaa_web'
        and payment_status in ('paid','partial_refunded','refunded')
        and created_at >= (${month}::date::timestamp at time zone 'Asia/Tokyo')
        and created_at < ((${month}::date+interval '1 month') at time zone 'Asia/Tokyo')
    ), summary as (
      select count(*)::int as orders, coalesce(sum(gross),0)::float as gross, coalesce(sum(promo),0)::float as promo,
        coalesce(sum(coupon),0)::float as coupon, coalesce(sum(captured),0)::float as captured,
        coalesce(sum(captured-balance),0)::float as refunds, coalesce(sum(balance),0)::float as balance,
        md5(coalesce(string_agg(row(id,payment_status,gross,promo,coupon,captured,balance)::text,',' order by id),'')) as fingerprint
      from paid
    )
    select summary.*, a.fees, a.net, a.fingerprint is not null and a.fingerprint<>summary.fingerprint as stale,
      coalesce(a.updated_at::text,'') as stamp
    from summary left join maamaa_web_settlements a on a.brand_id=${brand} and a.store_id=${store} and a.order_month=${month}`;
  return report;
}

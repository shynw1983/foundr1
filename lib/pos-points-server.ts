import { sql } from "./db";
import { defaultPosPointRules, validPosPointRules, type PosPointRules } from "./pos-points";

const key = "pos_point_redemption";

export async function readPosPointRules(): Promise<PosPointRules> {
  const [row] = await sql`select settings from module_settings where scope_key='global' and module_key=${key}`;
  if (!row) return defaultPosPointRules;
  return validPosPointRules(row.settings) ? row.settings : { ...defaultPosPointRules, enabled: false };
}

export function savePosPointRules(rules: PosPointRules, actor: string) {
  return sql`insert into module_settings(scope_key,module_key,settings,updated_by)
    values ('global',${key},${JSON.stringify(rules)}::jsonb,${actor}::uuid)
    on conflict(scope_key,module_key) do update
    set settings=excluded.settings, updated_by=excluded.updated_by, updated_at=now()`;
}

// Executed after the guarded order insert. A duplicate request has no new order
// with this UUID, so it must neither spend nor fail for an already used balance.
export function debitPosPoints(orderId: string, token: string, points: number, actor: string, rules: PosPointRules) {
  return sql`with debited as (
    update member_accounts a set point_balance=a.point_balance-${points},
      lifetime_points_redeemed=a.lifetime_points_redeemed+${points},updated_at=now()
    from store_customer_orders o join members m on m.id=o.member_id join stores s on s.id=o.store_id
    where o.id=${orderId}::uuid and m.status='active' and m.public_token=${token}
      and a.member_id=m.id and a.point_balance>=${points}
      and coalesce((select settings from module_settings where scope_key='global' and module_key=${key}),
        ${JSON.stringify(defaultPosPointRules)}::jsonb)=${JSON.stringify(rules)}::jsonb
    returning a.member_id,o.id,o.store_id,o.brand_id,s.company_id
  ), recorded as (
    insert into loyalty_point_ledger(member_id,order_id,store_id,brand_id,company_id,movement_type,points,source,note,created_by)
    select member_id,id,store_id,brand_id,company_id,'redeem',${-points},'store_pos','POS ポイント利用',${actor}::uuid
    from debited returning *
  ), settlement as (
    insert into loyalty_settlement_entries(ledger_id,member_id,order_id,redeeming_store_id,redeeming_company_id,settlement_type,points,amount)
    select id,member_id,order_id,store_id,company_id,'point_redeemed',-points,-points from recorded
  ) select 1 / case when not exists(select 1 from store_customer_orders where id=${orderId}::uuid)
    or exists(select 1 from recorded) then 1 else 0 end as points_allowed`;
}

// Caller holds the order lock and guards each selection against replay.
// A full reversal also covers any remainder after earlier line refunds.
export function returnPosPoints(orderId: string, full: boolean, points = 0) {
  return sql`with redemption as (
    select member_id,order_id,store_id,brand_id,company_id,-points as used from loyalty_point_ledger
    where order_id=${orderId}::uuid and movement_type='redeem' and source='store_pos'
  ), remaining as (
    select r.*, least(case when ${full} then used else ${points}::int end, used
      - coalesce((select sum(points) from loyalty_point_ledger where order_id=r.order_id and movement_type='redeem_return'),0)) as credit
    from redemption r
  ), restored as (
    insert into loyalty_point_ledger(member_id,order_id,store_id,brand_id,company_id,movement_type,points,source,note)
    select member_id,order_id,store_id,brand_id,company_id,'redeem_return',credit,'store_pos','POS 利用ポイント返還'
    from remaining where credit>0 returning *
  ), settlement as (
    insert into loyalty_settlement_entries(ledger_id,member_id,order_id,redeeming_store_id,redeeming_company_id,settlement_type,points,amount)
    select id,member_id,order_id,store_id,company_id,'point_redemption_return',-points,-points from restored
  ) update member_accounts a set point_balance=a.point_balance+r.points,
    lifetime_points_redeemed=greatest(0,a.lifetime_points_redeemed-r.points),updated_at=now()
    from restored r where a.member_id=r.member_id returning r.points`;
}

// Real checkout, member, settings, refund, receipt and ledger code in isolated PostgreSQL.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createPrintDocumentFixture } from './pos-print-document-fixture.mjs';

const f = await createPrintDocumentFixture(process.cwd());
const { db, ids, state, modules } = f;
const memberId = randomUUID(), memberToken = 'card-' + randomUUID();
const one = async (query, params = []) => (await db.query(query, params)).rows[0];
const checked = async (promise, status = 200) => {
  const response = await promise;
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
};
try {
  const schema = readFileSync('db/schema.sql', 'utf8');
  for (const table of ['members','member_brand_links','loyalty_reward_settings','loyalty_tiers','loyalty_stamp_campaigns']) {
    const start = schema.indexOf('create table if not exists ' + table + ' (');
    assert.ok(start >= 0);
    await db.exec(schema.slice(start, schema.indexOf('\n);', start) + 3)
      .replace(/references [a-z_]+\(id\)( on delete (set null|cascade))?/gi, '')
      .replaceAll("encode(gen_random_bytes(24), 'hex')", "gen_random_uuid()::text"));
  }
  await db.exec(`
    create unique index test_earn on loyalty_point_ledger(order_id,movement_type) where movement_type in ('earn','refund_reversal');
    insert into members(id,public_token,member_number) values('${memberId}','${memberToken}','M123');
    insert into member_accounts(member_id,point_balance) values('${memberId}',2000);
    insert into loyalty_point_ledger(member_id,movement_type,points) values('${memberId}','manual_adjustment',2000);
    insert into loyalty_tiers(tier_key,name,rank,point_multiplier) values('regular','Regular',1,1.5);
  `);
  modules.email = {};
  Object.assign(modules.loyalty, f.load('lib/loyalty.ts'));
  const lookup = f.load('app/api/store/pos/member/route.ts');
  const os = f.load('app/api/os/loyalty/route.ts');
  const getCard = code => lookup.GET(f.request('/api/store/pos/member?storeId=' + ids.store + '&code=' + code));
  const card = (await checked(getCard('foundr1:member:' + memberToken))).member;
  assert.equal(card.pointRules.capType, 'percent');
  assert.equal(card.pointRules.cap, 100);
  assert.equal((await checked(getCard('M123'))).member.publicToken, '');
  const save = patch => os.POST(f.request('/api/os/loyalty', {action:'update_pos_points',pointRules:{...card.pointRules,...patch}}));
  await checked(save({cap:50}),403);
  state.session.role = 'owner';
  await checked(save({cap:101}),400);
  const balance = async () => (await one('select point_balance from member_accounts')).point_balance;
  const sale = (points, extra={}) => ({
    offlineClientOrderId:randomUUID(), memberId, memberToken, redeemedPoints:points,
    paymentRoundingQuote:0, offlineExpectedAmount:815-points, discountPresetKey:'',
    cashTenderedAmount:points===815 ? 0 : 1000, ...extra
  });
  const before = await f.counts();
  for (const [patch,status] of [[sale(-1),400],[sale(1.5),400],[sale(99),409],[sale(816),409],
    [sale(100,{memberToken:'wrong'}),403],[sale(100,{memberId:randomUUID()}),403],
    [sale(100,{offlineQueued:true}),400],[sale(100,{storeId:ids.other}),403],[sale(100,{offlineExpectedAmount:714}),409]]) {
    await checked(f.postCheckout(patch),status);
  }
  await checked(save({cap:50}));
  await checked(f.postCheckout(sale(408)),409);
  await checked(save({capType:'points',cap:100}));
  await checked(f.postCheckout(sale(101)),409);
  await checked(save({enabled:false}));
  await checked(f.postCheckout(sale(100)),409);
  await checked(save({}));
  assert.deepEqual(await f.counts(),before);
  assert.equal(await balance(),2000);
  // Simulate another register spending the balance after lookup but before commit.
  const findMember = modules.loyalty.findMember;
  modules.loyalty.findMember = async () => card;
  await db.exec('update member_accounts set point_balance=90');
  await checked(f.postCheckout(sale(100)),409);
  assert.deepEqual(await f.counts(),before);
  assert.equal(await balance(),90);
  modules.loyalty.findMember = findMember;
  await db.exec('update member_accounts set point_balance=2000');
  const first = sale(100);
  const paid = await checked(f.postCheckout(first));
  assert.equal(paid.amount,715);
  assert.equal(paid.cashChangeAmount,285);
  assert.equal((await checked(f.postCheckout(first))).orderId,paid.orderId);
  assert.equal(await balance(),1910); // floor(715 / 100 * 1.5)
  const receipt = (await one("select payload->'order' as receipt from pos_print_documents where order_id=$1 and kind='receipt'",[paid.orderId])).receipt;
  assert.match(receipt.note,/ポイント利用 100 pt -¥100/);
  assert.equal(receipt.totalAmount,715);
  const refund = {orderId:paid.orderId,requestId:randomUUID()};
  await checked(f.refund(refund));
  assert.equal((await checked(f.refund(refund))).replayed,true);
  assert.equal(await balance(),2000);
  const all = await checked(f.postCheckout(sale(815)));
  assert.equal(all.amount,0);
  assert.equal(all.taxAmount,0);
  assert.equal(await balance(),1185);
  assert.equal((await checked(f.refund({orderId:all.orderId}))).refundAmount,0);
  assert.equal(await balance(),2000);
  const two = await checked(f.postCheckout(sale(300,{items:[...f.baseBody.items,...f.baseBody.items],cashTenderedAmount:2000,offlineExpectedAmount:1330})));
  const item = await one('select id from store_customer_order_items where order_id=$1 limit 1',[two.orderId]);
  const part = await checked(f.refund({orderId:two.orderId,itemIds:[item.id]}));
  assert.equal(part.refundAmount,665);
  assert.equal(part.allocations[0].points,150);
  await checked(f.refund({orderId:two.orderId}));
  assert.equal(await balance(),2000);
  assert.equal((await one('select lifetime_points_redeemed from member_accounts')).lifetime_points_redeemed,0);
  const discounted = await checked(f.postCheckout(sale(120,{discountPresetKey:'student_20',offlineExpectedAmount:532})));
  assert.equal(discounted.amount,532);
  await checked(f.refund({orderId:discounted.orderId}));
  assert.equal(await balance(),2000);
  const couponId = randomUUID();
  await db.query("insert into member_coupons(id,member_id,name,discount_value) values($1,$2,'test',50)", [couponId,memberId]);
  const promo = await checked(f.postCheckout(sale(125,{couponId,offlineExpectedAmount:640})));
  assert.equal(promo.amount,640);
  await checked(f.refund({orderId:promo.orderId}));
  assert.equal((await one('select status from member_coupons where id=$1',[couponId])).status,'available');
  assert.equal(await balance(),2000);
  await db.exec(`insert into loyalty_tiers(tier_key,name,rank,point_multiplier,required_spend_amount,required_visit_count)
    values('gold','Gold',2,2,1000,1)`);
  const tier = await checked(f.postCheckout(sale(300,{items:[...f.baseBody.items,...f.baseBody.items],cashTenderedAmount:2000,offlineExpectedAmount:1330})));
  assert.equal((await one('select current_tier_key from member_accounts')).current_tier_key,'gold');
  const tierItem = await one('select id from store_customer_order_items where order_id=$1 limit 1',[tier.orderId]);
  await checked(f.refund({orderId:tier.orderId,itemIds:[tierItem.id]}));
  assert.equal((await one('select current_tier_key from member_accounts')).current_tier_key,'regular');
  await checked(f.refund({orderId:tier.orderId}));
  assert.equal(await balance(),2000);
  console.log('PASS: settings, access, limits, member verification, earning multiplier, discount, receipt, change, duplicate, partial, full and zero-cash refund');
} finally { await db.close(); }

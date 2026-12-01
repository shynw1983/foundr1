// Read-only operating overview against an isolated PostgreSQL copy of the schema.
import assert from 'node:assert/strict';
import { createPrintDocumentFixture } from './pos-print-document-fixture.mjs';

const f = await createPrintDocumentFixture(process.cwd());
const { db, ids } = f;
const { readStoreOverviewSales } = f.load('lib/store-operations-overview-sales.ts');
const same = (a, b) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b);
let seq = 9600;
const uuid = () => `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;
const checks = [];
const overnight = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(day => [day, { open: '11:00', close: '03:00', closed: false }]));
const input = { storeId: ids.store, businessHours: overnight, startDate: '2026-11-16', endDate: '2026-11-16', asOf: new Date('2026-11-17T01:00:00+09:00'), channel: 'all' };
const soup = (key, name) => ({ groupId: ids.optionGroup, groupKey: 'soup-selection', groupName: 'スープ', optionKeys: [key], optionLabels: [name] });
const noodle = { groupId: uuid(), groupKey: 'noodle', groupName: '麺類', optionKeys: ['flat', 'flat'], optionLabels: ['板春雨', '板春雨'] };
async function pos({ when, number, amount, session = null, store = ids.store, source = 'store_pos', payment = 'paid', status = 'completed', items = [], paidAt = when, offlineAt = null }) {
  const id = uuid();
  await db.query(`
    insert into store_customer_orders(id,store_id,pickup_code,pickup_date,pickup_time,status,payment_status,order_source,amount,created_at,paid_at,pos_cash_session_id,customer_summary,offline_created_at)
    values($1,$2,$3,'2026-11-16','12:00',$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
  [id, store, number, status, payment, source, amount, when, paidAt, session, JSON.stringify({ items: items.map(i => ({ storeMenuItemId: i.local, productionType: i.type })) }), offlineAt]);
  for (const [index, i] of items.entries()) {
    await db.query(`
      insert into store_customer_order_items(id,order_id,item_name,quantity,amount,gross_amount,paid_amount,refunded_amount,refunded_quantity,
        refund_status,refund_snapshot,sort_order,customizations,pickup_code)
      values($1,$2,$3,$4,$5,$5,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [uuid(),id,i.name,i.quantity ?? 1,i.paid,i.refundedAmount ?? 0,i.refundedQuantity ?? 0,i.refundStatus ?? '',i.snapshot ? JSON.stringify({ paidAmount: i.snapshot }) : null,
      index,JSON.stringify(i.customizations ?? []),i.type === 'bowl' ? i.pickupCode ?? number : '']);
  }
  return id;
}
async function sales({ sourceId = null, platform, channel, amount, when, store = ids.store }) {
  await db.query(`insert into sales_orders(id,store_id,source_order_id,order_no,channel,source_platform,status,payment_status,ordered_at,total)
    values($1,$2,$3,$4,$5,$4,'completed','paid',$6,$7)`, [uuid(),store,sourceId,platform,channel,when,amount]);
}
try {
  // Reuse actual shared schema; the POS fixture doesn't itself need import batches.
  const { readFileSync } = await import('node:fs');
  const schema = readFileSync('db/schema.sql', 'utf8');
  await db.exec(schema.match(/create table if not exists sales_import_batches \([\s\S]*?\n\);/)[0]
    .replace(/references\s+[\w.]+\s*\([^)]*\)(?:\s+on\s+delete\s+(?:cascade|set\s+null|restrict|no\s+action))?/gi, ''));
  await db.query("update pos_cash_sessions set business_date='2026-11-16' where id=$1", [ids.register]);
  const offDate = uuid();
  await db.query("insert into pos_cash_sessions(id,store_id,business_date,status,opening_amount) values($1,$2,'2026-11-15','closed',1000)", [offDate,ids.store]);
  const sameBowlId = uuid();
  const first = await pos({ when: '2026-11-17T00:30:00+09:00', number: '037', amount: 1200, session: ids.register, payment: 'partial_refunded',
    items: [
      { name: '麻辣湯', local: sameBowlId, type: 'bowl', pickupCode: '001', paid: 1000, snapshot: 1000, refundedAmount: 300, refundStatus: 'partial', customizations: [soup('tomato','トマト'),noodle] },
      { name: '麻辣湯', local: sameBowlId, type: 'bowl', pickupCode: '002', paid: 500, customizations: [soup('tomato','トマト')] },
      { name: '烏龍茶',type: 'drink',paid: 100,refundedAmount: 100,refundedQuantity: 1,refundStatus: 'refunded' }
    ] });
  await pos({ when: '2026-11-16T15:00:00+09:00', number: '022', amount: 400, source:'table_qr',
    items: [{ name: '前の名前',local: sameBowlId,type: 'bowl',paid: 400 }] });
  await pos({ when: '2026-11-17T05:00:00+09:00', offlineAt: '2026-11-17T00:45:00+09:00', number: 'offline', amount: 100, session: ids.register });
  await pos({ when: '2026-11-17T00:50:00+09:00', number: 'wrong session', amount: 9900, session: offDate });
  await pos({ when: '2026-11-17T00:50:00+09:00', number: 'wrong store', amount: 9900, store: ids.other });
  await pos({ when: '2026-11-17T00:50:00+09:00', number: 'cancelled', amount: 9900, status: 'cancelled' });
  await pos({ when: '2026-11-17T00:50:00+09:00', number: 'pending', amount: 9900, payment: 'pending' });
  await pos({ when: '2026-11-17T01:00:00.002+09:00', number: 'future', amount: 9900, session: ids.register });
  await pos({ when: '2026-11-10T00:59:00+09:00', number: 'prior', amount: 500 });
  await pos({ when: '2026-11-10T01:05:00+09:00', number: 'later prior', amount: 9900 });
  const justBefore = '2026-11-17T00:50:00+09:00';
  await sales({ sourceId:first,platform:'pos',channel:'in_store',amount:1200,when:justBefore });
  await sales({ platform:'table_qr',channel:'web_reservation',amount:400,when:justBefore });
  await sales({ sourceId:uuid(),platform:'uber_eats',channel:'delivery',amount:5000,when:justBefore });
  await sales({ platform:'uber_eats',channel:'delivery',amount:2000,when:justBefore });
  await sales({ platform:'maamaa_web',channel:'web_reservation',amount:900,when:justBefore });
  await sales({ platform:'manual',channel:'in_store',amount:200,when:justBefore });
  await sales({ platform:'manual',channel:'in_store',amount:9900,when:justBefore,store:ids.other });
  await db.query(`insert into sales_import_batches(store_id,source_platform,import_month,created_at)
    values($1,'uber_eats','2026-11','2026-11-16T10:00:00+09:00'),($2,'uber_eats','2026-11','2026-11-16T14:00:00+09:00')`, [ids.store,ids.other]);

  const s = await readStoreOverviewSales(input);
  same(s.today, { total: 4800, orderCount: 6, bowls: 3, average: 800, businessDate: '2026-11-16', asOf: input.asOf.toISOString() });
  same(s.comparison, { total: 500, orderCount: 1, bowls: 0, average: 500, businessDate: '2026-11-09', asOf: '2026-11-09T16:00:00.000Z' });
  same(s.period.daily, [{ date:'2026-11-16',total:4800,orderCount:6,bowls:3,average:800 }]);
  assert.equal(s.period.hourly[0].total,4400);
  checks.push('JST overnight and POS session dates, offline order timestamp, preceding week and future cutoff');

  assert.equal(s.period.products.length,1);
  const [bowl] = s.period.products;
  assert.equal(bowl.key,`local:${sameBowlId}:bowl`);assert.equal(bowl.name,'麻辣湯');assert.equal(bowl.quantity,3);assert.equal(bowl.total,1600);
  const [tomato] = s.period.soups;
  assert.equal(tomato.name,'トマト');assert.equal(tomato.quantity,2);assert.equal(tomato.total,1200);assert.equal(tomato.average,600);assert.equal(tomato.orderCount,1);
  same(tomato.details,[{ businessDate:'2026-11-16',orderedAt:'2026-11-16T15:30:00.000Z',orderNo:'037',pickupCode:'001、002',quantity:2,amount:1200 }]);
  const noodleRow = s.period.options.find(o => o.name === '板春雨');
  assert.equal(noodleRow.quantity,2);assert.equal(noodleRow.total,null);assert.equal(noodleRow.details[0].amount,null);
  same(s.review,{ ordersWithoutItems:1,bowlsWithoutSoup:1 });
  checks.push('Historical menu identity, per-bowl tax/refund amounts, multi-portion options and matching order detail');

  const delivery = s.period.channels.find(c => c.key === 'delivery');
  assert.equal(delivery.total,2000);assert.equal(delivery.estimatedDeposit,1230);assert.equal(delivery.latestImportedAt,'2026-11-16T01:00:00.000Z');
  same((await readStoreOverviewSales({ ...input,channel:'web' })).period.products,[]);
  for (const [channel,total,count] of [['pos',1700,3],['web',900,1],['delivery',2000,1],['manual',200,1]]) {
    const isolated = await readStoreOverviewSales({ ...input, channel });
    assert.equal(isolated.period.total,total);
    assert.equal(isolated.period.orderCount,count);
  }
  checks.push('Projection mirrors, wrong stores and non-settled payments excluded; channel estimates are separate');

  for (let i = 0; i < 12; i++) {
    await pos({when:`2026-11-16T19:${String(i).padStart(2,'0')}:00+09:00`,number:`x${i}`,amount:1,
      items:[{ name:'麻辣湯',local:sameBowlId,type:'bowl',paid:1,customizations:[soup('tomato','トマト')] }]});
  }
  const many = (await readStoreOverviewSales(input)).period.soups[0];
  assert.equal(many.orderCount,13);assert.equal(many.details.length,10);
  assert.equal(many.details[0].orderNo,'037');assert.equal(many.details[1].orderNo,'x11');
  assert.equal(many.details.at(-1).orderNo,'x3');assert.equal(many.quantity,14);
  checks.push('Detail limit does not silently truncate aggregated sales or matching order count');

  assert.equal(f.state.externalCalls,0);
  console.log(JSON.stringify({ passed: true, checks, externalCalls: 0 }));
} finally { await db.close(); }

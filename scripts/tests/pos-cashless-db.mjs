// Real route handlers and print snapshots, isolated PostgreSQL only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPrintDocumentFixture } from './pos-print-document-fixture.mjs';

const storeId = '069bce96-a233-4284-a301-2f32ad79a548';
const f = await createPrintDocumentFixture(process.cwd(), { storeId });
const { db, state, ids } = f;
const json = async (response, status = 200) => {
  assert.equal(response.status, status, await response.clone().text());
  return response.json();
};
const checkout = (paymentMethod, patch = {}) => f.postCheckout({
  paymentMethod, cashTenderedAmount: paymentMethod === 'cash' ? 1000 : null,
  offlineClientOrderId: randomUUID(), discountPresetKey: '', ...patch
});
try {
  const { posPaymentMethodsForStore, getPosPaymentLabel } = f.load('lib/pos-payment-methods.ts');
  assert.deepEqual([...posPaymentMethodsForStore(storeId)], ['cash', 'cashless']);
  assert.deepEqual([...posPaymentMethodsForStore(ids.other)], ['cash', 'card', 'qr', 'other']);
  assert.equal(getPosPaymentLabel('card'), 'カード');
  assert.equal(getPosPaymentLabel('qr'), 'QRコード決済');
  const before = await f.counts();
  const session = state.session;
  state.session = null;
  await json(await checkout('cashless'), 401);
  state.session = session;
  await json(await checkout('cashless', { storeId: ids.other }), 403);
  await json(await checkout('cashless', { offlineQueued: true }), 400);
  await json(await checkout('other'), 400);
  assert.deepEqual(await f.counts(), before);
  const sales = [];
  for (const method of ['cashless', 'card', 'qr', 'cash']) {
    const request = { offlineClientOrderId: randomUUID() };
    const sale = await json(await checkout(method, request));
    const saved = (await db.query(`select payment_provider, amount, payload->'order' as receipt
      from store_customer_orders o join pos_print_documents p on p.order_id=o.id
      where o.id=$1 and p.kind='receipt'`, [sale.orderId])).rows[0];
    assert.equal(saved.payment_provider, method === 'cash' ? 'cash' : 'cashless');
    assert.equal(saved.receipt.paymentMethod, saved.payment_provider);
    assert.equal(saved.receipt.paymentLabel, method === 'cash' ? '現金' : 'キャッシュレス決済');
    assert.equal(saved.amount, 815);
    assert.equal(sale.cashChangeAmount, method === 'cash' ? 185 : null);
    assert.equal((await json(await checkout(method, request))).orderId, sale.orderId);
    sales.push(sale);
  }
  const date = (await db.query('select current_date::text as day')).rows[0].day;
  const recon = f.load('app/api/store/pos/reconciliation/route.ts');
  const daily = await json(await recon.GET(f.request('/api/store/pos/reconciliation?storeId=' + storeId + '&date=' + date)));
  assert.deepEqual(daily.paymentTotals, [
    { paymentMethod: 'cash', count: 1, amount: 815 },
    { paymentMethod: 'cashless', count: 3, amount: 2445 }
  ]);
  assert.deepEqual(daily.closingCashlessTotals, { businessDate: date, count: 3, amount: 2445 });
  assert.equal(daily.totals.cashSales, 815);
  assert.equal(daily.totals.expectedCashAmount, 10815);
  const { orderId } = sales[0];
  const tx = f.load('app/api/store/pos/transactions/route.ts');
  const detail = await json(await tx.GET(f.request('/api/store/pos/transactions?storeId=' + storeId + '&orderId=' + orderId)));
  assert.equal(detail.selectedTransaction.paymentMethod, 'cashless');
  const refund = { orderId, reason: 'isolated refund', requestId: randomUUID() };
  assert.match((await json(await f.refund(refund), 400)).error, /外部決済端末/);
  await json(await f.refund({ ...refund, externalRefundConfirmed: true }));
  assert.equal((await db.query('select payment_method from pos_refund_events where order_id=$1', [orderId])).rows[0].payment_method, 'cashless');
  // Table QR identifies where the order originated, independently of payment.
  const tableSessionKey = randomUUID();
  const table = (await db.query(`insert into store_customer_orders
    (store_id,order_source,pickup_code,pickup_date,pickup_time,status,payment_status,amount,table_session_key)
    values($1,'table_qr','T1',current_date,'12:00','ready','unpaid',820,$2) returning id`, [storeId, tableSessionKey])).rows[0];
  const settled = await json(await checkout('cashless', { orderType: 'eat_in', items: [], tableSessionKey }));
  assert.equal(settled.amount, 820);
  const savedTable = (await db.query('select payment_provider,payment_status,customer_summary from store_customer_orders where id=$1', [table.id])).rows[0];
  assert.equal(savedTable.payment_status, 'paid');
  assert.equal(savedTable.payment_provider, 'cashless');
  assert.equal(savedTable.customer_summary.paymentMethod, 'cashless');
  // Legacy payment methods, partial/full refunds, unpaid and non-counter orders.
  await db.query(`insert into store_customer_orders
    (store_id,pos_cash_session_id,order_source,pickup_code,pickup_date,pickup_time,status,payment_status,payment_provider,amount)
    values
      ($1,$3,'store_pos','H1',current_date,'12:00','completed','partial_refunded','card',700),
      ($1,$3,'store_pos','H2',current_date,'12:00','completed','paid','qr',500),
      ($1,$3,'table_qr','H3',current_date,'12:00','ready','unpaid','card',500),
      ($1,$3,'store_pos','H4',current_date,'12:00','cancelled','refunded','qr',500),
      ($1,null,'web','H5',current_date,'12:00','completed','paid','card',500),
      ($1,$3,'store_pos','H6',current_date,'12:00','completed','paid','other',500),
      ($2,null,'store_pos','H7',current_date,'12:00','completed','paid','cashless',500)
  `, [storeId, ids.other, ids.register]);
  const path = '/api/store/pos/reconciliation?storeId=';
  state.session = { ...session, role: 'store_terminal' };
  const previousDay = (await db.query("select (current_date - 1)::text as day")).rows[0].day;
  const terminalDay = await json(await recon.GET(f.request(path + storeId + '&date=' + previousDay)));
  assert.equal(terminalDay.businessDate, previousDay);
  assert.deepEqual(terminalDay.closingCashlessTotals, { businessDate: date, count: 5, amount: 3650 });
  await json(await recon.GET(f.request(path + ids.other)), 403);
  state.session = null;
  await json(await recon.GET(f.request(path + storeId)), 401);
  state.session = session;
  assert.equal(state.externalCalls, 0);
  console.log('PASS: store scope, offline, legacy input, receipts, replay, daily totals, cash drawer, history, external refund, table payment');
} finally {
  await db.close();
}

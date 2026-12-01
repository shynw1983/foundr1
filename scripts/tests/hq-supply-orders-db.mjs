// Exercise production headquarters supply SQL and API handling in isolated PostgreSQL.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require(process.env.FOUNDR1_TYPESCRIPT_MODULE || 'typescript');
const { PGlite } = await import(process.env.FOUNDR1_PGLITE_MODULE || '@electric-sql/pglite');
const root = new URL('../../', import.meta.url);
const db = new PGlite();
const ids = Object.fromEntries([
  'store', 'otherStore', 'employee', 'headquarters', 'sku', 'otherSku',
  'orderRequest', 'staleRequest', 'firstShipment', 'secondShipment', 'invalidShipment',
  'retiredSku', 'secondOrderRequest', 'externalSku', 'noPhotoSku', 'legacyRequest',
  'pickupRequest', 'deliveryRequest', 'invalidScheduleRequest'
].map((key, index) => [key, `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`]));

const storeSession = { id: ids.employee, name: 'Store manager', role: 'store_owner' };
const headquartersSession = { id: ids.headquarters, name: 'Headquarters', role: 'owner' };
let session = storeSession;
let scope = { allStores: false, storeIds: [ids.store] };
let permitted = true;

async function execute(statement, connection = db) {
  return (await connection.query(statement.text, statement.values)).rows;
}

const sql = Object.assign((parts, ...values) => ({
  text: parts.reduce((query, part, index) => query + part + (index < values.length ? `$${index + 1}` : ''), ''),
  values,
  then(resolve, reject) { return execute(this).then(resolve, reject); }
}), {
  transaction: async statements => db.transaction(async transaction => {
    const results = [];
    for (const statement of statements) results.push(await execute(statement, transaction));
    return results;
  })
});

function load(path, modules = {}) {
  const exports = {};
  const source = ts.transpileModule(readFileSync(new URL(path, root), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  runInNewContext(source, { exports, Response, Request, URL, URLSearchParams, Error, console, require: name => {
    if (name === './db') return { sql };
    if (name === './api-auth') return {
      requireOsSession: async () => session,
      getSessionStoreScope: async () => scope
    };
    if (name === './role-permissions') return { roleHasPermission: async () => permitted };
    if (name === './store-inventory-access') return {
      storeInventoryHeaders: { 'Cache-Control': 'no-store, max-age=0' },
      assertStoreInventorySameOrigin: request => request.headers.get('origin') === new URL(request.url).origin
        ? null : new Response(null, { status: 403 })
    };
    if (name in modules) return modules[name];
    throw new Error(`Unmocked isolated dependency: ${name}`);
  } });
  return exports;
}

async function status(response, expected) {
  assert.equal(response.status, expected, await response.clone().text());
}

async function success(response) {
  assert.ok(response.ok, `${response.status}: ${await response.clone().text()}`);
  return response.json();
}

const asStore = () => { session = storeSession; scope = { allStores: false, storeIds: [ids.store] }; };
const asHeadquarters = () => { session = headquartersSession; scope = { allStores: true, storeIds: [] }; };
const cupPhoto = '/api/products/photo/view?pathname=products%2Fhq%2Fcup.png&v=123';
const otherStorePhoto = '/api/products/photo/view?pathname=products%2Fprivate%2Fother.png';
const legacyOrder = { action: 'order', requestId: ids.legacyRequest,
  items: [{ productId: ids.otherSku, quantity: 2, unitPrice: 999, unit: '本' }] };

try {
  await db.exec(`
    create table stores(id uuid primary key, name text not null, status text not null default 'active');
    create table employees(id uuid primary key, name text not null);
    create table products(id uuid primary key, name text not null, unit text not null, is_orderable boolean not null default true,
      brand_scope text not null default 'common', catalog_visibility text not null default 'brand_stores', photo_url text);
    create table store_brands(store_id uuid, brand_id uuid);
    create table product_brand_usages(product_id uuid, brand_id uuid, is_orderable boolean);
    create table product_catalog_store_grants(product_id uuid, store_id uuid);
    insert into stores(id,name) values ('${ids.store}','加盟店A'),('${ids.otherStore}','加盟店B');
    insert into employees values ('${ids.employee}','Store manager'),('${ids.headquarters}','Headquarters');
    insert into products(id,name,unit) values ('${ids.sku}','箱入りカップ','箱'),('${ids.otherSku}','別店舗限定','本'),
      ('${ids.retiredSku}','箱入りの別SKU','箱'),('${ids.externalSku}','外部URLが設定された商品','箱'),
      ('${ids.noPhotoSku}','画像なし商品','箱');
    update products set photo_url = '${cupPhoto}' where id = '${ids.sku}';
    update products set photo_url = '${otherStorePhoto}', catalog_visibility = 'selected_stores' where id = '${ids.otherSku}';
    update products set photo_url = 'https://example-image.invalid/api/products/photo/view?pathname=products%2Fexternal.png'
      where id = '${ids.externalSku}';
    insert into product_catalog_store_grants values ('${ids.otherSku}','${ids.otherStore}');
  `);
  const migration = readFileSync(new URL('db/migrations/20261116_hq_supply_orders.sql', root), 'utf8');
  await db.exec(migration);
  await db.exec(migration);
  const applyLegacyAction = async (actor, action, payload) => (await db.query(
    'select hq_supply_apply($1, $2, $3, $4::jsonb) as id', [ids.otherStore, actor, action, JSON.stringify(payload)]
  )).rows[0].id;
  await applyLegacyAction(ids.headquarters, 'catalog', { productId: ids.otherSku, unitPrice: 999, active: true });
  const legacyOrderId = await applyLegacyAction(ids.employee, 'order', legacyOrder);
  assert.ok(legacyOrderId);
  const schedules = readFileSync(new URL('db/migrations/20261116_hq_supply_fulfillment_schedule.sql', root), 'utf8');
  await db.exec(schedules);
  await db.exec(schedules);
  const policy = load('lib/store-supply-order-policy.ts');
  const data = load('lib/hq-supply-orders-data.ts');
  const { handleHqSupplyOrderApi } = load('lib/hq-supply-orders-api.ts', {
    './store-supply-order-policy': policy,
    './hq-supply-orders-data': data
  });

  const endpoint = 'https://example.test/api/hq-supply-orders';
  const get = (headquarters = false, storeId = ids.store) => handleHqSupplyOrderApi(new Request(`${endpoint}?storeId=${storeId}`), headquarters);
  const post = (headquarters, body, origin = 'https://example.test') => handleHqSupplyOrderApi(new Request(endpoint, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeId: ids.store, expectedEmployeeId: session?.id, ...body })
  }), headquarters, true);

  session = null;
  await status(await get(), 401);
  for (const role of ['staff', 'store_terminal']) {
    session = { ...storeSession, role };
    await status(await get(), 403);
    await status(await post(false, { action: 'order' }), 403);
  }
  asStore();
  await status(await get(true), 403);
  await status(await get(false, ids.otherStore), 403);
  await status(await post(false, { action: 'order', storeId: ids.otherStore }), 403);
  await status(await post(false, { action: 'order' }, 'https://another.test'), 403);
  asHeadquarters();
  session = { ...headquartersSession, role: 'manager' };
  permitted = false;
  await status(await get(true), 403);
  permitted = true;
  scope = { allStores: false, storeIds: [ids.store] };
  await status(await get(true, ids.otherStore), 403);
  asHeadquarters();
  await success(await post(true, { action: 'catalog', productId: ids.sku, unitPrice: 120, active: true }));
  await success(await post(true, { action: 'catalog', storeId: ids.otherStore, productId: ids.otherSku, unitPrice: 999, active: true }));

  asStore();
  const initial = await success(await get());
  assert.equal(initial.storeId, ids.store);
  assert.equal(initial.employeeId, ids.employee);
  assert.equal(initial.catalog.length, 1);
  assert.equal(initial.catalog[0].photoUrl, cupPhoto);
  assert.ok(!JSON.stringify(initial).includes(ids.otherSku));
  assert.ok(!JSON.stringify(initial).includes(ids.otherStore));
  assert.ok(!JSON.stringify(initial).includes(otherStorePhoto));
  const order = { action: 'order', requestId: ids.orderRequest, items: [{ productId: ids.sku, quantity: 10, unitPrice: 120, unit: '箱' }] };
  await status(await post(false, { ...order, storeId: ids.otherStore }), 403);
  await status(await post(false, { ...order, expectedEmployeeId: ids.headquarters }), 409);
  await status(await post(false, { ...order, requestId: ids.staleRequest, items: [{ ...order.items[0], unitPrice: 119 }] }), 409);
  const { id: orderId } = await success(await post(false, order));
  assert.ok(orderId);
  const replay = await success(await post(false, order));
  assert.equal(replay.id, orderId);
  await status(await post(false, { ...order, items: [{ ...order.items[0], quantity: 9 }] }), 409);
  const orderSnapshot = await success(await get());
  assert.equal(orderSnapshot.orders.length, 1);
  const itemId = orderSnapshot.orders[0].items[0].id;
  assert.ok(itemId);
  console.log('PASS: role, origin and store isolation, product offer scope, stale price and idempotent ordering');

  asHeadquarters();
  const accept = { action: 'accept', orderId, expectedDate: null, items: [{ itemId, quantity: 10 }] };
  await success(await post(true, accept));
  const ship = { action: 'ship', itemId, quantity: 7, requestId: ids.firstShipment };
  const { id: firstDelivery } = await success(await post(true, ship));
  assert.ok(firstDelivery);
  assert.equal((await success(await post(true, ship))).id, firstDelivery);
  await status(await post(true, { ...ship, quantity: 8 }), 409);

  asStore();
  const firstReceipt = { action: 'receive', deliveryId: firstDelivery, quantity: 5 };
  scope = { allStores: false, storeIds: [ids.store, ids.otherStore] };
  assert.ok(!(await post(false, { ...firstReceipt, storeId: ids.otherStore })).ok, 'Shipment must belong to the selected store');
  asStore();
  assert.ok(!(await post(false, { ...firstReceipt, quantity: 8 })).ok, 'Store cannot confirm more than was shipped');
  await success(await post(false, firstReceipt));
  await success(await post(false, firstReceipt));
  await status(await post(false, { ...firstReceipt, quantity: 6 }), 409);

  asHeadquarters();
  assert.ok(!(await post(true, { ...ship, quantity: 6, requestId: ids.invalidShipment })).ok, 'HQ cannot re-ship above remaining quantity');
  const { id: secondDelivery } = await success(await post(true, { ...ship, quantity: 5, requestId: ids.secondShipment }));
  assert.notEqual(firstDelivery, secondDelivery);
  asStore();
  await success(await post(false, { action: 'receive', deliveryId: secondDelivery, quantity: 5 }));
  console.log('PASS: partial shipment, short receipt, replacement shipment and replay without double delivery');

  const { rows: [period] } = await db.query(`select
    to_char(date_trunc('month', now() at time zone 'Asia/Tokyo') - interval '1 month', 'YYYY-MM') as month,
    to_char(now() at time zone 'Asia/Tokyo', 'YYYY-MM') as current,
    (date_trunc('month', now() at time zone 'Asia/Tokyo') - interval '2 days') at time zone 'Asia/Tokyo' as previous`);
  await db.query('update hq_supply_deliveries set received_at = $1 where id = $2', [period.previous, firstDelivery]);

  asHeadquarters();
  await success(await post(true, { action: 'catalog', productId: ids.sku, unitPrice: 150, active: true }));
  assert.ok(!(await post(true, { action: 'invoice', month: period.current })).ok, 'The current month is still open');
  const invoice = { action: 'invoice', month: period.month };
  const { id: invoiceId } = await success(await post(true, invoice));
  assert.ok(invoiceId);
  assert.equal((await success(await post(true, invoice))).id, invoiceId);
  const billedDeliveries = await db.query('select delivery_id from hq_supply_invoice_deliveries where invoice_id = $1', [invoiceId]);
  assert.deepEqual(billedDeliveries.rows, [{ delivery_id: firstDelivery }]);
  const unpaidStats = (await success(await get(true))).monthlyStats;
  const priorMonthStats = unpaidStats.find(month => month.month === period.month);
  const currentMonthStats = unpaidStats.find(month => month.month === period.current);
  assert.equal(priorMonthStats.products[0].requestedQuantity, 0);
  assert.equal(priorMonthStats.products[0].receivedQuantity, 5);
  assert.equal(priorMonthStats.billedAmount, 600);
  assert.equal(priorMonthStats.paidAmount, 0);
  assert.equal(currentMonthStats.products[0].requestedQuantity, 10);
  assert.equal(currentMonthStats.products[0].receivedQuantity, 5);
  assert.equal(currentMonthStats.billedAmount, 0);

  asStore();
  const beforePayment = await success(await get());
  assert.equal(beforePayment.invoices.length, 1);
  assert.equal(beforePayment.invoices[0].id, invoiceId);
  assert.equal(Number(beforePayment.invoices[0].total), 600, 'Only the previous month actual receipt at the order price is billed');
  assert.equal(beforePayment.invoices[0].paidAt, null);
  await status(await post(false, { action: 'paid', invoiceId }), 403);
  asHeadquarters();
  await success(await post(true, { action: 'paid', invoiceId }));
  const paidStats = (await success(await get(true))).monthlyStats;
  assert.equal(paidStats.find(month => month.month === period.month).paidAmount, 600);
  assert.equal(paidStats.find(month => month.month === period.current).paidAmount, 0);
  await success(await post(true, { action: 'catalog', productId: ids.retiredSku, unitPrice: 200, active: true }));
  asStore();
  const afterPayment = await success(await get());
  assert.ok(afterPayment.invoices[0].paidAt);
  console.log('PASS: JST receipt-month invoice, original unit price, one invoice and shop payment readback');

  await success(await post(false, { action: 'order', requestId: ids.secondOrderRequest,
    items: [{ productId: ids.retiredSku, quantity: 3, unitPrice: 200, unit: '箱' }] }));
  await db.query('delete from products where id = any($1::uuid[])', [[ids.sku, ids.retiredSku]]);
  asHeadquarters();
  const archived = await success(await get(true));
  const archivedStats = archived.monthlyStats.find(month => month.month === period.current);
  assert.deepEqual(Object.fromEntries(archivedStats.products.map(product => [product.name, product.requestedQuantity])),
    { 箱入りカップ: 10, 箱入りの別SKU: 3 });
  assert.equal(archived.invoices[0].lines[0].name, '箱入りカップ');
  assert.equal(archived.invoices[0].lines[0].amount, 600);
  console.log('PASS: monthly received/requested quantities and payments, distinct deleted SKUs and invoice snapshots');

  await success(await post(true, { action: 'catalog', productId: ids.externalSku, unitPrice: 200, active: true }));
  await success(await post(true, { action: 'catalog', productId: ids.noPhotoSku, unitPrice: 300, active: true }));
  const selectedStore = await success(await get(true));
  assert.ok(!selectedStore.products.some(product => product.productId === ids.otherSku));
  assert.equal(selectedStore.products.find(product => product.productId === ids.externalSku).photoUrl, null);
  asStore();
  const photos = await success(await get());
  assert.equal(photos.catalog.find(product => product.productId === ids.externalSku).photoUrl, null);
  assert.equal(photos.catalog.find(product => product.productId === ids.noPhotoSku).photoUrl, null);
  assert.ok(!JSON.stringify(photos).includes('example-image.invalid'));
  await db.query('update products set photo_url = $1 where id = $2', [
    '/api/products/photo/view?pathname=expense-receipts%2Fprivate.png', ids.noPhotoSku
  ]);
  assert.equal((await success(await get())).catalog.find(product => product.productId === ids.noPhotoSku).photoUrl, null);
  scope = { allStores: false, storeIds: [ids.otherStore] };
  const legacySnapshot = await success(await get(false, ids.otherStore));
  assert.equal(legacySnapshot.catalog[0].photoUrl, otherStorePhoto);
  assert.equal(legacySnapshot.orders[0].id, legacyOrderId);
  assert.equal(legacySnapshot.orders[0].fulfillmentMethod, null);
  assert.equal(legacySnapshot.orders[0].preferredAt, null);
  assert.equal(legacySnapshot.orders[0].scheduledAt, null);
  assert.equal((await success(await post(false, { ...legacyOrder, storeId: ids.otherStore }))).id, legacyOrderId);
  console.log('PASS: authenticated product photos, missing and external URL fallback, store scope and pre-migration order replay');

  asStore();
  const pickup = { action: 'order', requestId: ids.pickupRequest, fulfillmentMethod: 'pickup',
    preferredAt: '2032-02-29T09:00', items: [{ productId: ids.noPhotoSku, quantity: 2, unitPrice: 300, unit: '箱' }] };
  for (const preferredAt of ['2032-02-30T09:00', '2032-02-29T24:00', '2032-02-29T09:00+09:00']) {
    await status(await post(false, { ...pickup, requestId: ids.invalidScheduleRequest, preferredAt }), 400);
  }
  await status(await post(false, { ...pickup, requestId: ids.invalidScheduleRequest, fulfillmentMethod: undefined }), 400);
  const { id: pickupId } = await success(await post(false, pickup));
  assert.equal((await success(await post(false, pickup))).id, pickupId);
  await status(await post(false, { ...pickup, preferredAt: '2032-02-29T10:00' }), 409);
  await status(await post(false, { ...pickup, fulfillmentMethod: 'delivery' }), 409);
  const { id: deliveryId } = await success(await post(false, { ...pickup, requestId: ids.deliveryRequest,
    fulfillmentMethod: 'delivery', preferredAt: null }));
  assert.notEqual(pickupId, deliveryId);

  asHeadquarters();
  const planned = await success(await get(true));
  const pickupReadback = planned.orders.find(order => order.id === pickupId);
  const deliveryReadback = planned.orders.find(order => order.id === deliveryId);
  assert.equal(pickupReadback.fulfillmentMethod, 'pickup');
  assert.equal(pickupReadback.preferredAt, pickup.preferredAt);
  assert.equal(pickupReadback.scheduledAt, null);
  assert.equal(deliveryReadback.fulfillmentMethod, 'delivery');
  assert.equal(deliveryReadback.preferredAt, null);
  const schedulePickup = { action: 'accept', orderId: pickupId, expectedDate: null,
    scheduledAt: '2032-02-29T10:30', items: [{ itemId: pickupReadback.items[0].id, quantity: 2 }] };
  await status(await post(true, { ...schedulePickup, scheduledAt: '2031-02-29T10:30' }), 400);
  await status(await post(true, { ...schedulePickup, storeId: ids.otherStore }), 409);
  assert.equal((await success(await post(true, schedulePickup))).id, pickupId);
  assert.equal((await success(await post(true, schedulePickup))).id, pickupId);
  await status(await post(true, { ...schedulePickup, scheduledAt: '2032-02-29T11:30' }), 409);
  const scheduleDelivery = { action: 'accept', orderId: deliveryId, expectedDate: '2032-02-29',
    scheduledAt: '2032-03-01T14:20', items: [{ itemId: deliveryReadback.items[0].id, quantity: 2 }] };
  assert.equal((await success(await post(true, scheduleDelivery))).id, deliveryId);

  asStore();
  await db.exec("set time zone 'America/New_York'");
  const stored = await success(await get());
  const storedPickup = stored.orders.find(order => order.id === pickupId);
  const storedDelivery = stored.orders.find(order => order.id === deliveryId);
  assert.equal(storedPickup.expectedDate, null);
  assert.equal(storedPickup.preferredAt, pickup.preferredAt);
  assert.equal(storedPickup.scheduledAt, schedulePickup.scheduledAt);
  assert.equal(storedDelivery.expectedDate, scheduleDelivery.expectedDate);
  assert.equal(storedDelivery.scheduledAt, scheduleDelivery.scheduledAt);
  scope = { allStores: false, storeIds: [ids.otherStore] };
  const otherStore = await success(await get(false, ids.otherStore));
  assert.ok(!otherStore.orders.some(order => order.id === pickupId || order.id === deliveryId));
  console.log('PASS: valid and invalid JST schedules, cross-store denial and exact pickup order and confirmation replays');

  await db.query('update products set photo_url = $1 where id = $2', [cupPhoto, ids.noPhotoSku]);
  asStore();
  assert.equal((await success(await get())).catalog.find(product => product.productId === ids.noPhotoSku).photoUrl, cupPhoto);
  await db.query("update products set catalog_visibility = 'internal' where id = $1", [ids.noPhotoSku]);
  const unlisted = await success(await get());
  assert.ok(!unlisted.catalog.some(product => product.productId === ids.noPhotoSku));
  assert.ok(unlisted.orders.some(order => order.id === pickupId), 'An offer removal retains the store order history');
  asHeadquarters();
  const removed = await success(await get(true));
  assert.ok(!removed.products.some(product => product.productId === ids.noPhotoSku));
  const inactiveOffer = removed.catalog.find(product => product.productId === ids.noPhotoSku);
  assert.equal(inactiveOffer.active, false);
  assert.equal(inactiveOffer.photoUrl, null);
  console.log('PASS: revoked offer photo no longer leaves the eligible catalog, while existing orders remain');
} finally {
  await db.close();
}

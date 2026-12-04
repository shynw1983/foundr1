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
    create table os_audit_logs(id uuid primary key, actor_employee_id uuid, action text not null, target_type text,
      target_id text, metadata jsonb not null default '{}'::jsonb, created_at timestamptz not null default now());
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
  const changeMigration = readFileSync(new URL('db/migrations/20261119_hq_supply_order_changes.sql', root), 'utf8');
  await db.exec(changeMigration);
  await db.exec(changeMigration);
  const optionalReasonMigration = readFileSync(new URL('db/migrations/20261124_hq_supply_optional_headquarters_change_reason.sql', root), 'utf8');
  await db.exec(optionalReasonMigration);
  const manualMigration = readFileSync(new URL('db/migrations/20261123_hq_supply_manual_orders_delivery_times.sql', root), 'utf8');
  await db.exec(manualMigration);
  const correctionMigration = readFileSync(new URL('db/migrations/20261124_hq_supply_correct_handover_time.sql', root), 'utf8');
  await db.exec(correctionMigration);
  const invoiceGuard = readFileSync(new URL('db/migrations/20261204_hq_supply_invoice_receipt_guard.sql', root), 'utf8');
  await db.exec(invoiceGuard);
  await db.exec(invoiceGuard);
  const handoverMigration = readFileSync(new URL('db/migrations/20261204_hq_supply_manual_handover.sql', root), 'utf8');
  await db.exec(handoverMigration);
  await db.exec(handoverMigration);
  const policy = load('lib/store-supply-order-policy.ts');
  const data = load('lib/hq-supply-orders-data.ts');
  const { handleHqSupplyOrderApi } = load('lib/hq-supply-orders-api.ts', {
    './store-supply-order-policy': policy,
    './hq-supply-order-changes': load('lib/hq-supply-order-changes.ts'),
    './hq-supply-orders-data': data
  });

  const endpoint = 'https://example.test/api/hq-supply-orders';
  const get = (headquarters = false, storeId = ids.store, allDaily = false) => handleHqSupplyOrderApi(
    new Request(`${endpoint}?storeId=${storeId}${allDaily ? '&dailyScope=all' : ''}`), headquarters);
  const post = (headquarters, body, origin = 'https://example.test', dispatch) => handleHqSupplyOrderApi(new Request(endpoint, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeId: ids.store, expectedEmployeeId: session?.id, ...body })
  }), headquarters, true, dispatch);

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

  const id = number => `00000000-0000-4000-8001-${String(number).padStart(12, '0')}`;
  const scheduleDay = '2033-11-20';
  const createUrgentPickup = async (requestNumber, accept = true) => {
    asStore();
    const { id: orderId } = await success(await post(false, {
      action: 'order', requestId: id(requestNumber), fulfillmentMethod: 'pickup', preferredAt: `${scheduleDay}T10:00`,
      items: [{ productId: ids.externalSku, quantity: 3, unitPrice: 200, unit: '箱' }]
    }));
    const itemId = (await success(await get())).orders.find(order => order.id === orderId).items[0].id;
    if (accept) {
      asHeadquarters();
      await success(await post(true, { action: 'accept', orderId, expectedDate: null, scheduledAt: `${scheduleDay}T10:00`, items: [{ itemId, quantity: 3 }] }));
    }
    return { orderId, itemId };
  };
  const change = (order, requestNumber, accountedQuantity, batches, options = {}) => ({
    orderId: order.orderId, requestId: id(requestNumber), mode: 'amend', reason: '店舗からの連絡',
    expectedRevision: 0, expectedStatus: 'accepted', items: [{ itemId: order.itemId, accountedQuantity, batches }], ...options
  });
  // A phone order can be entered late, with actual Japan-local timestamps on either side of midnight.
  const manual = {
    action: 'manualOrder',
    storeId: ids.otherStore,
    requestId: id(500),
    fulfillmentMethod: 'pickup',
    orderedAt: '2025-01-31T23:45',
    scheduledAt: '2025-01-31T23:59',
    reason: '  電話で受注  ',
    items: [{ productId: ids.otherSku, quantity: 2, unitPrice: 999, unit: '本' }]
  };
  asStore();
  scope = { allStores: false, storeIds: [ids.otherStore] };
  await status(await post(false, manual), 403);
  asHeadquarters();
  scope = { allStores: false, storeIds: [ids.store] };
  await status(await post(true, manual), 403);
  asHeadquarters();
  await status(await post(true, { ...manual, orderedAt: '2999-01-01T00:00' }), 400);
  await status(await post(true, { ...manual, orderedAt: '2025-02-29T08:00' }), 400);
  await status(await post(true, { ...manual, items: [{ ...manual.items[0], unitPrice: 1000 }] }), 409);
  let manualNoticesScheduled = 0;
  const notifyManual = () => { manualNoticesScheduled++; };
  const { id: manualId } = await success(await post(true, manual, 'https://example.test', notifyManual));
  assert.equal((await success(await post(true, manual))).id, manualId);
  await status(await post(true, { ...manual, reason: '異なる電話注文' }), 409);
  const manualRecord = (await success(await get(true, ids.otherStore))).orders.find(order => order.id === manualId);
  assert.equal(manualRecord.status, 'accepted');
  assert.equal(new Date(manualRecord.createdAt).toISOString(), '2025-01-31T14:45:00.000Z');
  assert.equal(manualRecord.source, 'headquarters_manual');
  assert.equal(manualRecord.enteredByName, 'Headquarters');
  assert.equal(manualRecord.manualReason, '電話で受注');
  assert.ok(Date.parse(manualRecord.enteredAt) > Date.parse(manualRecord.createdAt));
  assert.deepEqual(manualRecord.items.map(item => [
    item.productId, item.requestedQuantity, item.acceptedQuantity, item.unitPrice, item.unit
  ]), [[ids.otherSku, 2, 2, 999, '本']]);
  assert.equal(manualNoticesScheduled, 0);
  const manualShip = { action: 'ship', storeId: ids.otherStore, itemId: manualRecord.items[0].id,
    quantity: 1, requestId: id(501), shippedAt: '2025-01-31T23:59' };
  await status(await post(true, { ...manualShip, shippedAt: '2999-01-01T00:00' }), 400);
  await status(await post(true, { ...manualShip, shippedAt: '2025-01-31T23:59:00Z' }), 400);
  const { id: manualDelivery } = await success(await post(true, manualShip));
  assert.equal((await success(await post(true, manualShip))).id, manualDelivery);
  await status(await post(true, { ...manualShip, shippedAt: '2025-01-31T23:58' }), 409);
  assert.equal((await success(await post(true, manual))).id, manualId, 'Replay survives a later handover');

  asStore();
  await status(await post(false, { action: 'receive', quantity: 1, deliveryId: manualDelivery, receivedAt: '2025-02-01T00:00' }), 409);
  scope = { allStores: false, storeIds: [ids.otherStore] };
  const storeRecord = (await success(await get(false, ids.otherStore))).orders.find(order => order.id === manualId);
  assert.equal(storeRecord.manualReason, null, 'HQ note stays in HQ view');
  assert.equal(new Date(storeRecord.items[0].deliveries[0].shippedAt).toISOString(), '2025-01-31T14:59:00.000Z');
  const manualReceive = { action: 'receive', storeId: ids.otherStore, quantity: 1,
    deliveryId: manualDelivery, receivedAt: '2025-02-01T00:00' };
  await status(await post(false, { ...manualReceive, receivedAt: '2025-01-31T23:58' }), 409);
  await success(await post(false, manualReceive));
  await success(await post(false, manualReceive));
  await status(await post(false, { ...manualReceive, receivedAt: '2025-02-01T00:01' }), 409);

  asHeadquarters();
  const manualOverview = await success(await get(true, ids.otherStore));
  assert.equal(manualOverview.dailyFulfillment.find(row => row.date === '2025-01-31').handedOverQuantity, 1);
  assert.equal(manualOverview.dailyFulfillment.find(row => row.date === '2025-02-01').receivedQuantity, 1);
  assert.equal(manualOverview.monthlyStats.find(row => row.month === '2025-01').products[0].requestedQuantity, 2);
  assert.equal(manualOverview.monthlyStats.find(row => row.month === '2025-02').products[0].receivedQuantity, 1);
  const { id: firstManualInvoice } = await success(await post(true, { action: 'invoice', storeId: ids.otherStore, month: '2025-02' }));
  const { id: lateManualDelivery } = await success(await post(true, { ...manualShip, requestId: id(502), shippedAt: '2025-02-02T09:00' }));
  assert.equal((await success(await post(true, { action: 'invoice', storeId: ids.otherStore, month: '2025-02' }))).id, firstManualInvoice,
    'A backdated shipment cannot change a closed invoice or prevent an idempotent retry');
  const lateBlock = await post(true, { action: 'invoice', storeId: ids.otherStore, month: '2025-03' });
  await status(lateBlock, 409);
  assert.match((await lateBlock.json()).error, /店舗の受領確認/);
  asStore();
  scope = { allStores: false, storeIds: [ids.otherStore] };
  await success(await post(false, { ...manualReceive, deliveryId: lateManualDelivery, receivedAt: '2025-02-02T09:10' }));
  asHeadquarters();
  assert.equal((await success(await post(true, { action: 'invoice', storeId: ids.otherStore, month: '2025-02' }))).id, firstManualInvoice);
  const { id: nextManualInvoice } = await success(await post(true, { action: 'invoice', storeId: ids.otherStore, month: '2025-03' }));
  const lateBilled = (await success(await get(true, ids.otherStore))).invoices;
  assert.deepEqual(lateBilled.find(invoice => invoice.id === firstManualInvoice).lines
    .map(line => new Date(line.receivedAt).toISOString()), ['2025-01-31T15:00:00.000Z']);
  assert.equal(lateBilled.find(invoice => invoice.id === nextManualInvoice).total, 999);
  assert.equal(new Date(lateBilled.find(invoice => invoice.id === nextManualInvoice).lines[0].receivedAt).toISOString(),
    '2025-02-02T00:10:00.000Z');
  console.log('PASS: scoped manual HQ orders, actual Japan-local handover and receipt, immutable retries and invoice carryover');

  const initialManualDelivery = manualOverview.orders.find(order => order.id === manualId).items[0].deliveries[0];
  const correction = { action: 'correctHandoverTime', storeId: ids.otherStore, deliveryId: initialManualDelivery.id,
    requestId: id(503), expectedShippedAt: initialManualDelivery.shippedAt, shippedAt: '2025-01-30T23:55' };
  asStore();
  scope = { allStores: false, storeIds: [ids.otherStore] };
  await status(await post(false, correction), 403);
  asHeadquarters();
  scope = { allStores: false, storeIds: [ids.store] };
  await status(await post(true, correction), 403);
  asHeadquarters();
  await status(await post(true, { ...correction, storeId: ids.store }), 409);
  await status(await post(true, { ...correction, shippedAt: '2999-01-01T11:00' }), 400);
  await status(await post(true, { ...correction, expectedShippedAt: '2025-01-31T14:59:00' }), 400);
  const impossible = await post(true, { ...correction, shippedAt: '2025-02-01T00:01' });
  await status(impossible, 409);
  assert.equal((await impossible.json()).error, '発送・引渡日時は店舗の受領日時以前を指定してください。');

  assert.equal((await success(await post(true, correction))).id, manualDelivery);
  assert.equal((await success(await post(true, correction))).id, manualDelivery);
  await status(await post(true, { ...correction, shippedAt: '2025-01-30T23:54' }), 409);
  await status(await post(true, { ...correction, requestId: id(504), shippedAt: '2025-01-29T23:55' }), 409);
  const corrected = await success(await get(true, ids.otherStore));
  assert.ok(!corrected.dailyFulfillment.some(row => row.date === '2025-01-31' && row.handedOverQuantity > 0));
  assert.equal(corrected.dailyFulfillment.find(row => row.date === '2025-01-30').handedOverQuantity, 1);
  assert.equal(corrected.dailyFulfillment.find(row => row.date === '2025-02-01').receivedQuantity, 1);
  assert.deepEqual(corrected.invoices, lateBilled);
  const correctedDelivery = corrected.orders.find(order => order.id === manualId).items[0].deliveries.find(d => d.id === manualDelivery);
  assert.equal(new Date(correctedDelivery.shippedAt).toISOString(), '2025-01-30T14:55:00.000Z');
  assert.equal(correctedDelivery.receivedAt, initialManualDelivery.receivedAt);
  assert.equal(correctedDelivery.quantity, initialManualDelivery.quantity);
  const audit = (await db.query('select actor_employee_id, target_id, metadata from os_audit_logs where action=$1',
    ['hq_supply.handover_time_corrected'])).rows;
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_employee_id, ids.headquarters);
  assert.equal(audit[0].target_id, manualDelivery);
  assert.equal(audit[0].metadata.previousShippedAt, initialManualDelivery.shippedAt);
  assert.equal(audit[0].metadata.shippedAt, correctedDelivery.shippedAt);

  assert.equal((await success(await post(true, manualShip))).id, manualDelivery, 'Replay of original handover still matches');
  await status(await post(true, { ...manualShip, shippedAt: correction.shippedAt }), 409);
  asStore();
  scope = { allStores: false, storeIds: [ids.otherStore] };
  assert.equal((await success(await post(false, manualReceive))).id, manualDelivery);
  const storeAfter = (await success(await get(false, ids.otherStore))).orders.find(order => order.id === manualId);
  assert.equal(storeAfter.items[0].deliveries.find(d => d.id === manualDelivery).shippedAt, correctedDelivery.shippedAt);
  // An explicit receipt could have inherited seconds from its original handover.
  // Replaying that minute must still match after the handover is moved earlier.
  const timedReceiptOrder = await createUrgentPickup(505);
  const { id: timedReceiptDelivery } = await success(await post(true, {
    action: 'ship', itemId: timedReceiptOrder.itemId, quantity: 1, requestId: id(506)
  }));
  await db.query("update hq_supply_deliveries set shipped_at='2025-04-02T00:00:42.123456Z' where id=$1", [timedReceiptDelivery]);
  asStore();
  const timedReceipt = { action: 'receive', deliveryId: timedReceiptDelivery, quantity: 1, receivedAt: '2025-04-02T09:00' };
  await success(await post(false, timedReceipt));
  const timed = (await success(await get())).orders.find(order => order.id === timedReceiptOrder.orderId).items[0].deliveries[0];
  assert.equal(timed.receivedAt, timed.shippedAt);
  asHeadquarters();
  await success(await post(true, { action: 'correctHandoverTime', deliveryId: timedReceiptDelivery,
    requestId: id(507), expectedShippedAt: timed.shippedAt, shippedAt: '2025-04-02T08:00' }));
  asStore();
  assert.equal((await success(await post(false, timedReceipt))).id, timedReceiptDelivery);
  const afterTimed = (await success(await get())).orders.find(order => order.id === timedReceiptOrder.orderId).items[0].deliveries[0];
  assert.equal(afterTimed.receivedAt, timed.receivedAt);
  console.log('PASS: correct billed delivery time, scoped audited retry, daily rebucketing and original ship and receipt replay');

  asHeadquarters();
  const { id: oneClickOrderId } = await success(await post(true, {
    ...manual, requestId: id(610), orderedAt: '2025-04-29T13:00', scheduledAt: '2025-04-30T23:55',
    items: [{ ...manual.items[0], quantity: 3 }]
  }));
  const oneClickItem = (await success(await get(true, ids.otherStore))).orders.find(order => order.id === oneClickOrderId).items[0];
  const oneClickShip = { ...manualShip, itemId: oneClickItem.id };
  const { id: aprilDelivery } = await success(await post(true, {
    ...oneClickShip, requestId: id(611), quantity: 2, shippedAt: '2025-05-01T00:00'
  }));
  await success(await post(true, {
    ...correction, deliveryId: aprilDelivery, requestId: id(612),
    expectedShippedAt: '2025-04-30T15:00:00Z', shippedAt: '2025-04-30T23:59'
  }));
  const { id: mayDelivery } = await success(await post(true, {
    ...oneClickShip, requestId: id(613), shippedAt: '2025-05-01T00:00'
  }));
  await db.query("update hq_supply_deliveries set shipped_at='2025-04-30T15:00:42.123456Z' where id=$1", [mayDelivery]);

  const aprilClose = { action: 'invoice', storeId: ids.otherStore, month: '2025-04' };
  const aprilBlocked = await post(true, aprilClose);
  await status(aprilBlocked, 409);
  assert.match((await aprilBlocked.json()).error, /店舗の受領確認/);
  await assert.rejects(db.query("select hq_supply_apply($1,$2,'invoice',$3::jsonb)", [ids.otherStore, ids.headquarters, { month: '2025-04' }]),
    /hq_supply_pending_receipts/, 'The legacy database writer enforces the same close rule');
  const confirmReceipt = { action: 'confirmReceipt', storeId: ids.otherStore, deliveryId: aprilDelivery };
  await status(await post(true, confirmReceipt), 403);
  asStore();
  await status(await post(false, confirmReceipt), 403);
  await status(await post(false, { ...confirmReceipt, storeId: ids.store }), 409);
  scope = { allStores: false, storeIds: [ids.otherStore] };
  await status(await post(false, { ...confirmReceipt, deliveryId: 'invalid' }), 400);
  await success(await post(false, { ...confirmReceipt, quantity: 0, receivedAt: '2025-05-10T12:00' }));
  const receiptFacts = (await db.query(`
    select received_at = shipped_at as same_time, received_quantity, received_by,
      received_recorded_at > received_at as recorded_later, received_recorded_at::text
    from hq_supply_deliveries where id = $1`, [aprilDelivery])).rows[0];
  assert.equal(receiptFacts.same_time, true);
  assert.equal(receiptFacts.received_quantity, 2);
  assert.equal(receiptFacts.received_by, ids.employee);
  assert.equal(receiptFacts.recorded_later, true);
  await success(await post(false, confirmReceipt));
  assert.equal((await db.query('select received_recorded_at::text from hq_supply_deliveries where id=$1',
    [aprilDelivery])).rows[0].received_recorded_at, receiptFacts.received_recorded_at);
  asHeadquarters();
  const mayClose = { ...aprilClose, month: '2025-05' };
  const partial = await post(true, mayClose);
  await status(partial, 409);
  assert.match((await partial.json()).error, /店舗の受領確認/);
  assert.equal((await db.query('select count(*)::int as n from hq_supply_invoices where store_id=$1 and billing_month >= $2',
    [ids.otherStore, '2025-04-01'])).rows[0].n, 0, 'A mixed confirmed/unconfirmed close leaves no partial invoice');
  await status(await post(true, { ...aprilClose, expectedAmount: -1 }), 400);
  const stalePreview = await post(true, { ...aprilClose, expectedAmount: 0 });
  await status(stalePreview, 409);
  assert.match((await stalePreview.json()).error, /請求対象額が変わりました/);
  const { id: aprilInvoice } = await success(await post(true, { ...aprilClose, expectedAmount: 2 * oneClickItem.unitPrice }));
  assert.equal((await success(await post(true, { ...aprilClose, expectedAmount: 0 }))).id, aprilInvoice,
    'A confirmed April close is retryable while the May handover remains pending');
  asStore();
  scope = { allStores: false, storeIds: [ids.otherStore] };
  await success(await post(false, { ...confirmReceipt, deliveryId: mayDelivery }));
  assert.equal((await db.query('select received_at = shipped_at as equal from hq_supply_deliveries where id=$1',
    [mayDelivery])).rows[0].equal, true, 'Preserve the exact handover time, including fractional seconds');
  asHeadquarters();
  const { id: mayInvoice } = await success(await post(true, { action: 'invoice', storeId: ids.otherStore, month: '2025-05' }));
  for (const [invoiceId, deliveryId] of [[aprilInvoice, aprilDelivery], [mayInvoice, mayDelivery]]) {
    const billed = (await db.query('select delivery_id from hq_supply_invoice_deliveries where invoice_id=$1', [invoiceId])).rows;
    assert.deepEqual(billed.map(line => line.delivery_id), [deliveryId]);
  }
  console.log('PASS: one-click receipt uses the current HQ handover quantity and exact time, keeps replays immutable, and bills by Japan month');
  const { id: juneId } = await success(await post(true, { ...manual, requestId: id(620), orderedAt: '2025-06-01T09:00',
    scheduledAt: '2025-06-02T10:00', items: [{ ...manual.items[0], quantity: 3 }] }));
  const juneItem = (await success(await get(true, ids.otherStore))).orders.find(o => o.id === juneId).items[0];
  const juneShip = { ...manualShip, itemId: juneItem.id, quantity: 1, shippedAt: '2025-06-02T10:00' };
  const zeroBatch = await success(await post(true, { ...juneShip, requestId: id(621) }));
  const waitingBatch = await success(await post(true, { ...juneShip, requestId: id(622) }));
  asStore();
  scope = { allStores: false, storeIds: [ids.otherStore] };
  await success(await post(false, { action: 'receive', storeId: ids.otherStore, deliveryId: zeroBatch.id,
    quantity: 0, receivedAt: '2025-06-02T10:00' }));
  asHeadquarters();
  await success(await post(true, { action: 'applyChange', storeId: ids.otherStore,
    ...change({ orderId: juneId, itemId: juneItem.id }, 623, 1, [], { mode: 'cancel' }) }));
  const juneClose = { ...aprilClose, month: '2025-06' };
  const closedWithPending = await post(true, juneClose);
  await status(closedWithPending, 409);
  assert.match((await closedWithPending.json()).error, /店舗の受領確認/, 'Cancelling a remainder cannot hide an outstanding handover');
  asStore();
  scope = { allStores: false, storeIds: [ids.otherStore] };
  await success(await post(false, { ...confirmReceipt, deliveryId: waitingBatch.id }));
  const otherOpen = await createUrgentPickup(624);
  asHeadquarters();
  await success(await post(true, { action: 'ship', itemId: otherOpen.itemId, requestId: id(625), quantity: 1, shippedAt: '2025-06-15T10:00' }));
  const june = await success(await post(true, { ...juneClose, expectedAmount: juneItem.unitPrice }));
  const juneLines = (await db.query('select delivery_id from hq_supply_invoice_deliveries where invoice_id=$1', [june.id])).rows;
  assert.deepEqual(juneLines, [{ delivery_id: waitingBatch.id }], 'Confirmed zero contributes no invoice line; another store cannot block this close');
  console.log('PASS: month-end receipt gate, cancelled remainders, zero receipts, cross-store isolation and stale invoice amount');
  {
  const outside = { action:'manualDelivery',storeId:ids.otherStore,requestId:id(710),fulfillmentMethod:'delivery',
    shippedAt:'2025-07-14T16:05',reason:'伝票 710',items:[{productId:ids.otherSku,quantity:3,unitPrice:manual.items[0].unitPrice,unit:'本'}] };
  // Read the current offer just as the editor does.
  const offer=(await success(await get(true,ids.otherStore))).catalog.find(p=>p.productId===ids.otherSku);
  outside.items[0].unitPrice=offer.unitPrice;
  asStore(); scope={allStores:false,storeIds:[ids.otherStore]};await status(await post(false,outside),403);
  asHeadquarters();scope={allStores:false,storeIds:[ids.store]};await status(await post(true,outside),403);
  asHeadquarters();await status(await post(true,{...outside,shippedAt:'2999-01-01T08:00'}),400);
  await status(await post(true,{...outside,items:[...outside.items,{...outside.items[0],productId:ids.sku}]}),409);
  assert.equal((await db.query('select count(*)::int as count from hq_supply_orders where request_id=$1',[outside.requestId])).rows[0].count,0);
  const recorded=await success(await post(true,outside));
  assert.equal((await success(await post(true,outside))).id,recorded.id);
  await status(await post(true,{...outside,shippedAt:'2025-07-15T16:05'}),409);
  await status(await post(true,{...manual,requestId:outside.requestId}),409);
  asStore(); scope={allStores:false,storeIds:[ids.otherStore]};
  const delivered=(await success(await get(false,ids.otherStore))).orders.find(row=>row.id===recorded.id);
  assert.equal(delivered.source,'headquarters_handover');
  assert.equal(delivered.items[0].deliveries.length,1);
  const batch=delivered.items[0].deliveries[0];
  assert.equal(new Date(batch.shippedAt).toISOString(),'2025-07-14T07:05:00.000Z');
  assert.equal(batch.quantity,3);assert.equal(batch.receivedAt,null);
  const closeJuly={action:'invoice',storeId:ids.otherStore,month:'2025-07'};
  asHeadquarters();await status(await post(true,closeJuly),409);
  asStore(); scope={allStores:false,storeIds:[ids.otherStore]};
  await success(await post(false,{action:'receive',storeId:ids.otherStore,deliveryId:batch.id,quantity:2,receivedAt:'2025-07-14T16:06'}));
  asHeadquarters();const july=await success(await post(true,{...closeJuly,expectedAmount:offer.unitPrice*2}));
  const statement=(await success(await get(true,ids.otherStore))).invoices.find(inv=>inv.id===july.id);
  assert.equal(statement.lines.length,1);assert.equal(statement.total,outside.items[0].unitPrice*2);
  assert.equal((await success(await post(true,outside))).id,recorded.id);
  console.log('PASS: atomic outside-system delivery, scoped replay, short receipt and month-end invoice');
  }

} finally {
  await db.close();
}

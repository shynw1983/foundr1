import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

// A real local PostgreSQL engine, isolated from DATABASE_URL. See docs/store-order-phone-alerts.md.
const require = createRequire(import.meta.url);
const { PGlite } = await import(process.env.PGLITE_MODULE || '/tmp/foundr1-order-push-test/node_modules/@electric-sql/pglite/dist/index.js');
const root = resolve(dirname(new URL(import.meta.url).pathname), '../..');
async function fixture() {
  const db = new PGlite();
  await db.exec(`
    create table employees(id uuid primary key, name text, role text, status text default 'active', session_version int default 1);
    create table stores(id uuid primary key, name text, status text default 'active', attendance_latitude float, attendance_longitude float);
    create table employee_sessions(id uuid primary key, employee_id uuid, session_version int default 1, revoked_at timestamptz,
      expires_at timestamptz default now()+interval '14 days', surface text default 'store', created_at timestamptz default now());
    create table employee_scopes(employee_id uuid, scope_type text, store_id uuid);
    create table store_customer_orders(id uuid primary key, store_id uuid, order_source text, status text, payment_status text default 'paid', created_at timestamptz default now(), customer_summary jsonb default '{}', pickup_code text default 'T123', amount numeric default 3605);
    create table order_production_tasks(id uuid default gen_random_uuid(), order_id uuid, status text default 'new');
    create table store_order_alert_events(id uuid primary key default gen_random_uuid(), order_id uuid references store_customer_orders(id), store_id uuid references stores(id), alert_phase text, due_at timestamptz, status text default 'pending', workflow_run_id text default '', attempt_count int default 0, acknowledged_at timestamptz, acknowledged_by uuid references employees(id), last_error text default '', created_at timestamptz default now(), updated_at timestamptz default now(), unique(order_id,alert_phase));
  `);
  await db.exec(readFileSync(resolve(root, 'db/migrations/20260915-store-order-push.sql'), 'utf8'));
  const ids = { employee: randomUUID(), store: randomUUID(), order: randomUUID(), session: randomUUID(), device: randomUUID() };
  await db.query("insert into employees(id,name,role) values ($1,'Test owner','owner')", [ids.employee]);
  await db.query("insert into stores(id,name,attendance_latitude,attendance_longitude) values ($1,'Test store',35.1,138.1)", [ids.store]);
  await db.query('insert into employee_sessions(id,employee_id) values ($1,$2)', [ids.session, ids.employee]);
  await db.query("insert into store_customer_orders(id,store_id,order_source,status) values ($1,$2,'rocket_now','preparing')", [ids.order, ids.store]);
  await db.query('insert into order_production_tasks(order_id) values ($1)', [ids.order]);
  await db.query('insert into store_order_push_preferences(employee_id,store_id,enabled) values ($1,$2,true)', [ids.employee, ids.store]);
  await db.query("insert into store_order_push_devices(id,employee_id,session_id,endpoint_hash,presence_token_hash,registration) values ($1,$2,$3,'test','secret','{\"token\":\"test-token\"}')", [ids.device, ids.employee, ids.session]);
  let currentSession = { id: ids.employee, role: 'owner', sessionId: ids.session, sessionVersion: 1 };
  let allowed = true, failSend = false;
  let beforeSql = async () => {};
  const sends = [], cache = new Map();
  const sql = async (parts, ...params) => {
    const query = parts.map((part, i) => part + (i < params.length ? `$${i + 1}` : '')).join('');
    await beforeSql(query);
    return (await db.query(query, params)).rows;
  };
  class TransportError extends Error {}
  const mocks = {
    'lib/db.ts': { sql },
    'lib/api-auth.ts': { requireOsSession: async () => currentSession, canAccessStore: async () => allowed },
    'lib/store-order-access.ts': { getStoreOrderAccess: async () => ({ allStores: allowed, storeIds: [], stores: [{ id: ids.store, name: 'Test store' }] }) },
    'lib/store-order-push-transport.ts': { getOrderPushConfig: () => ({ enabled: true, fcm: true }), OrderPushTransportError: TransportError,
      sendOrderPush: async (device, payload) => { if (failSend) throw new TransportError('FCM_SEND_503'); sends.push({ device, payload }); } }
  };
  function load(relative) {
    if (mocks[relative]) return mocks[relative];
    if (cache.has(relative)) return cache.get(relative);
    const exports = {}; cache.set(relative, exports);
    const source = ts.transpileModule(readFileSync(resolve(root, relative), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    runInNewContext(source, { exports, Date, Response, URL, console, process,
      require: (name) => name.startsWith('.') ? load(resolve(dirname(relative), name).slice(process.cwd().length + 1) + '.ts') : require(name) });
    return exports;
  }
  const service = load('lib/store-order-push.ts');
  const api = load('app/api/store/order-notifications/route.ts');
  const presenceApi = load('app/api/store/order-notifications/presence/route.ts');
  const alarmApi = load('app/api/store/order-notifications/alarm/route.ts');
  const preferenceApi = load('app/api/store/order-notifications/preference/route.ts');
  async function outside() {
    const [rule] = await service.getOrderPushRules(ids.employee);
    await db.query("insert into store_order_push_presence(device_id,store_id,rule_key,state,observed_at) values ($1,$2,$3,'outside',now()) on conflict(device_id,store_id) do update set state='outside',rule_key=excluded.rule_key", [ids.device, ids.store, rule.key]);
  }
  const post = (body) => api.POST(new Request('https://test.invalid/api/store/order-notifications', { method: 'POST', body: JSON.stringify(body) }));
  return { db, ids, service, api, presenceApi, alarmApi, preferenceApi, outside, sends, post, setAllowed: (value) => { allowed = value; }, setSession: (value) => { currentSession = value; }, setFail: (value) => { failSend = value; }, setBeforeSql: (callback) => { beforeSql = callback; } };
}

test('accepted preparing order with kitchen task creates exactly one alert; replay/history does not create another', async () => {
  const h = await fixture();
  try {
    const event = await h.service.ensureBridgeOrderPushEvent(h.ids.order, new Date()); assert.ok(event);
    assert.equal(await h.service.ensureBridgeOrderPushEvent(h.ids.order, new Date()), event);
    assert.equal(await h.service.ensureBridgeOrderPushEvent(h.ids.order, new Date(Date.now() - 300_000)), null);
    assert.equal((await h.db.query('select count(*)::int n from store_order_alert_events')).rows[0].n, 1);
  } finally { await h.db.close(); }
});

test('only outside devices receive; concurrent replays do not duplicate; acknowledgement preserves order status', async () => {
  const h = await fixture();
  try {
    const event = await h.service.ensureBridgeOrderPushEvent(h.ids.order, new Date());
    await h.service.dispatchBridgeOrderPush(event, 0); assert.equal(h.sends.length, 0);
    await h.outside();
    await Promise.all([h.service.dispatchBridgeOrderPush(event, 0), h.service.dispatchBridgeOrderPush(event, 0)]);
    assert.equal(h.sends.length, 1); assert.equal(h.sends[0].payload.orderId, h.ids.order);
    assert.equal((await h.post({ action: 'acknowledge', eventId: event })).status, 200);
    assert.equal((await h.service.dispatchBridgeOrderPush(event, 1)).stop, true); assert.equal(h.sends.length, 1);
    assert.equal((await h.db.query('select status from store_customer_orders')).rows[0].status, 'preparing');
  } finally { await h.db.close(); }
});

test('old rule, revoked login, changed scope, disabled recipient and inside presence suppress delivery', async () => {
  const h = await fixture();
  try {
    const event = await h.service.ensureBridgeOrderPushEvent(h.ids.order, new Date()); await h.outside();
    await h.db.exec('update store_order_push_preferences set rule_version=gen_random_uuid()');
    await h.service.dispatchBridgeOrderPush(event, 0); assert.equal(h.sends.length, 0); await h.outside();
    await h.db.exec('update employee_sessions set revoked_at=now()');
    await h.service.dispatchBridgeOrderPush(event, 0); assert.equal(h.sends.length, 0);
    await h.db.exec("update employee_sessions set revoked_at=null; update employees set role='store_terminal'");
    await h.service.dispatchBridgeOrderPush(event, 0); assert.equal(h.sends.length, 0);
    await h.db.exec("update employees set role='owner'; update store_order_push_preferences set enabled=false");
    await h.service.dispatchBridgeOrderPush(event, 0); assert.equal(h.sends.length, 0);
    await h.db.exec("update store_order_push_preferences set enabled=true; update store_order_push_presence set state='inside'");
    await h.service.dispatchBridgeOrderPush(event, 0); assert.equal(h.sends.length, 0);
  } finally { await h.db.close(); }
});

test('cancelled or started kitchen task stops reminders; failed delivery can retry without treating provider failure as success', async () => {
  const h = await fixture();
  try {
    const event = await h.service.ensureBridgeOrderPushEvent(h.ids.order, new Date()); await h.outside();
    h.setFail(true); await h.service.dispatchBridgeOrderPush(event, 0);
    assert.equal((await h.db.query('select status from store_order_push_deliveries')).rows[0].status, 'failed');
    h.setFail(false); await h.service.dispatchBridgeOrderPush(event, 0); assert.equal(h.sends.length, 1);
    await h.db.exec("update order_production_tasks set status='preparing'");
    assert.equal((await h.service.dispatchBridgeOrderPush(event, 1)).stop, true);
    assert.equal(await h.service.ensureBridgeOrderPushEvent(h.ids.order, new Date()), null);
    await h.db.exec("update order_production_tasks set status='new'; update store_customer_orders set status='cancelled'");
    assert.equal((await h.service.dispatchBridgeOrderPush(event, 2)).stop, true);
  } finally { await h.db.close(); }
});

test('API enforces login, store scope and configuration roles', async () => {
  const h = await fixture();
  try {
    const event = await h.service.ensureBridgeOrderPushEvent(h.ids.order, new Date());
    h.setAllowed(false); assert.equal((await h.post({ action: 'acknowledge', eventId: event })).status, 403);
    h.setSession({ id: h.ids.employee, role: 'store_terminal', sessionId: h.ids.session });
    assert.equal((await h.post({ action: 'save_rule' })).status, 403);
    h.setSession(null); assert.equal((await h.post({ action: 'test' })).status, 401);
    assert.equal((await h.presenceApi.POST(new Request('https://test.invalid/presence', { method: 'POST', body: '{}' }))).status, 401);
  } finally { await h.db.close(); }
});

test('device registration binds the login, presence ignores older updates and stores no GPS coordinates', async () => {
  const h = await fixture();
  try {
    const response = await h.post({ action: 'register', deviceId: h.ids.device, token: 'test-fcm-token-with-enough-characters', language: 'zh-Hans' });
    assert.equal(response.status, 200);
    const binding = await response.json(); assert.equal(binding.sessionId, h.ids.session); assert.equal(binding.rules.length, 1);
    const now = Date.now(), rule = binding.rules[0];
    const presenceRequest = (state, observedAt, secret = binding.presenceToken) => h.presenceApi.POST(new Request('https://test.invalid/presence', {
      method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify({ presence: [{ storeId: h.ids.store, ruleKey: rule.key, state, observedAt, latitude: 1, longitude: 2 }] })
    }));
    assert.equal((await presenceRequest('outside', now)).status, 200);
    await presenceRequest('inside', now - 1000);
    let row = (await h.db.query('select * from store_order_push_presence')).rows[0];
    assert.equal(row.state, 'outside'); assert.equal('latitude' in row, false); assert.equal('longitude' in row, false);
    await presenceRequest('inside', now + 1); row = (await h.db.query('select * from store_order_push_presence')).rows[0]; assert.equal(row.state, 'inside');
    await h.db.exec('update employee_sessions set revoked_at=now()');
    assert.equal((await presenceRequest('outside', now + 2)).status, 401);
  } finally { await h.db.close(); }
});

test('same Store install rebinds after logout without enrolling, reviving old presence, or changing delivery capability', async () => {
  const h = await fixture();
  try {
    const token = 'legacy-install-fcm-token-for-rebind';
    const manual = await h.post({ action: 'register', deviceId: h.ids.device, token, language: 'zh-Hans' });
    assert.equal(manual.status, 200);
    const oldBinding = await manual.json();
    const oldPresence = new Request('https://test.invalid/presence', {
      method: 'POST', headers: { authorization: `Bearer ${oldBinding.presenceToken}` }, body: JSON.stringify({ token, inventorySyncVersion: 1 })
    });
    assert.equal((await h.presenceApi.POST(oldPresence)).status, 200);
    await h.outside();
    const nextSession = randomUUID();
    await h.db.query("insert into employee_sessions(id,employee_id) values($1,$2)", [nextSession, h.ids.employee]);
    await h.db.query("update employee_sessions set revoked_at=now() where id=$1", [h.ids.session]);
    await h.db.exec("update store_order_push_preferences set enabled=false");
    h.setSession({ id: h.ids.employee, role: 'owner', sessionId: nextSession, sessionVersion: 1 });
    const request = { action: 'rebind', token, expectedSessionId: nextSession };
    const replies = await Promise.all([h.post(request), h.post(request)]);
    assert.equal(replies[0].status, 200);
    assert.equal(replies[1].status, 200);
    const [binding, replay] = await Promise.all(replies.map(response => response.json()));
    assert.equal(binding.sessionId, nextSession);
    assert.equal(binding.deviceId, h.ids.device);
    assert.equal(binding.presenceToken, replay.presenceToken);
    assert.notEqual(binding.presenceToken, oldBinding.presenceToken);
    assert.deepEqual(binding.rules, []);
    const [device] = (await h.db.query("select session_id::text, registration, language from store_order_push_devices")).rows;
    assert.equal(device.session_id, nextSession);
    assert.deepEqual(device.registration, { token, inventorySyncVersion: 1 });
    assert.equal(device.language, 'zh-Hans');
    assert.equal((await h.db.query("select count(*)::int as n from store_order_push_presence")).rows[0].n, 0);
    assert.equal((await h.presenceApi.POST(new Request('https://test.invalid/presence', { method: 'POST', headers: { authorization: `Bearer ${oldBinding.presenceToken}` } }))).status, 401);
    assert.equal((await h.presenceApi.POST(new Request('https://test.invalid/presence', { method: 'POST', headers: { authorization: `Bearer ${binding.presenceToken}` } }))).status, 200);
    assert.equal((await h.post({ ...request, expectedSessionId: h.ids.session })).status, 409);
    const confirm = (sessionId) => h.api.GET(new Request('https://test.invalid/api/store/order-notifications', {
      headers: { 'X-Foundr1-Push-Session': sessionId, 'X-Foundr1-Push-Device': binding.deviceId }
    }));
    assert.equal((await confirm(nextSession)).status, 204);
    assert.equal((await confirm(h.ids.session)).status, 409);
    assert.equal((await h.post({ action: 'disable_device', deviceId: binding.deviceId })).status, 200);
    assert.equal((await confirm(nextSession)).status, 403);
  } finally { await h.db.close(); }
});

test('automatic rebind rejects unknown, cross-account, disabled and out-of-scope devices and older sessions', async () => {
  const h = await fixture();
  try {
    const token = 'existing-store-fcm-token-shared-in-fixture';
    assert.equal((await h.post({ action: 'register', deviceId: h.ids.device, token })).status, 200);
    const nextSession = randomUUID(), otherEmployee = randomUUID(), otherSession = randomUUID();
    await h.db.query("insert into employees(id,name,role) values($1,'Other manager','manager')", [otherEmployee]);
    await h.db.query("insert into employee_sessions(id,employee_id) values($1,$2),($3,$4)", [nextSession, h.ids.employee, otherSession, otherEmployee]);
    h.setSession({ id: otherEmployee, role: 'manager', sessionId: otherSession, sessionVersion: 1 });
    assert.equal((await h.post({ action: 'rebind', token, expectedSessionId: otherSession })).status, 403);
    h.setSession({ id: h.ids.employee, role: 'owner', sessionId: nextSession, sessionVersion: 1 });
    const request = { action: 'rebind', token, expectedSessionId: nextSession };
    assert.equal((await h.post({ ...request, token: 'unrecognized-store-install-token' })).status, 403);
    assert.equal((await h.post({ ...request, deviceId: randomUUID() })).status, 403);
    await h.db.query("update employee_sessions set surface='os' where id=$1", [nextSession]);
    assert.equal((await h.post(request)).status, 403);
    await h.db.query("update employee_sessions set surface='store' where id=$1", [nextSession]);
    await h.db.query("update employees set role='store_owner' where id=$1", [h.ids.employee]);
    h.setSession({ id: h.ids.employee, role: 'store_owner', sessionId: nextSession, sessionVersion: 1 });
    assert.equal((await h.post(request)).status, 403);
    await h.db.query("insert into employee_scopes values($1,'store',$2)", [h.ids.employee, h.ids.store]);
    assert.equal((await h.post(request)).status, 200);
    h.setSession({ id: h.ids.employee, role: 'store_owner', sessionId: h.ids.session, sessionVersion: 1 });
    assert.equal((await h.post({ ...request, expectedSessionId: h.ids.session })).status, 403);
    h.setSession({ id: h.ids.employee, role: 'store_owner', sessionId: nextSession, sessionVersion: 1 });
    assert.equal((await h.post({ action: 'disable_device', deviceId: h.ids.device })).status, 200);
    assert.equal((await h.post(request)).status, 403);
    const [device] = (await h.db.query("select employee_id::text, session_id::text, revoked_at from store_order_push_devices")).rows;
    assert.equal(device.employee_id, h.ids.employee);
    assert.equal(device.session_id, nextSession);
    assert.ok(device.revoked_at);
  } finally { await h.db.close(); }
});

test('old native presence already in flight cannot alter a newer authenticated binding', { timeout: 5000 }, async () => {
  const h = await fixture();
  try {
    const endpointToken = 'registered-fcm-token-before-session-expired';
    const manual = await h.post({ action: 'register', deviceId: h.ids.device, token: endpointToken });
    assert.equal(manual.status, 200);
    const oldBinding = await manual.json();
    const rule = oldBinding.rules[0];
    let pauseReached, release;
    const paused = new Promise(resolve => { pauseReached = resolve; });
    const mayFinish = new Promise(resolve => { release = resolve; });
    h.setBeforeSql(async query => {
      if (!query.includes('saved_registration')) return;
      pauseReached();
      await mayFinish;
    });
    const inFlight = h.presenceApi.POST(new Request('https://test.invalid/presence', {
      method: 'POST', headers: { authorization: `Bearer ${oldBinding.presenceToken}` },
      body: JSON.stringify({ token: 'late-old-fcm-token-that-must-not-win', inventorySyncVersion: 1,
        presence: [{ storeId: rule.storeId, ruleKey: rule.key, state: 'outside', observedAt: Date.now() }] })
    }));
    await paused;
    try {
      await h.db.query('update employee_sessions set revoked_at=now() where id=$1', [h.ids.session]);
      const nextSession = randomUUID();
      await h.db.query('insert into employee_sessions(id,employee_id) values($1,$2)', [nextSession, h.ids.employee]);
      h.setSession({ id: h.ids.employee, role: 'owner', sessionId: nextSession, sessionVersion: 1 });
      assert.equal((await h.post({ action: 'rebind', token: endpointToken, expectedSessionId: nextSession })).status, 200);
    } finally { release(); }
    assert.equal((await inFlight).status, 401);
    assert.equal((await h.db.query("select registration->>'token' as token from store_order_push_devices")).rows[0].token, endpointToken);
    assert.equal((await h.db.query("select count(*)::int as n from store_order_push_presence")).rows[0].n, 0);
  } finally { await h.db.close(); }
});

test('stale order or absent kitchen task never generates an alert; settings validate return radius and coordinates', async () => {
  const h = await fixture();
  try {
    await h.db.exec("update store_customer_orders set created_at=now()-interval '1 day'");
    assert.equal(await h.service.ensureBridgeOrderPushEvent(h.ids.order, new Date()), null);
    await h.db.exec('update store_customer_orders set created_at=now(); delete from order_production_tasks');
    assert.equal(await h.service.ensureBridgeOrderPushEvent(h.ids.order, new Date()), null);
    const body = { action: 'save_rule', employeeId: h.ids.employee, storeId: h.ids.store, exitRadius: 500, enterRadius: 300, enabled: true };
    assert.equal((await h.post({ ...body, enterRadius: 600 })).status, 400);
    await h.db.exec('update stores set attendance_latitude=null');
    const missingLocation = await h.post(body); assert.equal(missingLocation.status, 400);
    assert.match((await missingLocation.json()).error, /打刻用の位置情報がありません/);
    assert.equal((await h.post({ ...body, enabled: false })).status, 200);
  } finally { await h.db.close(); }
});

test('saving a rule returns persisted values; readback lists enabled and disabled records without duplicates', async () => {
  const h = await fixture();
  try {
    await h.db.exec('delete from store_order_push_preferences');
    const body = { action: 'save_rule', employeeId: h.ids.employee, storeId: h.ids.store, enabled: true, exitRadius: 650, enterRadius: 250 };
    const response = await h.post(body); assert.equal(response.status, 200);
    const { preference } = await response.json();
    assert.equal(preference.employeeName, 'Test owner'); assert.equal(preference.storeName, 'Test store');
    assert.equal(preference.exitRadius, 650); assert.equal(preference.enterRadius, 250); assert.equal(preference.enabled, true);
    assert.ok(Number.isFinite(Date.parse(preference.updatedAt)));
    const get = () => h.api.GET(new Request('https://test.invalid/api/store/order-notifications')).then((r) => r.json());
    let data = await get(); assert.equal(data.preferences.length, 1); assert.equal(data.rules.length, 1);
    assert.equal(data.preferences[0].employeeName, preference.employeeName); assert.equal(data.preferences[0].updatedAt, preference.updatedAt);
    const disabled = await h.post({ ...body, enabled: false, enterRadius: 300 }); assert.equal(disabled.status, 200);
    assert.equal((await disabled.json()).preference.enabled, false);
    data = await get(); assert.equal(data.preferences.length, 1); assert.equal(data.preferences[0].enabled, false);
    assert.equal(data.preferences[0].enterRadius, 300); assert.equal(data.rules.length, 0);
    assert.equal((await h.db.query('select count(*)::int n from store_order_push_preferences')).rows[0].n, 1);
    assert.equal((await h.db.query('select status from store_customer_orders')).rows[0].status, 'preparing');
  } finally { await h.db.close(); }
});

test('saved rule listing and writes enforce manager ownership and store scope', async () => {
  const h = await fixture();
  try {
    const managerId = randomUUID();
    await h.db.query("insert into employees(id,name,role) values ($1,'Test manager','manager')", [managerId]);
    h.setSession({ id: managerId, role: 'manager', sessionId: h.ids.session });
    const body = { action: 'save_rule', employeeId: h.ids.employee, storeId: h.ids.store, enabled: true, exitRadius: 700, enterRadius: 300 };
    assert.equal((await h.post(body)).status, 400);
    let data = await (await h.api.GET(new Request('https://test.invalid/api/store/order-notifications'))).json();
    assert.equal(data.preferences.length, 0);
    assert.equal((await h.post({ ...body, employeeId: managerId })).status, 200);
    data = await (await h.api.GET(new Request('https://test.invalid/api/store/order-notifications'))).json();
    assert.equal(data.preferences.length, 1); assert.equal(data.preferences[0].employeeId, managerId);
    h.setAllowed(false);
    assert.equal((await h.post({ ...body, employeeId: managerId })).status, 403);
    data = await (await h.api.GET(new Request('https://test.invalid/api/store/order-notifications'))).json();
    assert.equal(data.preferences.length, 0);
  } finally { await h.db.close(); }
});

async function alarmFixture() {
  const h = await fixture();
  const registration = await h.post({ action: 'register', deviceId: h.ids.device, token: 'alarm-test-device-token-123456', language: 'zh-Hans' });
  const binding = await registration.json();
  await h.outside();
  const event = await h.service.ensureBridgeOrderPushEvent(h.ids.order, new Date());
  await h.service.dispatchBridgeOrderPush(event, 0);
  const request = (body, secret = binding.presenceToken) => h.alarmApi.POST(new Request('https://test.invalid/api/store/order-notifications/alarm', {
    method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(body)
  }));
  return { ...h, event, request };
}

test('continuous alarm remains active after FCM delivery window and acknowledgement changes only alert state', async () => {
  const h = await alarmFixture();
  try {
    await h.db.exec("update store_order_alert_events set due_at=now()-interval '30 minutes', status='cancelled'");
    const status = await h.request({ action: 'status', eventIds: [h.event] });
    assert.equal(status.status, 200); assert.deepEqual((await status.json()).activeIds, [h.event]);
    assert.equal((await h.request({ action: 'acknowledge', eventIds: [h.event] })).status, 200);
    assert.deepEqual((await (await h.request({ action: 'status', eventIds: [h.event] })).json()).activeIds, []);
    assert.equal((await h.db.query('select status from store_customer_orders')).rows[0].status, 'preparing');
    assert.equal((await h.db.query('select status from order_production_tasks')).rows[0].status, 'new');
    assert.equal((await h.request({ action: 'acknowledge', eventIds: [h.event] })).status, 200);
  } finally { await h.db.close(); }
});

test('continuous alarm stops for web acknowledgement, cancelled order, started kitchen task, return to store or changed rule', async () => {
  const h = await alarmFixture();
  const active = async () => (await (await h.request({ action: 'status', eventIds: [h.event] })).json()).activeIds;
  try {
    assert.deepEqual(await active(), [h.event]);
    await h.post({ action: 'acknowledge', eventId: h.event }); assert.deepEqual(await active(), []);
    await h.db.exec('update store_order_alert_events set acknowledged_at=null');
    await h.db.exec("update store_customer_orders set status='cancelled'"); assert.deepEqual(await active(), []);
    await h.db.exec("update store_customer_orders set status='preparing'; update order_production_tasks set status='preparing'"); assert.deepEqual(await active(), []);
    await h.db.exec("update order_production_tasks set status='new'; update store_order_push_presence set state='inside'"); assert.deepEqual(await active(), []);
    await h.outside(); assert.deepEqual(await active(), [h.event]);
    await h.db.exec('update store_order_push_preferences set rule_version=gen_random_uuid()'); assert.deepEqual(await active(), []);
  } finally { await h.db.close(); }
});

test('alarm device token cannot acknowledge another recipient, lost scope or revoked login; invalid payload fails closed', async () => {
  const h = await alarmFixture();
  try {
    assert.equal((await h.request({ action: 'status', eventIds: [h.event] }, 'invalid')).status, 401);
    assert.equal((await h.request({ action: 'acknowledge', eventIds: [h.event, randomUUID()] })).status, 403);
    assert.equal((await h.db.query('select acknowledged_at from store_order_alert_events')).rows[0].acknowledged_at, null);
    assert.equal((await h.request({ action: 'status', eventIds: ["not-a-uuid"] })).status, 400);
    assert.equal((await h.request({ action: 'status', eventIds: Array(51).fill(h.event) })).status, 400);
    await h.db.exec('delete from store_order_push_deliveries');
    assert.deepEqual((await (await h.request({ action: 'status', eventIds: [h.event] })).json()).activeIds, []);
    assert.equal((await h.request({ action: 'acknowledge', eventIds: [h.event] })).status, 403);
    await h.db.exec("update employees set role='store_terminal'");
    assert.equal((await h.request({ action: 'acknowledge', eventIds: [h.event] })).status, 403);
    await h.db.exec('update employee_sessions set revoked_at=now()');
    assert.equal((await h.request({ action: 'status', eventIds: [h.event] })).status, 401);
  } finally { await h.db.close(); }
});

const widgetGet = (h) => h.preferenceApi.GET(new Request('https://test.invalid/api/store/order-notifications/preference?storeId=' + h.ids.store));
const widgetSet = (h, body, origin) => h.preferenceApi.POST(new Request('https://test.invalid/api/store/order-notifications/preference',
  { method: 'POST', headers: origin ? { origin } : {}, body: JSON.stringify(body) }));

test('widget toggles only the viewer rule, preserves radii and invalidates old presence', async () => {
  const h = await fixture();
  try {
    const other = randomUUID();
    await h.db.query("insert into employees(id,name,role) values ($1,'Other user','owner')", [other]);
    await h.db.query("insert into store_order_push_preferences(employee_id,store_id,enabled,exit_radius_m,enter_radius_m) values ($1,$2,true,700,350)", [other,h.ids.store]);
    await h.outside();
    let view = await (await widgetGet(h)).json();
    assert.equal(view.canManage,true); assert.equal(view.preference.enabled,true); assert.equal(view.preference.storeId,h.ids.store);
    const before = { ...view.preference };
    let response = await widgetSet(h,{storeId:h.ids.store,enabled:false,expectedVersion:before.version});
    assert.equal(response.status,200);
    const saved = await response.json();
    assert.equal(saved.preference.enabled,false);
    assert.equal(saved.preference.exitRadius,before.exitRadius); assert.equal(saved.preference.enterRadius,before.enterRadius);
    assert.notEqual(saved.preference.version,before.version); assert.equal(saved.rules.length,0);
    assert.equal((await h.db.query('select enabled from store_order_push_preferences where employee_id=$1',[other])).rows[0].enabled,true);
    // A repeated tap cannot reverse or overwrite the successful write.
    assert.equal((await widgetSet(h,{storeId:h.ids.store,enabled:false,expectedVersion:before.version})).status,409);
    response = await widgetSet(h,{storeId:h.ids.store,enabled:true,expectedVersion:saved.preference.version});
    assert.equal(response.status,200);
    const reopened = await response.json();
    assert.equal(reopened.preference.enabled,true); assert.equal(reopened.rules.length,1);
    const presence = (await h.db.query('select rule_key from store_order_push_presence')).rows[0];
    assert.notEqual(presence.rule_key,reopened.rules[0].key);
  } finally { await h.db.close(); }
});

test('widget cannot change another account, forbidden stores, roles or cross-origin requests', async () => {
  const h = await fixture();
  try {
    const view = await (await widgetGet(h)).json();
    const body = {storeId:h.ids.store,enabled:false,expectedVersion:view.preference.version};
    assert.equal((await widgetSet(h,{...body,employeeId:randomUUID()})).status,400);
    assert.equal((await widgetSet(h,body,'https://untrusted.invalid')).status,403);
    h.setAllowed(false);
    assert.equal((await widgetGet(h)).status,403); assert.equal((await widgetSet(h,body)).status,403);
    h.setAllowed(true); h.setSession({id:h.ids.employee,role:'store_terminal',sessionId:h.ids.session});
    assert.equal((await (await widgetGet(h)).json()).canManage,false);
    assert.equal((await widgetSet(h,body)).status,403);
    h.setSession(null);
    assert.equal((await widgetGet(h)).status,401); assert.equal((await widgetSet(h,body)).status,401);
    assert.equal((await h.db.query('select enabled from store_order_push_preferences')).rows[0].enabled,true);
  } finally { await h.db.close(); }
});

test('widget refuses absent rules, missing coordinates and stale edits instead of inventing defaults', async () => {
  const h = await fixture();
  try {
    let view = await (await widgetGet(h)).json();
    const oldVersion = view.preference.version;
    await h.db.exec("update store_order_push_preferences set exit_radius_m=800,rule_version=gen_random_uuid()");
    assert.equal((await widgetSet(h,{storeId:h.ids.store,enabled:false,expectedVersion:oldVersion})).status,409);
    view = await (await widgetGet(h)).json();
    assert.equal(view.preference.exitRadius,800);
    let saved = await (await widgetSet(h,{storeId:h.ids.store,enabled:false,expectedVersion:view.preference.version})).json();
    await h.db.exec('update stores set attendance_latitude=null');
    assert.equal((await widgetSet(h,{storeId:h.ids.store,enabled:true,expectedVersion:saved.preference.version})).status,409);
    assert.equal((await h.db.query('select enabled from store_order_push_preferences')).rows[0].enabled,false);
    await h.db.exec('delete from store_order_push_preferences');
    assert.equal((await (await widgetGet(h)).json()).preference,null);
    assert.equal((await widgetSet(h,{storeId:h.ids.store,enabled:true,expectedVersion:saved.preference.version})).status,409);
    assert.equal((await h.db.query('select count(*)::int n from store_order_push_preferences')).rows[0].n,0);
  } finally { await h.db.close(); }
});

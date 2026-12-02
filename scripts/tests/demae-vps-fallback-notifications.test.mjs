import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {neon} from '@neondatabase/serverless';
import ts from 'typescript';
import {shimizuDemaeOrderSource as shimizu} from '../../lib/demae-order-only-references.ts';
import {rocketMenuOrderScope} from '../../lib/rocket-menu-order-plan.ts';
import {storeMenuPublicationScopeSql} from '../../lib/uber-store-publication.ts';

const {PGlite} = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const source = readFileSync(new URL('../../lib/bridge-menu-sync-notifications.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022},
}).outputText;

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create table menu_uber_sources (id uuid primary key, store_id uuid, brand_id uuid, uber_store_uuid text,
      enabled boolean, auto_publish boolean, revision integer, publish_config jsonb);
    create table local_bridge_commands (id uuid primary key, store_id uuid, platform text, command_type text,
      status text, payload jsonb, result jsonb, last_error text, attempts integer, claimed_at timestamptz,
      claimed_by_device_id uuid, created_at timestamptz, completed_at timestamptz);
    create table stores (id uuid primary key, name text, status text);
    create table employees (id uuid primary key, status text, role text, session_version integer);
    create table employee_scopes (employee_id uuid, scope_type text, store_id uuid);
    create table employee_sessions (id uuid primary key, employee_id uuid, revoked_at timestamptz,
      expires_at timestamptz, session_version integer);
    create table store_order_push_devices (id uuid primary key, employee_id uuid, session_id uuid,
      provider text, registration jsonb, revoked_at timestamptz);
  `);
  const neonSql = neon('postgres://fixture:fixture@localhost/fixture');
  const sql = (strings, ...values) => {
    const statement = neonSql(strings, ...values);
    statement.execute = async data => {
      const {query, params} = data.toParameterizedQuery();
      return (await db.query(query, params)).rows;
    };
    return statement;
  };
  const brandId = randomUUID(), captureId = randomUUID(), deviceId = randomUUID(), employeeId = randomUUID();
  const approval = {storeId:shimizu.storeId, approvedBy:employeeId, approvedAt:'2026-12-02T01:00:00Z',
    expectedCaptureId:captureId, queuedAt:'2026-12-02T01:01:00Z'};
  const review = {revision:84, token:randomUUID(), hash:'a'.repeat(64), storePublication:approval};
  const demae = {merchantId:shimizu.merchantId, menuPatternCode:shimizu.menuPatternCode,
    draftPatternCode:'0001', selectionPolicy:shimizu.selectionPolicy};
  const config = {rocket_now:{merchantId:rocketMenuOrderScope.merchantId}, demae_can:demae, removalReview:review};
  await db.query('insert into menu_uber_sources values ($1,$2,$3,$4,true,true,84,$5)',
    [shimizu.sourceId, shimizu.storeId, brandId, shimizu.uberStoreId, config]);
  await db.query("insert into stores values ($1,'Fixture store','active')", [shimizu.storeId]);
  await db.query("insert into employees values ($1,'active','owner',1)", [employeeId]);
  await db.query(`insert into local_bridge_commands (id,store_id,platform,command_type,status,payload,created_at,completed_at)
    values ($1,$2,'uber_eats','capture_menu_snapshot','succeeded',$3,now()-interval '2 minutes',now()-interval '2 minutes')`,
    [captureId, shimizu.storeId, {sourceId:shimizu.sourceId, authoritativeSource:true, expectedUberStoreUuid:shimizu.uberStoreId}]);
  const notifications = [];
  const dependencies = {
    'node:crypto':{createHash},
    './db':{sql},
    './bridge-manual-platform':{},
    './demae-menu-order-command':{tokyoDemaeOrderDeviceId:deviceId, demaeMenuOrderCommand:'fixture_demae_order',
      demaeMenuOrderSourceCurrentSql:() => sql`false`, sweepDemaeMenuOrderDeadlines:async () => 0},
    './demae-vps-execution':{isShimizuDemaeVpsFull:async storeId => storeId === shimizu.storeId,
      demaeVpsFullEnabledSql:storeId => sql`${storeId === shimizu.storeId}`},
    './store-order-push-transport':{sendOrderPush:async () => assert.fail('fixture has no registered push devices')},
    './uber-store-publication':{storeMenuPublicationScopeSql},
    './web-push':{createOsNotification:async input => {notifications.push(input); return {created:true};}},
  };
  const service = {};
  new Function('require', 'exports', compiled)(name => {
    assert.ok(Object.hasOwn(dependencies, name), `Unexpected fixture import ${name}`);
    return dependencies[name];
  }, service);
  const scoped = {storeId:shimizu.storeId, token:review.token, hash:review.hash,
    expectedCaptureId:captureId, queuedAt:approval.queuedAt};
  const failure = {demaeVpsFailure:{version:1, state:'confirmed_failed'}};
  return {
    db, captureId, scoped, notifications, service, employeeId,
    async job(patch = {}, {age = 60, result = failure, status = 'failed'} = {}) {
      const id = randomUUID();
      const payload = {...demae, sourceId:shimizu.sourceId, storeId:shimizu.storeId, brandId, platformKey:'demae_can',
        authoritativePublication:true, revision:84, storePublication:scoped, ...patch};
      await db.query(`insert into local_bridge_commands values ($1,$2,'demae_can','publish_menu_changes',$3,$4,$5,
        'demae_vps_confirmed_failed',1,now()-interval '1 minute',$6,now()-($7 * interval '1 second'),now())`,
        [id, shimizu.storeId, status, payload, result, deviceId, age]);
      return id;
    },
    notify: id => service.notifyDemaeVpsFallback(shimizu.storeId, id),
    async handled(id) {
      return (await db.query("select result ? 'demaeVpsFallbackHandledAt' as handled from local_bridge_commands where id=$1", [id])).rows[0].handled;
    },
  };
}

test('maintenance sends one fallback for the current scoped Demae preflight failure', async t => {
  const f = await fixture(t);
  const id = await f.job();
  assert.deepEqual(await f.service.maintainDemaeMenuOrderAttention(), {expired:0, scanned:1, failed:0});
  assert.equal(f.notifications.length, 1);
  assert.equal(f.notifications[0].employeeId, f.employeeId);
  assert.equal(f.notifications[0].href, '/os/menus#uber-menu-sync');
  assert.match(f.notifications[0].message, /确认未写入菜单变更/);
  assert.equal(await f.handled(id), true);
  await f.notify(id);
  assert.equal(f.notifications.length, 1);
});

test('ordinary fallback waits for the removal review to clear and cannot adopt a scoped receipt', async t => {
  const f = await fixture(t);
  const scoped = await f.job({}, {age:120});
  const ordinary = await f.job({storePublication:undefined});
  await f.notify(ordinary);
  assert.equal(f.notifications.length, 0);
  await f.db.exec("update menu_uber_sources set publish_config=publish_config-'removalReview'");
  await f.notify(ordinary);
  assert.equal(f.notifications.length, 1);
  assert.equal(await f.handled(ordinary), true);
  await f.db.query('delete from local_bridge_commands where id=$1', [ordinary]);
  await f.notify(scoped);
  assert.equal(f.notifications.length, 1);
  assert.equal(await f.handled(scoped), false);
});

test('fallback rejects mismatched scopes, unverified capture, stale or superseded failures, and write grants', async t => {
  const f = await fixture(t);
  const valid = await f.job({}, {age:180});
  const newer = await f.job({}, {age:150, status:'processing'});
  await f.notify(valid);
  await f.db.query('delete from local_bridge_commands where id=$1', [newer]);
  await f.db.query("update local_bridge_commands set status='processing' where id=$1", [f.captureId]);
  await f.notify(valid);
  await f.db.query("update local_bridge_commands set status='succeeded' where id=$1", [f.captureId]);
  const cases = [
    await f.job({storePublication:{...f.scoped, token:randomUUID()}}, {age:120}),
    await f.job({storePublication:{...f.scoped, storeId:randomUUID()}}, {age:90}),
    await f.job({revision:83}, {age:60}),
    await f.job({}, {age:30, result:{demaeVpsFailure:{version:1,state:'confirmed_failed'}, demaeVpsWriteGrantedAt:'present'}}),
  ];
  for (const id of cases.reverse()) {
    await f.notify(id);
    assert.equal(await f.handled(id), false);
    await f.db.query('delete from local_bridge_commands where id=$1', [id]);
  }
  assert.equal(f.notifications.length, 0);
  assert.equal(await f.handled(valid), false);
});

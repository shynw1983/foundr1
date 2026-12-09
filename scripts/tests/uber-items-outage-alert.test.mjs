import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');
const store = 'ed6c3b1f-e68a-4cbd-92e2-06a800eb7183';
const source = '87e2dfe2-a0a8-4a1a-b6ab-29d552e155ff';
const merchant = 'd6205da2-b809-531c-a7b2-d9cf505cf1c0';
const tokyo = 'aacb9146-27e3-45cc-a0f6-102a7d99fb28';
const itemsUrl = `https://merchants.ubereats.com/manager/menumaker/${merchant}/items`;
const inventory = { syncSource:'store', syncRunId:randomUUID(), isAvailable:false, targets:[{kind:'option',targetId:randomUUID()}] };
const capture = { authoritativeSource:true, sourceId:source, expectedUberStoreUuid:merchant };
const itemCode = 'uber_eats_page_load_failed';
const failure = { diagnostic:{ platform:'uber_eats', ok:false, loginRequired:false, error:itemCode, stage:'menu_load', url:itemsUrl, menuAnchorCount:0 } };
const outageAck = { storeId:store, deviceId:tokyo, isVps:true, platform:'uber_eats', commandType:'set_inventory_availability',
  attempts:1, payload:inventory, status:'failed', result:failure, error:`${itemCode}:menu_load:url=${itemsUrl}:anchors=0` };

const code = ts.transpileModule(readFileSync('lib/uber-items-outage-alert.ts','utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText;

function harness(db, options = {}) {
  const alerts = [];
  const notices = [];
  class Query {
    constructor(parts, args) { this.parts = parts; this.args = args; }
    text(values) {
      return this.parts.reduce((query, segment, i) => {
        if (!i) return segment;
        const value = this.args[i - 1];
        return query + (value instanceof Query ? value.text(values) : `$${values.push(value)}`) + segment;
      }, '');
    }
    then(resolve, reject) {
      const values = [];
      return db.query(this.text(values), values).then(result => result.rows).then(resolve, reject);
    }
  }
  const sql = (parts,...args) => new Query(parts,args);
  const exports = {};
  vm.runInNewContext(code,{ exports, Date, String, Boolean, require(module) {
    if (module === 'node:crypto') return { randomUUID };
    if (module === './db') return { sql };
    if (module === './demae-order-only-references') return { shimizuDemaeOrderSource:{storeId:store,sourceId:source,uberStoreId:merchant} };
    if (module === './demae-vps-execution') return { shimizuDemaeVpsDeviceId:tokyo };
    if (module === './notification-realtime') return { publishOsNotificationEvent:async id => notices.push(id) };
    if (module === './store-order-push-transport') return {
      getOrderPushConfig:() => ({enabled:true,fcm:true}),
      OrderPushTransportError:Error,
      sendOrderPush:async (device,payload) => {
        alerts.push({ device,payload });
        await options.onSend?.();
      },
    };
    throw Error(module);
  } });
  return { ...exports, sql, alerts, notices };
}

test('outage evidence is limited to the exact merchant items page, platform and executor', () => {
  const {uberItemsOutageAck: qualify} = harness();
  assert.equal(qualify(outageAck),'failed');
  for (const overrides of [{status:'processing'}, {storeId:randomUUID()}, {platform:'rocket_now'}, {platform:'demae_can'},
    {deviceId:randomUUID()}, {isVps:false}, {commandType:'audit_inventory'}, {payload:{...inventory,syncSource:'siri'}},
    {error:'uber_eats_login_required'}, {error:'generic timeout'}, {error:`not_${outageAck.error}`},
    {result:{diagnostic:{...failure.diagnostic,loginRequired:true}}},
    {result:{diagnostic:{...failure.diagnostic,url:itemsUrl.replace(merchant,randomUUID())}}},
    {result:{diagnostic:{...failure.diagnostic,menuAnchorCount:15}}}]) {
    assert.equal(qualify({...outageAck,...overrides}),undefined);
  }
  const code = 'uber_eats_page_unresponsive';
  const unresponsive = {...outageAck,error:`${code}:menu_load:url=unknown:anchors=0:CDP Runtime.evaluate timeout`,
    result:{diagnostic:{...failure.diagnostic,error:code,url:''}}};
  assert.equal(qualify(unresponsive),'failed');
  assert.equal(qualify({...outageAck,payload:{...inventory,manualRetryAt:'later'}}),'failed');
  const sourceRead = {...outageAck,commandType:'capture_menu_snapshot',payload:capture};
  assert.equal(qualify({...sourceRead,attempts:2}),undefined);
  assert.equal(qualify({...sourceRead,attempts:3}),'failed');
  const verified = {outcome:'captured',sourceImport:{},snapshot:{sourceCatalog:{storeUuid:merchant}}};
  assert.equal(qualify({...sourceRead,status:'succeeded',result:verified}),'verified');
  assert.equal(qualify({...outageAck,status:'succeeded',result:verified}),undefined);
  const stockResult = {outcome:'already_applied',matchedTargetCount:1,missingTargetCount:0,missingTargets:[]};
  assert.equal(qualify({...outageAck,status:'succeeded',result:stockResult}),'verified');
  assert.equal(qualify({...outageAck,status:'succeeded',result:{...stockResult,matchedTargetCount:0}}),undefined);
  assert.equal(qualify({...outageAck,status:'succeeded',result:{...stockResult,outcome:'not_applicable'}}),undefined);
  assert.equal(qualify({...sourceRead,status:'succeeded',result:{...verified,sourceImport:undefined}}),undefined);
  assert.equal(qualify({...sourceRead,status:'succeeded',result:{...verified,snapshot:{sourceCatalog:{storeUuid:randomUUID()}}}}),undefined);
});

test('first exhausted failure opens one incident until proof from the same VPS source, with durable recipient leases', async () => {
  const db = new PGlite();
  let providerRejected = true;
  const api = harness(db,{onSend:() => { if (providerRejected) throw Error('temporary provider failure'); }});
  try {
    await db.exec(`create table stores(id uuid primary key,status text,name text);
      create table menu_uber_sources(id uuid primary key,store_id uuid,enabled boolean,uber_store_uuid text);
      create table local_bridge_devices(id uuid primary key,store_id uuid,platform text,is_enabled boolean);
      create table local_bridge_execution_routes(store_id uuid,platform text,execution_enabled boolean,device_id uuid,probe_command_id uuid);
      create table local_bridge_commands(id uuid primary key,store_id uuid,platform text,command_type text,status text,
        claimed_by_device_id uuid,completed_at timestamptz,payload jsonb,result jsonb,attempts integer);
      create table employees(id uuid primary key,status text,role text,session_version int);
      create table employee_sessions(id uuid primary key,employee_id uuid,session_version int,revoked_at timestamptz,expires_at timestamptz);
      create table employee_scopes(employee_id uuid,scope_type text,store_id uuid);
      create table store_order_push_devices(id uuid primary key,employee_id uuid,session_id uuid,provider text,
        registration jsonb,language text,revoked_at timestamptz);
      create table os_notifications(recipient_employee_id uuid,notification_type text,title text,message text,href text,source_key text);
      create unique index os_notice_source on os_notifications(recipient_employee_id,source_key) where source_key<>'';`);
    const migration = readFileSync('db/migrations/20261018_inventory_sync_alert_deliveries.sql','utf8');
    await db.exec(migration);
    const probe = randomUUID();
    await api.sql`insert into stores values (${store},'active','清水店')`;
    await api.sql`insert into menu_uber_sources values (${source},${store},true,${merchant})`;
    await api.sql`insert into local_bridge_devices values (${tokyo},${store},'desktop_vps',true)`;
    await api.sql`insert into local_bridge_execution_routes values (${store},'uber_eats',true,${tokyo},${probe})`;
    await api.sql`insert into local_bridge_commands values (${probe},${store},'uber_eats','bridge_read_probe','succeeded',${tokyo},now(),
      ${JSON.stringify({deviceId:tokyo})}::jsonb,'{}',1)`;
    const owner = randomUUID();
    const register = async (employee,role,{scope,sessionVersion=1,version=1,revoked=false}={}) => {
      const session = randomUUID();
      await api.sql`insert into employees values (${employee},'active',${role},1)`;
      await api.sql`insert into employee_sessions values (${session},${employee},${sessionVersion},null,now()+interval '1 day')`;
      if (scope) await api.sql`insert into employee_scopes values (${employee},'store',${scope})`;
      await api.sql`insert into store_order_push_devices values (${randomUUID()},${employee},${session},'fcm',
        ${JSON.stringify({token:randomUUID(), inventorySyncVersion:version})}::jsonb,'zh-Hans',case when ${revoked} then now() end)`;
    };
    await register(owner,'owner');
    await register(randomUUID(),'store_owner',{scope:randomUUID()});
    await register(randomUUID(),'store_terminal',{scope:store});
    await register(randomUUID(),'store_owner',{scope:store,sessionVersion:0});
    await register(randomUUID(),'store_owner',{scope:store,version:0});
    await register(randomUUID(),'store_owner',{scope:store,revoked:true});
    const ack = async (kind,{attempt=3,type='set_inventory_availability',state='failed',id=randomUUID(),reuse=false}={}) => {
      const payload = type==='capture_menu_snapshot' ? capture : inventory;
      const progress = JSON.stringify({progress:{phase:'locating',attempt,maxAttempts:3}});
      if (reuse) await api.sql`update local_bridge_commands set status='processing',claimed_by_device_id=${tokyo},
        completed_at=null,result=${progress}::jsonb,attempts=${attempt} where id=${id}`;
      else await api.sql`insert into local_bridge_commands values (${id},${store},'uber_eats',${type},'processing',${tokyo},null,
        ${JSON.stringify(payload)}::jsonb,${progress}::jsonb,${attempt})`;
      const [row] = await api.sql`update local_bridge_commands set payload=${api.uberItemsOutageAckPayloadSql(kind)},status=${state},completed_at=now(),
        claimed_by_device_id=case when ${state}='succeeded' then claimed_by_device_id end where id=${id} returning payload`;
      return {id,payload:row.payload};
    };
    assert.equal((await ack('failed',{attempt:2})).payload.uberItemsOutageFailureAt,undefined);
    assert.equal((await api.notifyUberItemsOutage()).scanned,0);
    const first = await ack('failed');
    assert.ok(first.payload.uberItemsOutageFailureAt);
    const results = await Promise.all([api.notifyUberItemsOutage(),api.notifyUberItemsOutage()]);
    assert.equal(results.reduce((total,row)=>total+row.created,0),3);
    assert.equal(api.alerts.length,1);
    assert.equal(api.alerts[0].device.employeeId,owner);
    assert.equal(api.alerts[0].payload.type,'store_inventory_sync');
    assert.equal(api.alerts[0].payload.href,`/store/menu?syncAttention=1&storeId=${store}`);
    assert.equal(api.alerts[0].payload.eventId,first.id);
    assert.equal((await api.notifyUberItemsOutage()).created,0);
    assert.equal(api.alerts.length,1);

    await db.exec("update menu_inventory_sync_alert_deliveries set next_attempt_at=now()-interval '1 second'");
    providerRejected=false;
    assert.equal((await api.notifyUberItemsOutage()).delivered,1);
    await ack('failed');
    await api.sql`update local_bridge_commands set result='{}',status='pending',completed_at=null where id=${first.id}`;
    assert.equal((await api.notifyUberItemsOutage()).delivered,0);
    assert.equal(api.alerts.length,2);
    assert.equal(api.alerts[1].payload.deliveryKey,api.alerts[0].payload.deliveryKey);
    const originalDevice = api.alerts[0].device;
    const nextSession = randomUUID();
    await api.sql`insert into employee_sessions values (${nextSession},${owner},1,null,now()+interval '1 day')`;
    await api.sql`update store_order_push_devices set session_id=${nextSession},
      registration=${JSON.stringify({token:randomUUID(),inventorySyncVersion:1})}::jsonb where id=${originalDevice.id}`;
    assert.equal((await api.notifyUberItemsOutage()).delivered,0);
    assert.equal(api.alerts.length,2);

    const oldMarker = await ack('failed',{id:first.id,reuse:true});
    assert.equal(oldMarker.payload.uberItemsOutageFailureAt,first.payload.uberItemsOutageFailureAt);

    await ack('verified',{type:'capture_menu_snapshot',state:'succeeded'});
    assert.equal((await api.notifyUberItemsOutage()).scanned,0);
    const second=await ack('failed',{id:first.id,reuse:true});
    assert.notEqual(second.payload.uberItemsOutageFailureAt,first.payload.uberItemsOutageFailureAt);
    assert.equal((await api.notifyUberItemsOutage()).delivered,1);
    assert.equal(api.alerts.at(-1).payload.eventId,second.id);
    assert.notEqual(api.alerts.at(-1).payload.deliveryKey,api.alerts[0].payload.deliveryKey);
    await ack('verified',{state:'succeeded',id:first.id,reuse:true});
    assert.equal((await api.notifyUberItemsOutage()).scanned,0);

    await db.exec('update local_bridge_execution_routes set execution_enabled=false');
    assert.equal((await ack('failed')).payload.uberItemsOutageFailureAt,undefined);
    assert.equal((await api.notifyUberItemsOutage()).scanned,0);
  } finally { await db.close(); }
});

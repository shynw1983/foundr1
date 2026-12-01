// Actual reconciliation API and PostgreSQL persistence. All writes use PGlite.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPrintDocumentFixture } from './pos-print-document-fixture.mjs';

const f = await createPrintDocumentFixture(process.cwd());
const { db, ids, state, modules } = f;
const checks = [];
let events = 0;
let relayWakes = 0;
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const date = '2026-11-17';
const clone = value => JSON.parse(JSON.stringify(value));
const api = '/api/store/pos/reconciliation';
const schema = readFileSync('db/schema.sql', 'utf8');
const stripRefs = text => text.replace(/references\s+[\w.]+\s*\([^)]*\)(?:\s+on\s+delete\s+(?:cascade|set\s+null|restrict|no\s+action))?/gi, '');
const actor = role => ({ id: ids.employee, name: '加盟店オーナー', role, sessionId: uuid(8000), sessionVersion: 1 });
const correctionTable = 'pos_cash_session_corrections';

async function addTable(table) {
  const statement = schema.match(new RegExp(`create table if not exists ${table} \\([\\s\\S]*?\\n\\);`));
  assert.ok(statement, `Actual schema includes ${table}`);
  await db.exec(stripRefs(statement[0]));
}
modules['api-auth'] = {
  requireOsSession: async () => state.session,
  getSessionStoreScope: async session => ({
    allStores: ['owner','manager'].includes(session.role),
    storeIds: (await db.query("select store_id::text from employee_scopes where employee_id=$1 and scope_type='store'", [session.id])).rows.map(row => row.store_id)
  })
};
modules['order-realtime'].publishStoreOperationalEvent = async () => { events++; };
modules['store-relay-realtime'] = { publishStoreRelayWakeAfterResponse: () => { relayWakes++; } };
delete modules['store-order-access'];
modules['store-order-access'] = f.load('lib/store-order-access.ts');

const snapshots = async () => {
  const data = {};
  for (const table of ['pos_cash_sessions','pos_cash_movements','store_customer_orders','store_customer_order_items',correctionTable]) {
    data[table] = (await db.query(`select to_jsonb(t) as row from ${table} t order by t.id`)).rows.map(row => row.row);
  }
  return clone(data);
};
const route = () => f.load('app/api/store/pos/reconciliation/route.ts');
const post = patch => route().POST(f.request(api, {
  action:'correct_counted_cash', storeId:ids.store, sessionId:ids.register,
  previousCountedCashAmount:10000, countedCashAmount:11000, reason:' 数え直しで確認 ', businessDate:date,
  ...patch
}));
const payload = async (response, code=200) => {
  assert.equal(response.status,code,await response.clone().text());
  return response.json();
};
async function reject(patch, status, label) {
  const before = await snapshots(), beforeEvents = events;
  await payload(await post(patch),status);
  assert.deepEqual(await snapshots(),before,label);
  assert.equal(events,beforeEvents,label);
  checks.push(label);
}
async function currentRow(id=ids.register) {
  return clone((await db.query('select to_jsonb(t) as row from pos_cash_sessions t where id=$1',[id])).rows[0].row);
}
async function successful(patch, previous, next, label) {
  const before = await snapshots();
  const previousEvents = events;
  const body = await payload(await post(patch));
  assert.equal(body.ok,true);
  const after = await snapshots();
  const oldRow = before.pos_cash_sessions.find(row => row.id === (patch.sessionId ?? ids.register));
  const newRow = after.pos_cash_sessions.find(row => row.id === oldRow.id);
  assert.equal(newRow.counted_cash_amount,next);
  assert.equal(newRow.difference_amount,next-oldRow.expected_cash_amount);
  assert.deepEqual(newRow.counted_cash_breakdown,{});
  for (const field of Object.keys(oldRow)) {
    if (!['counted_cash_amount','counted_cash_breakdown','difference_amount','updated_at'].includes(field)) {
      assert.deepEqual(newRow[field],oldRow[field],label+': '+field);
    }
  }
  for (const table of ['pos_cash_movements','store_customer_orders','store_customer_order_items']) {
    assert.deepEqual(after[table],before[table],label+': '+table);
  }
  assert.equal(after[correctionTable].length,before[correctionTable].length+1,label);
  const audit = after[correctionTable].find(row => !before[correctionTable].some(old => old.id === row.id));
  assert.equal(audit.store_id,ids.store);assert.equal(audit.session_id,oldRow.id);
  assert.equal(audit.business_date,oldRow.business_date);
  assert.equal(audit.previous_counted_cash_amount,previous);assert.equal(audit.counted_cash_amount,next);
  assert.equal(audit.expected_cash_amount,oldRow.expected_cash_amount);
  assert.equal(audit.created_by,ids.employee);assert.equal(audit.created_by_name,'加盟店オーナー');
  assert.equal(audit.reason,(patch.reason ?? ' 数え直しで確認 ').trim());
  assert.deepEqual(audit.previous_counted_cash_breakdown,oldRow.counted_cash_breakdown);
  assert.equal(events,previousEvents+1,label);
  const readBack = await payload(await route().GET(f.request(`${api}?storeId=${ids.store}&date=${oldRow.business_date}`)));
  assert.equal(body.businessDate,oldRow.business_date,'response derives date from the locked target session');
  assert.equal(readBack.sessions.find(row => row.id === oldRow.id).countedCashAmount,next,label);
  assert.ok(readBack.cashSessionCorrections.some(row => row.id === audit.id),label);
  checks.push(label);
  return { body, audit };
}

try {
  await addTable('role_permissions');
  await addTable(correctionTable);
  await addTable('pos_pickup_counters');
  await db.query("update employees set role='store_owner',name='加盟店オーナー' where id=$1",[ids.employee]);
  await db.query("insert into employee_scopes(employee_id,scope_type,store_id) values($1,'store',$2)",[ids.employee,ids.store]);
  await db.query("insert into role_permissions(role,permission_key,is_enabled) values('store_owner','module.pos',true)");
  await db.query(`update pos_cash_sessions set status='closed',business_date=$1,opening_amount=10000,opening_note='元の開店メモ',
    expected_cash_amount=11000,counted_cash_amount=10000,counted_cash_breakdown='{"1000":10}',
    difference_amount=-1000,closing_note='現金回収',opened_at='2026-11-17T02:00:00Z',closed_at='2026-11-17T12:00:00Z',closed_by=$2 where id=$3`,
    [date,ids.employee,ids.register]);
  await db.query(`insert into pos_cash_movements(id,store_id,session_id,movement_type,amount,reason,created_by)
    values($1,$2,$3,'cash_out',2500,'売上回収',$4)`,[uuid(8101),ids.store,ids.register,ids.employee]);
  await db.query(`insert into store_customer_orders(id,store_id,pos_cash_session_id,pickup_code,pickup_date,pickup_time,status,payment_status,order_source,payment_provider,amount)
    values($1,$2,$3,'001',$4,'12:00','completed','paid','store_pos','cash',3500)`,[uuid(8102),ids.store,ids.register,date]);
  await db.query(`insert into store_customer_order_items(id,order_id,item_name,quantity,amount) values($1,$2,'麻辣湯',1,3500)`,[uuid(8103),uuid(8102)]);
  await db.query(`insert into pos_cash_sessions(id,store_id,business_date,status,opening_amount,expected_cash_amount,counted_cash_amount,
    opening_note,opened_at,closed_at,closed_by) values($1,$2,'2026-11-18','closed',10000,10000,10000,'既存の翌日開店記録',
    '2026-11-18T02:00:00Z','2026-11-18T03:00:00Z',$3)`,[uuid(8110),ids.store,ids.employee]);
  state.session=actor('store_owner');

  const firstRead = await payload(await route().GET(f.request(`${api}?storeId=${ids.store}&date=${date}`)));
  assert.equal(firstRead.access.canCorrectCashSession,true);
  assert.equal(firstRead.access.canManageCashReconciliation,false);
  checks.push('franchise GET exposes correction and withholds HQ administration');

  await successful({},10000,11000,'franchise correction updates actual and difference, retains immutable financial/operational records, and audits prior breakdown');
  const later = await currentRow(uuid(8110));assert.equal(later.opening_amount,10000);assert.equal(later.opening_note,'既存の翌日開店記録');
  await successful({previousCountedCashAmount:11000,countedCashAmount:12000,reason:'  再確認  '},11000,12000,'second correction records an unbroken before/after chain');
  await reject({previousCountedCashAmount:10000,countedCashAmount:13000},409,'stale client amount is rejected without changes');
  await reject({previousCountedCashAmount:12000,countedCashAmount:12000},400,'identical amount is a rejected no-op');
  await reject({previousCountedCashAmount:12000,countedCashAmount:13000,reason:' \n '},400,'blank correction reason is rejected');
  await reject({previousCountedCashAmount:12000,countedCashAmount:13000,reason:'長'.repeat(501)},400,'reason over 500 characters is rejected');
  for (const [value,label] of [[-1,'negative'],[1.25,'fraction'],['13000','numeric string'],[null,'null'],[100000000,'oversize']]) {
    await reject({previousCountedCashAmount:12000,countedCashAmount:value},400,'strict counted amount rejects '+label);
  }
  await reject({previousCountedCashAmount:undefined,countedCashAmount:13000},400,'missing previous amount is rejected');
  await reject({previousCountedCashAmount:'12000',countedCashAmount:13000},400,'numeric-string previous amount is rejected');
  await reject({sessionId:'bad-id'},400,'malformed session ID is rejected');
  await reject({storeId:ids.other},403,'cross-store request is denied');
  await db.query(`insert into pos_cash_sessions(id,store_id,business_date,status,counted_cash_amount)
    values($1,$2,'2026-11-17','closed',10000)`,[uuid(8120),ids.other]);
  await reject({sessionId:uuid(8120)},404,'other-store session cannot be corrected under own-store request');
  await reject({sessionId:uuid(8121)},404,'missing session is rejected');

  for(const role of ['store_manager','store_terminal','staff']) {
    state.session=actor(role);
    await reject({},403,'role '+role+' cannot correct closed cash');
    const view=await payload(await route().GET(f.request(`${api}?storeId=${ids.store}&date=${date}`)));
    assert.equal(view.access.canCorrectCashSession,false);
    assert.deepEqual(view.cashSessionCorrections,[]);
  }
  state.session=null;await reject({},401,'anonymous request is denied');
  state.session=actor('store_owner');

  // Fresh permission check must ignore the grant cached by the earlier GET.
  await db.query("update role_permissions set is_enabled=false where role='store_owner' and permission_key='module.pos'");
  await reject({previousCountedCashAmount:12000,countedCashAmount:13000},403,'revoked POS grant cannot use a cached earlier grant');
  await db.query("update role_permissions set is_enabled=true where role='store_owner' and permission_key='module.pos'");

  for(const action of ['delete_movement','delete_session','clear_date','recalculate','refund_order']) {
    await reject({action,movementId:uuid(8101),orderId:uuid(8102)},403,'franchise cannot invoke HQ '+action);
  }
  await db.query("update pos_cash_sessions set status='open' where id=$1",[ids.register]);
  await reject({previousCountedCashAmount:12000,countedCashAmount:13000},409,'open sessions are not corrected');
  await db.query("update pos_cash_sessions set status='closed' where id=$1",[ids.register]);
  await successful({previousCountedCashAmount:12000,countedCashAmount:0,reason:'ゼロを実数確認'},12000,0,'zero yen counted value is valid');

  await db.query(`insert into pos_cash_sessions(id,store_id,business_date,status,opening_amount,expected_cash_amount,counted_cash_amount,closed_at)
    values($1,$2,'2025-01-01','closed',100,200,null,'2025-01-01T12:00:00Z')`,[uuid(8130),ids.store]);
  await successful({sessionId:uuid(8130),previousCountedCashAmount:null,countedCashAmount:0},null,0,'old closed session with null prior count can be corrected at zero');
  await db.query('update pos_cash_sessions set counted_cash_amount=2000000000 where id=$1',[uuid(8130)]);
  await successful({sessionId:uuid(8130),previousCountedCashAmount:2000000000,countedCashAmount:100},2000000000,100,
    'legacy large prior integer can be corrected within the new amount limit');

  // PostgreSQL trigger deliberately fails the audit write. The counted amount
  // update must roll back with it rather than leave an unaudited correction.
  await db.exec(`create function reject_test_cash_audit() returns trigger language plpgsql as $$ begin raise exception 'forced isolated audit failure'; end $$;
    create trigger reject_test_cash_audit before insert on ${correctionTable} for each row execute function reject_test_cash_audit();`);
  const atomicBefore = await snapshots(), atomicEvents=events;
  try {
    const response=await post({previousCountedCashAmount:0,countedCashAmount:9000});
    assert.ok(response.status>=500,'injected audit error must fail request');
  } catch(error) {
    assert.match(String(error),/forced isolated audit failure/);
  }
  assert.deepEqual(await snapshots(),atomicBefore);assert.equal(events,atomicEvents);
  await db.exec(`drop trigger reject_test_cash_audit on ${correctionTable}; drop function reject_test_cash_audit();`);
  checks.push('failed audit transaction rolls back counted amount and audit atomically');

  // Two requests with the same observed amount cannot both record a correction.
  const competing = await Promise.all([
    post({previousCountedCashAmount:0,countedCashAmount:9000}),
    post({previousCountedCashAmount:0,countedCashAmount:9500})
  ]);
  assert.deepEqual(competing.map(r=>r.status).sort(),[200,409]);
  checks.push('simultaneous corrections accept one winner and reject stale challenger');
  assert.deepEqual(await currentRow(uuid(8110)),later,'already-recorded later opening remains unchanged');
  assert.equal(relayWakes,0,'count correction must not wake hardware');

  // The matching session date controls the response even when the caller omits
  // a report date or is looking at a different day.
  const lastCount=(await currentRow()).counted_cash_amount;
  await successful({previousCountedCashAmount:lastCount,countedCashAmount:8000,businessDate:undefined},lastCount,8000,
    'date-less old correction returns the target business day');
  await successful({previousCountedCashAmount:8000,countedCashAmount:8500,businessDate:'1999-01-01'},8000,8500,
    'mismatched client report date cannot steer correction response');
  for(const [role,before,after] of [['owner',8500,8600],['manager',8600,8700]]) {
    state.session=actor(role);
    await successful({previousCountedCashAmount:before,countedCashAmount:after},before,after,'HQ '+role+' retains correction access');
  }
  state.session=actor('store_owner');

  // Prior cash-close correction changes the next handover comparison, while
  // preserving the already recorded opening amount in that historical session.
  await successful({sessionId:uuid(8110),previousCountedCashAmount:10000,countedCashAmount:13500},10000,13500,
    'latest close correction becomes the authoritative next opening comparison');
  const handover=await payload(await route().GET(f.request(`${api}?storeId=${ids.store}&date=2026-11-18`)));
  assert.equal(handover.previousClosedSession.id,uuid(8110));
  assert.equal(handover.previousClosedSession.countedCashAmount,13500);
  const openingBefore=await snapshots();
  const wrongOpening=await route().POST(f.request(api,{action:'open',storeId:ids.store,openingAmount:10000}));
  await payload(wrongOpening,400);assert.deepEqual(await snapshots(),openingBefore);
  const opening=await payload(await route().POST(f.request(api,{action:'open',storeId:ids.store,openingAmount:13500})));
  assert.equal(opening.activeSession.openingAmount,13500);
  assert.equal(opening.activeSession.expectedCashAmount,13500);
  assert.equal(relayWakes,1);
  checks.push('handover uses corrected latest close and opening still validates the actual amount');
  const checkout=await payload(await f.postCheckout({offlineClientOrderId:uuid(8190)}));
  assert.ok(checkout.orderId);
  const paid=(await db.query('select amount,pos_cash_session_id from store_customer_orders where id=$1',[checkout.orderId])).rows[0];
  assert.equal(paid.pos_cash_session_id,opening.activeSession.id);
  const ongoing=await payload(await route().GET(f.request(`${api}?storeId=${ids.store}`)));
  assert.equal(ongoing.activeSession.expectedCashAmount,13500+paid.amount);
  checks.push('normal opening and real checkout still record against the new active cash session');

  const migration=readFileSync('db/migrations/20261118_pos_cash_session_corrections.sql','utf8');
  const preserved=await snapshots();
  await db.exec(migration);await db.exec(migration);
  assert.deepEqual(await snapshots(),preserved);
  checks.push('additive correction migration can rerun without changing preexisting audit or business data');
  assert.equal(state.externalCalls,0);
  console.log(JSON.stringify({passed:true,checks,productionWrites:0,externalCalls:0}));
} finally { await db.close(); }

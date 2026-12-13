import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
const fixtureUuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// Isolated PostgreSQL harness for the reservation flow. Never imports production lib/db,
// reads DATABASE_URL, or performs external HTTP/native calls.
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

async function createMaamaaFixture(source) {
  source = resolve(source);
  const require = createRequire(resolve(source, 'package.json'));
  const ts = require('typescript');
  let pgliteModule;
  try { pgliteModule = require.resolve('@electric-sql/pglite'); }
  catch { pgliteModule = process.env.FOUNDR1_PGLITE_MODULE; }
  assert.ok(pgliteModule, 'Install @electric-sql/pglite or set FOUNDR1_PGLITE_MODULE to its absolute entry path');
  const { PGlite } = await import(pathToFileURL(pgliteModule).href);
  const db = new PGlite();
  const uuid = fixtureUuid;
  const ids = { store: uuid(1), other: uuid(2), brand: uuid(3), employee: uuid(4), menu: uuid(5), register: uuid(6), employee2: uuid(7), optionGroup: uuid(8), option: uuid(9), station: uuid(10), device: uuid(11) };
  const state = { session: { id: ids.employee, name: 'Tester', role: 'store_manager', sessionId: uuid(20) }, failPattern: null, errors: [], externalCalls: 0 };
  const stripRefs = text => text.replace(/references\s+[\w.]+\s*\([^)]*\)(?:\s+on\s+delete\s+(?:cascade|set\s+null|restrict|no\s+action))?/gi, '');
  const schema = readFileSync(resolve(source, 'db/schema.sql'), 'utf8');
  const tables = ['stores','store_tables','employees','brands','store_brands','store_customer_orders','store_customer_order_items',
    'menu_catalog_items','menu_option_groups','menu_options','menu_store_settings','menu_option_store_settings',
    'member_coupons','member_accounts','menu_categories','menu_catalog_item_option_groups','menu_uber_sources',
    'menu_platform_availability_settings','store_operations','store_temporary_closures','store_order_shortage_actions'];
  for (const table of tables) {
    const create = schema.match(new RegExp(`create table if not exists ${table} \\([\\s\\S]*?\\n\\);`));
    assert.ok(create, table); await db.exec(stripRefs(create[0]).replace(/encode\(gen_random_bytes\(24\), 'hex'\)/g, 'gen_random_uuid()::text'));
    for (const alter of schema.matchAll(new RegExp(`alter table ${table} add column[^;]*;`, 'g'))) if (!/pickup_code|preparation_note|order_item_id|handed_off_at/.test(alter[0])) await db.exec(stripRefs(alter[0]));
  }
  await db.exec(`insert into stores(id,name) values('${ids.store}','清水 isolated test'),('${ids.other}','Other');
    insert into employees(id,name,role) values('${ids.employee}','Tester','store_manager'),('${ids.employee2}','Another terminal','store_terminal');
    insert into brands(id,name,brand_type) values('${ids.brand}','まぁ麻','restaurant');
    insert into store_brands(store_id,brand_id,pos_pricing_mode,pos_weight_unit_price) values('${ids.store}','${ids.brand}','fixed',4);
    insert into menu_catalog_items(id,brand_id,name,item_kind,base_price) values('${ids.menu}','${ids.brand}','原メニュー 麻辣湯','buildable_product',815);
    insert into menu_option_groups(id,brand_id,menu_catalog_item_id,group_key,name,selection_type) values('${ids.optionGroup}','${ids.brand}','${ids.menu}','soup','原スープ','single');
    insert into menu_options(id,option_group_id,option_key,name,price_delta) values('${ids.option}','${ids.optionGroup}','original','原麻辣味',0);`);
  async function execute(statement, connection) {
    if (state.failPattern && state.failPattern.test(statement.text)) throw new Error('fixture persistence failure');
    return (await connection.query(statement.text, statement.values)).rows;
  }
  function sql(parts, ...values) {
    let text = '', bound = [];
    for (let i = 0; i < parts.length; i++) {
      text += parts[i]; if (i >= values.length) continue;
      const value = values[i];
      if (value && typeof value === 'object' && value.__fixtureUnsafe) text += value.text;
      else { bound.push(value); text += `$${bound.length}`; }
    }
    return { text, values: bound, then(resolve, reject) { return execute(this, db).then(resolve, reject); } };
  }
  sql.query = (text, values = []) => ({ text, values, then(resolve, reject) { return execute(this, db).then(resolve, reject); } });
  sql.unsafe = text => ({ __fixtureUnsafe: true, text });
  sql.transaction = statements => db.transaction(async connection => {
    const results = [];
    for (const statement of statements) results.push(await execute(statement, connection));
    return results;
  });
  const modules = {};
  const loaded = new Map();
  const contextConsole = { ...console, error: (...args) => state.errors.push(args.map(String).join(' ')) };
  function load(path) {
    const absolute = resolve(source, path);
    if (loaded.has(absolute)) return loaded.get(absolute);
    const exports = {}; loaded.set(absolute, exports);
    const code = ts.transpileModule(readFileSync(absolute, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    runInNewContext(code, { exports, Request, Response, URL, Buffer, AbortSignal, fetch: (...args) => { if (!state.testFetch) throw Error('No external HTTP'); return state.testFetch(...args); }, structuredClone, performance, console: contextConsole, Error, Date, setTimeout, clearTimeout, process: { env: { NODE_ENV: 'test',CRON_SECRET:'fixture' } }, require: name => {
      if (name === 'node:crypto' || name === 'node:async_hooks') return require(name);
      if (name === 'next/server') return { after() {} };
      if (name === 'server-only') return {};
      const key = name.split('/').at(-1);
      if (key === 'db') return { sql };
      if (modules[key]) return modules[key];
      if (name.startsWith('.')) return load(resolve(dirname(absolute), name) + (name.endsWith('.ts') ? '' : '.ts'));
      throw new Error(`Missing test dependency ${name} in ${path}`);
    } }, { filename: absolute });
    return exports;
  }
  modules.loyalty = { reconcilePosRefundLoyalty: async () => null, isMemberExchangeCoupon: () => false, resolveMemberForOrder: async () => null, awardLoyaltyForPaidOrder: async () => null, reverseLoyaltyForRefundedOrder: async () => null, reverseLoyaltyForRefundedOrderItem: async () => null };
  modules['order-realtime'] = { publishCustomerOrderEvent: async () => {} };
  modules['sales-orders'] = { syncWebReservationToSalesOrder: async () => {} };
  modules['inventory-order-usage'] = { markInventoryOrderReady: async () => {}, safeSyncInventoryOrderUsage: async () => {} };
  return {db, modules, ids, state, load};
}

test("Maamaa reservation: catalog, kitchen, payment recovery, coupon and capacity", async t => {
  const f = await createMaamaaFixture(process.cwd());
  const { db, modules, ids, state, load } = f;
  t.after(()=>db.close());
  const events=[], tasks=[], refunds=[], sessions=[];
  const coupon=fixtureUuid(707);
  const paymentAccount={id:fixtureUuid(708),storeId:ids.store,secretKey:"test",webhookSecret:"test",paymentTypes:[]};
  Object.assign(modules,{
    crypto,
    "store-payment-accounts":{getActiveStorePaymentAccount:async()=>paymentAccount,getStorePaymentAccountById:async()=>paymentAccount},
    "order-realtime":{publishCustomerOrderEvent:async(event,order)=>events.push([event,order.id])},
    "store-order-alert-scheduler":{scheduleStoreOrderPreparationReminder:async()=>{}},
    "store-order-alert-events":{cancelPendingStoreOrderAlerts:async()=>{}},
    "order-production":{ensureProductionTasksForOrder:async id=>tasks.push(id)}
  });
  delete modules["store-staff-presence"];
  delete modules["store-reservation-windows"];
  modules["customer-orders"]=load("lib/customer-orders.ts");
  const {createCustomerOrder,findCustomerOrderById,cancelMaamaaOrder}=modules["customer-orders"];
  const {handleKomojuWebhook}=load("lib/komoju-webhooks.ts");
  const {availableMaamaaWindows,expireMaamaaHolds}=load("lib/maamaa-slots.ts");
  state.testFetch=async (url,opts)=>{
    const payload=JSON.parse(opts.body);
    if (url.endsWith("/refund")) {
      refunds.push(payload.amount);
      return Response.json({id:"refund-id"});
    }
    assert.ok(url.endsWith("/sessions"));
    sessions.push(payload);
    return Response.json({id:"test-session",session_url:"https://fixture.invalid"});
  };
  const day="2099-07-09";
  await db.exec(`insert into menu_store_settings(brand_id,store_id,menu_catalog_item_id,price_override) values ('${ids.brand}','${ids.store}','${ids.menu}',777);
    insert into store_operations(store_id, reservations_enabled,reservation_acceptance_mode) values ('${ids.store}',true,'force_open');
    insert into member_coupons(id,member_id,name) values ('${coupon}','${ids.employee}','test');
    update brands set name='まぁ麻' where id='${ids.brand}';`);
  const hours = Object.fromEntries(["mon","tue","wed","thu","fri","sat","sun"].map(k=>[k,{open24Hours:true}]));
  await db.query("update stores set business_hours=$1 where id=$2",[JSON.stringify(hours),ids.store]);
  await db.query("update menu_catalog_items set base_price=3190 where id=$1",[ids.menu]);
  const catalog=await load("lib/maamaa-compatible-menu.ts").getMaamaaCompatibleMenu(ids.store);
  assert.equal(catalog.baseMenu.storeOperation.manual24Hours,true);
  assert.equal(catalog.baseMenu.storeOperation.reservationWindows.length,2);
  assert.equal([catalog.baseMenu.baseSoup,...catalog.baseMenu.presetSoups].find(p=>p.menuCatalogItemId===ids.menu)?.price,777, "store override wins over catalog price");
  let sequence=1000;
  const create=(patch={})=>createCustomerOrder({
    brandId:ids.brand,storeId:ids.store,memberId:ids.employee,orderSource:"maamaa_web",paymentProvider:"komoju",
    paymentAccountId:paymentAccount.id,pickupCode:"M-"+sequence++,pickupDate:day,pickupTime:"18:00",amount:1000,
    customerSummary:{},drink:"test",size:"",temperature:"",sweetness:"",ice:"",option:"",toppings:"",
    items:[{menuCatalogItemId:ids.menu,itemName:"test",sizeKey:"",sizeLabel:"",temperature:"",sweetness:"",ice:"",optionKey:"",optionLabel:"",toppingKeys:[],toppingLabels:[],amount:1000}],...patch
  });
  const event=async (order,status)=>{
    const body=JSON.stringify({type:"payment."+status,data:{status,id:"pay-"+order.id,amount:1000,currency:"JPY",metadata:{orderId:order.id}}});
    const res=await handleKomojuWebhook(new Request("https://fixture.invalid",{method:"POST",body,headers:{"x-komoju-signature":crypto.createHmac("sha256","test").update(body).digest("hex")}}),paymentAccount);
    assert.equal(res.status,200);
    return findCustomerOrderById(order.id);
  };

  const one=await create({customerSummary:{couponId:coupon}});
  const couponState=async()=>(await db.query("select status from member_coupons where id=$1",[coupon])).rows[0].status;
  assert.equal(await couponState(),"reserved");
  await assert.rejects(create({customerSummary:{couponId:coupon}}));
  await assert.rejects(create({pickupCode:one.pickupCode}));
  assert.equal((await event(one,"authorized")).paymentStatus,"pending");
  await event(one,"failed");
  assert.equal((await event(one,"captured")).status,"new");
  assert.equal(await couponState(),"used");
  await event(one,"captured");
  assert.equal((await event(one,"failed")).paymentStatus,"paid");
  assert.equal(tasks.length,1);
  assert.equal(events.filter(([e])=>e==="order.created").length,1);
  const two=await create();
  const room=await availableMaamaaWindows(ids.store,[{date:day,start:"18:00",end:"18:30"}]);
  assert.deepEqual(Array.from(room,w=>w.remainingBowls),[1,3]);
  const three=await create({pickupTime:"18:14"});
  await assert.rejects(create());
  const windows=()=>availableMaamaaWindows(ids.store,[{date:day,start:"18:00",end:"18:30"}]);
  assert.equal((await windows())[0].start,"18:15");
  await cancelMaamaaOrder(two.id);
  assert.equal((await event(two,"captured")).paymentStatus,"refunded");
  assert.equal((await event(two,"captured")).paymentStatus,"refunded");
  await db.query("update store_customer_orders set created_at=now()-interval '12 minutes' where id=$1",[three.id]);
  await expireMaamaaHolds();
  assert.equal((await event(three,"captured")).status,"cancelled");
  assert.deepEqual(refunds,[1000,1000]);
  assert.equal(tasks.length,1);
  const {handleStoreOrderShortage}=load("lib/store-order-shortages.ts");
  const itemId=(await db.query("select id from store_customer_order_items where order_id=$1",[one.id])).rows[0].id;
  await db.query("update store_customer_order_items set customizations=$1 where id=$2",
    [JSON.stringify([{groupName:"extra",optionLabels:["extra"],optionPrices:[400],optionKeys:["extra"]}]),itemId]);
  const shortage=()=>handleStoreOrderShortage({orderId:one.id,orderItemId:itemId,targetKey:"option:0:0",actionType:"refund",employeeId:ids.employee,employeeName:"test"});
  const results=await Promise.all([shortage(),shortage()]);
  assert.equal(results.filter(r=>r.ok).length,1);
  assert.equal(refunds.at(-1),400);
  assert.equal((await findCustomerOrderById(one.id)).amount,600);
  await cancelMaamaaOrder(one.id,ids.employee);
  assert.equal(refunds.at(-1),600);
  const outOfOrder=await create();
  assert.equal((await event(outOfOrder,"refunded")).paymentStatus,"refunded");
  assert.equal((await event(outOfOrder,"captured")).paymentStatus,"refunded");
  const stopped=await create();
  await db.exec("update store_operations set reservation_acceptance_mode='force_closed'");
  assert.equal((await event(stopped,"captured")).paymentStatus,"refunded");
  assert.equal(tasks.length,2);
  await db.exec("update store_operations set reservation_acceptance_mode='force_open'");
  const concurrent=await Promise.allSettled([create({pickupCode:"M-5500",pickupTime:"19:00"}),create({pickupCode:"M-5500",pickupTime:"19:00"})]);
  assert.equal(concurrent.filter(r=>r.status==="fulfilled").length,1);
  const lost = await create({pickupTime:"20:00"});
  await event(lost,"captured");
  const originalFetch=state.testFetch;
  state.testFetch=async()=>{throw Error("fixture timeout")};
  assert.equal((await cancelMaamaaOrder(lost.id,ids.employee)).status,502);
  assert.equal((await findCustomerOrderById(lost.id)).status,"refund_pending");
  assert.equal((await cancelMaamaaOrder(lost.id,ids.employee)).status,409);
  assert.equal((await event(lost,"refunded")).paymentStatus,"refunded");
  state.testFetch=originalFetch;
  const shortageTimeout=await create({pickupTime:"20:15"});
  await event(shortageTimeout,"captured");
  const shortageItem=(await db.query("select id from store_customer_order_items where order_id=$1",[shortageTimeout.id])).rows[0];
  state.testFetch=async()=>{throw Error("fixture timeout")};
  const rejected=await handleStoreOrderShortage({orderId:shortageTimeout.id,orderItemId:shortageItem.id,targetKey:"item",
    actionType:"refund",employeeId:ids.employee,employeeName:"test"});
  assert.equal(rejected.status,502);
  assert.equal((await cancelMaamaaOrder(shortageTimeout.id,ids.employee)).status,409);
  assert.equal((await event(shortageTimeout,"refunded")).paymentStatus,"refunded");
  state.testFetch=originalFetch;
  const interrupted=await create({pickupTime:"20:30"});
  await event(interrupted,"captured");
  await db.query("update store_customer_orders set status='refund_pending',payment_refund_status='pending',customer_summary=customer_summary||jsonb_build_object('refundStartedAt',now()-interval '3 minutes') where id=$1",[interrupted.id]);
  const {GET}=load("app/api/cron/maamaa-orders/route.ts");
  const resume=()=>GET(new Request("https://fixture.invalid",{headers:{authorization:"Bearer fixture"}}));
  assert.equal((await (await resume()).json()).reconciled,1);
  assert.equal((await findCustomerOrderById(interrupted.id)).paymentStatus,"refunded");
  assert.equal((await (await resume()).json()).reconciled,0);
  await db.exec(`insert into store_temporary_closures(store_id,status,starts_at,ends_at) values ('${ids.store}','active','${day} 18:05+09','${day} 18:25+09')`);
  assert.deepEqual((await windows()).map(w=>[w.start,w.end]).flat().join(","),"18:00,18:04,18:25,18:30");
});

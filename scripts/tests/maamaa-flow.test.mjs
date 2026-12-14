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
    'menu_platform_availability_settings','store_operations','store_temporary_closures','store_order_shortage_actions',
    'maamaa_web_pricing','maamaa_web_settlements','menu_uber_objects','local_bridge_commands','sales_orders','sales_order_items','companies'];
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
    runInNewContext(code, { exports, Request, Response, URL, URLSearchParams, Buffer, AbortSignal, fetch: (...args) => { if (!state.testFetch) throw Error('No external HTTP'); return state.testFetch(...args); }, structuredClone, performance, console: contextConsole, Error, Date, setTimeout, clearTimeout, process: { env: { NODE_ENV: 'test',CRON_SECRET:'fixture' } }, require: name => {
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

test("Maamaa website pricing: migrate, review, checkout, receipt, settle and refund", async t => {
  const { db, modules, ids, state, load } = await createMaamaaFixture(process.cwd());
  t.after(()=>db.close());
  const migration = readFileSync("db/migrations/20261214-maamaa-web-pricing.sql","utf8");
  const catalogMigration = readFileSync("db/migrations/20261214-maamaa-web-catalog.sql","utf8");
  await db.exec("drop table maamaa_web_pricing, maamaa_web_settlements");
  await db.exec(migration);
  await db.exec(catalogMigration);
  const one = async (text, values=[]) => (await db.query(text,values)).rows[0];
  const hours = Object.fromEntries(["mon","tue","wed","thu","fri","sat","sun"].map(k=>[k,{open24Hours:true}]));
  const coupon = fixtureUuid(40);
  await db.query("update stores set business_hours=$1 where id=$2",[JSON.stringify(hours),ids.store]);
  await db.exec(`insert into store_operations(store_id,reservations_enabled,reservation_acceptance_mode)
      values('${ids.store}',true,'force_open');
    insert into member_coupons(id,member_id,name) values ('${coupon}','${ids.employee}','test');
    insert into menu_uber_sources(id,brand_id,store_id,uber_store_uuid,publish_config)
      values ('${ids.menu}','${ids.brand}','${ids.store}','test','{"rocket_now":{"merchantId":"75"}}');
    insert into menu_uber_objects(source_id,source_key,kind,uber_id,target_id)
      values ('${ids.menu}','item:foo','item','foo','${ids.menu}');
    insert into local_bridge_commands(store_id,platform,command_type,idempotency_key,status,payload,result,completed_at)
      values('${ids.store}','rocket_now','publish_menu_changes','test','succeeded',
      '{"sourceId":"${ids.menu}","storeId":"${ids.store}","brandId":"${ids.brand}","merchantId":"75","authoritativePublication":true}',
      '{"outcome":"applied","observations":[{"sourceKey":"item:foo","exists":true,"structureVerified":true,"price":700}]}',now());`);
  const account = {id:fixtureUuid(60),storeId:ids.store,secretKey:"test",paymentTypes:[]};
  const captures=[],refunded=[],tickets=[];
  state.testFetch=async (url,opts)=>{
    const payload=JSON.parse(opts.body);
    if(url.endsWith("/refund")) { refunded.push(payload.amount); return Response.json({id:"refund"}); }
    assert.ok(url.endsWith("/sessions")); captures.push(payload.amount);
    return Response.json({id:"test-session",session_url:"https://fixture.invalid"});
  };
  let allowed=false, couponValue=200;
  Object.assign(modules,{
    crypto,
    "api-auth":{requireMasterOsSession:async()=>state.session,canAccessStore:async(_,id)=>id===ids.store},
    "role-permissions":{roleHasPermission:async()=>allowed},
    "store-payment-accounts":{getActiveStorePaymentAccount:async()=>account,getStorePaymentAccountById:async()=>account},
    "store-order-alert-scheduler":{scheduleStoreOrderPreparationReminder:async()=>{}},
    "store-order-alert-events":{cancelPendingStoreOrderAlerts:async()=>{}},
    "order-production":{ensureProductionTasksForOrder:async id=>tickets.push(id)}
  });
  Object.assign(modules.loyalty,{resolveMemberForOrder:async()=>({id:ids.employee}),
    getUsableMemberCoupon:async(_,id)=>id===coupon?{id}:null,calculateCouponDiscount:()=>couponValue});
  modules["sales-orders"]=load("lib/sales-orders.ts");
  modules["customer-orders"]=load("lib/customer-orders.ts");
  const api=load("app/api/menus/maamaa-pricing/route.ts");
  const url="https://fixture.invalid/?brand="+ids.brand+"&store="+ids.store;
  const get=async (u=url)=>api.GET(new Request(u));
  const post=(data,u=url)=>api.POST(new Request(u,{method:"POST",body:JSON.stringify({confirmed:true,...data})}));
  assert.equal((await get()).status,403);
  allowed=true;
  assert.equal((await get(url.replace(ids.store,ids.other))).status,403);
  const sheet=await (await get()).json();
  assert.equal(sheet.entries[0].rocket,700);
  assert.equal(sheet.entries[1].rocket,null);
  const prices={["item:"+ids.menu]:700,["option:"+ids.option]:302};
  assert.equal((await post({...sheet, prices:{}})).status,400);
  assert.equal((await post({...sheet, prices, percent:100})).status,400);
  const saved=await (await post({...sheet,prices})).json();
  assert.equal(saved.revision,1);
  assert.equal((await post({...sheet,prices})).status,409);
  await db.exec(migration);
  await db.exec(catalogMigration);
  const catalog = {
    version:1, storeId:ids.store, brandId:ids.brand, categories:{},
    items:{[ids.menu]:{ name:"新メニュー｜新品", sortOrder:0, groupIds:[] }},
    groups:{[ids.optionGroup]:{ name:"スープ", sortOrder:0 }},
    options:{[ids.option]:{ name:"新麻辣味｜新麻辣味｜매운맛｜Spicy", sortOrder:0, groupId:ids.optionGroup }}
  };
  const publish = row => db.query("update maamaa_web_pricing set catalog=$1 where store_id=$2",[JSON.stringify(row),ids.store]);
  const read = () => load("lib/maamaa-compatible-menu.ts").getMaamaaCompatibleMenu(ids.store);
  await publish({...catalog,storeId:ids.other});
  await assert.rejects(read,/catalog scope/);
  await publish(catalog);
  assert.equal((await read()).baseMenu.baseSoup.customizationGroupKeys.length,0);
  catalog.items[ids.menu].groupIds.push(ids.optionGroup);
  await publish(catalog);
  assert.equal((await one("select name from menu_options where id=$1",[ids.option])).name,"原麻辣味");
  await db.exec(`insert into menu_option_store_settings(brand_id,store_id,menu_option_id,is_available)
    values('${ids.brand}','${ids.store}','${ids.option}',false)`);
  assert.equal((await read()).baseMenu.menuSections[0].items.length,0);
  await db.exec("update menu_option_store_settings set is_available=true");
  await db.exec(`update menu_catalog_items set base_price=3600;update menu_options set price_delta=500;
    insert into menu_options(option_group_id,option_key,name,price_delta) values('${ids.optionGroup}','unknown','other',90);`);
  const menu=(await load("lib/maamaa-compatible-menu.ts").getMaamaaCompatibleMenu(ids.store)).baseMenu;
  assert.equal(menu.baseSoup.price,700);
  assert.equal(menu.baseSoup.name,"新メニュー");
  assert.equal(menu.menuSections[0].items[0].displayNames.en,"Spicy");
  assert.deepEqual(Array.from(menu.menuSections[0].items,o=>o.price),[302]);
  const checkout=load("app/api/public/orders/maamaa/checkout/route.ts").POST;
  const [pickupDate,pickup]=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Tokyo",year:"numeric",month:"2-digit",
    day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(Date.now()+7200000)).split(" ");
  const bowl={productId:menu.baseSoup.id,selections:{soup:["original"]},completionSummary:{total:1002}};
  const order=(total,extra={})=>checkout(new Request("https://fixture.invalid/",{method:"POST",
    body:JSON.stringify({store:ids.store,pickupDate,pickup,shortagePreference:"refund",pricingRevision:1,
      items:[bowl,bowl],completionSummary:{total},...extra})}));
  assert.equal((await order(1605)).status,409);
  assert.equal((await order(1603,{pricingRevision:0})).status,409);
  assert.equal((await order(1603,{items:[bowl,{productId:menu.baseSoup.id}]})).status,400);
  assert.equal(captures.length,0);
  const first=await (await order(1603)).json();
  assert.equal(first.amount,1603,JSON.stringify(first));
  const id=first.localOrderId;
  const orders=modules["customer-orders"];
  const created=await orders.findCustomerOrderById(id);
  assert.equal(orders.toPublicCustomerOrder(created).pricing.webDiscountAmount,401);
  assert.deepEqual((await db.query("select paid_amount from store_customer_order_items where order_id=$1 order by sort_order",[id])).rows.map(r=>r.paid_amount),[802,801]);
  const payment=load("lib/maamaa-payments.ts");
  await payment.handleMaamaaPayment(created,"payment.captured",{id:"test-pay",amount:1603,currency:"JPY",status:"captured"});
  assert.deepEqual(tickets,[id]);
  const receipt=()=>load("lib/receipt-data.ts").getOnlineReceiptViewModel({orderId:id,pickupCode:first.pickupCode});
  const view=await receipt();
  assert.deepEqual([view.subtotalAmount,view.webDiscountAmount,view.totalAmount],[2004,401,1603]);
  const sales=await one("select subtotal,discount,total from sales_orders where source_order_id=$1",[id]);
  assert.deepEqual(sales,{subtotal:2004,discount:401,total:1603});
  const month=(await one("select to_char(now() at time zone 'Asia/Tokyo','YYYY-MM') as month")).month;
  const reportUrl=url+"&month="+month;
  const report=await (await get(reportUrl)).json();
  assert.equal(report.balance,1603);
  assert.equal((await post({...report,fees:53,net:1550},reportUrl)).status,200);
  const member={items:[bowl],couponId:coupon,memberToken:"member"};
  const weak=await (await order(801,member)).json();
  assert.equal(weak.amount,801);
  assert.equal((await one("select status from member_coupons")).status,"available");
  await orders.cancelMaamaaOrder(weak.localOrderId);
  couponValue=302;
  const strong=await (await order(700,member)).json();
  assert.equal(strong.amount,700);
  assert.equal((await one("select status from member_coupons")).status,"reserved");
  assert.deepEqual(captures,[1603,801,700]);
  const update=await (await get()).json();
  assert.equal((await post({...update,percent:0,prices:{...prices,["item:"+ids.menu]:900,["option:"+(await one("select id from menu_options where option_key='unknown'")).id]:90}})).status,200);
  assert.equal((await order(1603)).status,409);
  const item=await one("select id from store_customer_order_items where order_id=$1 order by sort_order",[id]);
  const result=await load("lib/store-order-shortages.ts").handleStoreOrderShortage({orderId:id,orderItemId:item.id,
    targetKey:"option:0:0",actionType:"refund",employeeId:ids.employee,employeeName:"test"});
  assert.equal(result.refundAmount,242,JSON.stringify(result));
  assert.equal((await receipt()).totalAmount,1361);
  assert.equal((await (await get(reportUrl)).json()).stale,true);
  await orders.cancelMaamaaOrder(id,ids.employee);
  assert.deepEqual(refunded,[242,1361]);
  assert.equal((await receipt()).refundAmount,1603);
  assert.equal((await receipt()).totalAmount,0);
});

import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import {menuSyncIssue,menuSyncIssueContext,nextMenuCheck} from '../../../../lib/menu-sync-status.ts';
import {projectMenuSyncProgress} from '../../../../lib/menu-sync-progress.ts';
import {shimizuDemaeOrderGroup,shimizuDemaeOrderSource} from '../../../../lib/demae-order-only-references.ts';
import {rocketMenuOrderScope} from '../../../../lib/rocket-menu-order-plan.ts';
import * as storePublication from '../../../../lib/uber-store-publication.ts';

// Execute the real handlers with isolated dependency boundaries. No Next
// session, database connection, Bridge command or AI provider is contacted.
async function compile(path:string) {
  const source=await readFile(new URL(path,import.meta.url),'utf8');
  return ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
}
const [compiled,demaeCompiled,routeLockCompiled]=await Promise.all([
  compile('./route.ts'),compile('../../../../lib/demae-vps-execution.ts'),compile('../../../../lib/bridge-execution-route.ts')
]);
function load(compiled:string,dependencies:Record<string,unknown>) {
  const exported:Record<string,unknown>={};
  new Function('require','exports','module',compiled)((name:string)=>{
    assert.ok(Object.hasOwn(dependencies,name),`unexpected dependency ${name}`);
    return dependencies[name];
  },exported,{exports:exported});
  return exported;
}
const currentSource={id:'source-id',store_id:'store-id',revision:38};
const fullDemaePolicy={manualOnly:false,vpsFull:{version:1,deviceId:'aacb9146-27e3-45cc-a0f6-102a7d99fb28'}};
class AdaptationConflict extends Error {}
type Query={text:string;values:unknown[]};
type QueryRows=Record<string,unknown>[];
type ReadQuery=(text:string,values:unknown[])=>Promise<QueryRows>;
type ReadQueryAsResult=(text:string,values:unknown[])=>Promise<{rows:QueryRows}>;
type Options={
  authorized?:boolean;
  sources?:Record<string,unknown>[];
  failures?:Record<string,unknown>[];
  adapt?:(input:Record<string,unknown>)=>Promise<unknown>;
  reconcile?:(input:Record<string,unknown>)=>Promise<unknown>;
  publish?:()=>Promise<void>;
  readQuery?:ReadQuery;
  transact?:(queries:Query[])=>Promise<QueryRows[]>;
};

function handlers(options:Options={}) {
  const queries:Query[]=[],adaptations:Record<string,unknown>[]=[],reconciliations:Record<string,unknown>[]=[],signals:string[]=[];
  const execute=async (query:Query)=>{
    const {text,values}=query;
    assert.doesNotMatch(text,/^(?:update|insert|delete)/i,'this fixture leaves direct writes to the SQL transaction tests');
    if(options.readQuery)return options.readQuery(text,values);
    if(text.includes('from menu_uber_sources where brand_id::text=$1 and enabled=true')){
      return values[0]==='brand-id' ? options.sources??[currentSource] : [];
    }
    if(text.startsWith('select c.platform,c.last_error'))return options.failures??[];
    throw new Error(`Unexpected test query: ${text}`);
  };
  const fragments=new WeakSet<object>();
  const sql=Object.assign((strings:TemplateStringsArray,...interpolations:unknown[])=>{
    const values:unknown[]=[];
    const text=strings.map((part,index)=>{
      if(index>=interpolations.length)return part;
      const value=interpolations[index];
      if(typeof value==='object'&&value&&fragments.has(value)){
        const fragment=value as Query;
        const offset=values.length;
        values.push(...fragment.values);
        return part+fragment.text.replace(/\$(\d+)/g,(_match,id)=>`$${offset+Number(id)}`);
      }
      return part+`$${values.push(value)}`;
    }).join('').replace(/\s+/g,' ').trim();
    const query={text,values};
    fragments.add(query);
    queries.push(query);
    return Object.assign(query,{then(resolve:(rows:QueryRows)=>unknown,reject:(reason:unknown)=>unknown){
      return execute(query).then(resolve,reject);
    }});
  },{transaction:(statements:Query[])=>{
    assert.ok(options.transact,'this fixture did not expect a transaction');
    return options.transact(statements);
  }});
  const executionLock=load(routeLockCompiled,{'./db':{sql}});
  const demaeExecution=load(demaeCompiled,{'node:crypto':{randomUUID},'./db.ts':{sql},
    './demae-order-only-references.ts':{shimizuDemaeOrderGroup,shimizuDemaeOrderSource},
    './uber-store-publication':storePublication,'./bridge-execution-route':executionLock,
    './android-menu-publication':{}});
  const dependencies:Record<string,unknown>={
    'node:crypto':{randomUUID},
    '../../../../lib/api-auth':{requireMasterOsSession:async()=>options.authorized===false?null:{id:'operator-id',role:'owner'}},
    '../../../../lib/bridge-manual-platform':{isDemaeManualOnly:async()=>false},
    '../../../../lib/demae-vps-execution':demaeExecution,
    '../../../../lib/bridge-execution-route':executionLock,
    '../../../../lib/demae-menu-order-command':{demaeMenuOrderScope:()=>null},
    '../../../../lib/menu-sync-progress':{projectMenuSyncProgress},
    '../../../../lib/uber-store-publication':storePublication,
    '../../../../lib/foundr1-traffic-diagnostics':{
      annotateBrowserTraffic:()=>{},annotateTraffic:()=>{},withTrafficDiagnostics:(_name:string,handler:unknown)=>handler
    },
    '../../../../lib/db':{sql},
    '../../../../lib/uber-menu-source-sync':{scheduleUberSourceScans:async(storeId:string)=>{signals.push(`scan:${storeId}`);return {queued:1};}},
    '../../../../lib/menu-sync-status':{menuSyncIssue,menuSyncIssueContext,nextMenuCheck},
    '../../../../lib/uber-menu-publication-reconcile':{reconcileUberPublications:async(input:Record<string,unknown>)=>{
      reconciliations.push(input);
      return options.reconcile?options.reconcile(input):{queued:1,blocked:[],jobs:[{id:'same-command-id',platform:'rocket_now'}]};
    }},
    '../../../../lib/local-bridge-realtime':{publishBridgeCommandAvailable:async(storeId:string)=>{
      signals.push(`available:${storeId}`);await options.publish?.();
    }},
    '../../../../lib/uber-menu-name-adaptation-store':{MenuNameAdaptationConflict:AdaptationConflict,
      adaptRejectedUberMenuName:async(input:Record<string,unknown>)=>{adaptations.push(input);return options.adapt?options.adapt(input):false;}}
  };
  const exported=load(compiled,dependencies);
  return {get:exported.GET as (request:Request)=>Promise<Response>,post:exported.POST as (request:Request)=>Promise<Response>,queries,adaptations,reconciliations,signals};
}

const request=(body:unknown)=>new Request('https://example.test/api/menus/uber-source',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
const retry=(patch:Record<string,unknown>={})=>request({action:'retry',brandId:'brand-id',jobId:'same-command-id',language:'zh',...patch});

test('master authorization fails before any menu lookup, AI preparation or command recovery',async()=>{
  const h=handlers({authorized:false});
  const response=await h.post(retry());
  assert.equal(response.status,403);
  assert.equal(h.queries.length,0);
  assert.equal(h.adaptations.length,0);
  assert.equal(h.reconciliations.length,0);
  assert.equal(h.signals.length,0);
});

test('a manual scan delegates to the source scan flow instead of replaying publication commands directly',async()=>{
  const h=handlers();
  const response=await h.post(request({action:'scan',brandId:'brand-id'}));
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{queued:1});
  assert.deepEqual(h.signals,['scan:store-id']);
  assert.equal(h.adaptations.length,0);
  assert.equal(h.reconciliations.length,0);
});

test('manual replay preserves the exact failed job and uses one shared guarded reconciler',async()=>{
  const h=handlers({failures:[{platform:'rocket_now',last_error:'network timeout',hasNameDiagnostic:false}]});
  const response=await h.post(retry());
  assert.equal(response.status,200);
  assert.deepEqual(h.reconciliations,[{sourceId:'source-id',storeId:'store-id',revision:38,mode:'manual',jobId:'same-command-id'}]);
  assert.equal(h.adaptations.length,0);
  assert.deepEqual(h.signals,['available:store-id']);
  const query=h.queries.find(row=>row.text.startsWith('select c.platform'))!;
  for(const guard of ["c.status='failed'",'s.auto_publish=true','s.enabled=true',"c.payload->>'revision'=s.revision::text",
    's.store_id=c.store_id',"newer.status in ('pending','processing')",'newer.created_at=c.created_at and newer.id>c.id',"c.payload->'pendingRemovals'"])
    assert.ok(query.text.includes(guard),`missing AI preparation guard ${guard}`);
});

test('an old AI-only error without saved native diagnostics gets a fresh native replay, never an invented AI target',async()=>{
  const h=handlers({failures:[{platform:'rocket_now',last_error:'menu_name_ai_invalid:{"name":"お願い：商品合計1,600円〜で"}',hasNameDiagnostic:false}]});
  const response=await h.post(retry());
  assert.equal(response.status,200);
  assert.equal(h.adaptations.length,0);
  assert.equal(h.reconciliations.length,1);
  assert.equal(h.reconciliations[0].jobId,'same-command-id');
});

test('a real saved native diagnostic uses exact guarded AI recovery before requeueing the same command',async()=>{
  const last_error='menu_name_ai_invalid:{"stage":"output_json"}';
  const h=handlers({failures:[{platform:'rocket_now',last_error,hasNameDiagnostic:true}],adapt:async()=>({sourceKey:'option_group:exact',name:'original'})});
  const response=await h.post(retry());
  assert.equal(response.status,200);
  assert.deepEqual(h.adaptations,[{commandId:'same-command-id',storeId:'store-id',platform:'rocket_now',error:last_error,status:'failed'}]);
  assert.equal(h.reconciliations[0].jobId,'same-command-id');
});

test('a current raw native name rejection is revalidated by the existing exact-target adaptation service',async()=>{
  const last_error='uber_authority_content_failed:option_group:source-key:original:merchant_menu_request_failed:200:10036';
  const h=handlers({failures:[{platform:'rocket_now',last_error,hasNameDiagnostic:false}]});
  assert.equal((await h.post(retry())).status,200);
  assert.equal(h.adaptations[0].error,last_error);
  assert.equal(h.reconciliations.length,1);
});

test('an AI safety failure remains human-readable and never proceeds to queue mutation',async()=>{
  const h=handlers({failures:[{platform:'rocket_now',last_error:'menu_name_ai_invalid',hasNameDiagnostic:true}],adapt:async()=>{
    throw new Error('menu_name_ai_invalid:{"name":"豚肉50g","stage":"candidate_quantities","payload":"private"}');
  }});
  const response=await h.post(retry());
  const body=await response.json();
  assert.equal(response.status,409);
  assert.match(body.error,/数量、单位或价格条件/);
  assert.match(body.error,/豚肉50g/);
  assert.doesNotMatch(JSON.stringify(body),/menu_name_ai_invalid|candidate_quantities|payload|private/);
  assert.equal(h.reconciliations.length,0);
  assert.equal(h.signals.length,0);
});

test('scope conflicts while preparing a candidate stop safely without raw technical errors',async()=>{
  const h=handlers({failures:[{platform:'demae_can',last_error:'menu_name_ai_invalid',hasNameDiagnostic:true}],adapt:async()=>{throw new AdaptationConflict('private claim details');}});
  const response=await h.post(retry());
  const body=await response.json();
  assert.equal(response.status,409);
  assert.equal(body.queued,0);
  assert.match(body.error,/版本或对应关系已变化/);
  assert.doesNotMatch(JSON.stringify(body),/private|claim|uber_publication/);
  assert.equal(h.reconciliations.length,0);
});

test('inactive, newer or changed publications receive bounded human blocked reasons and no payload',async()=>{
  for(const code of ['uber_publication_reconcile_disabled','uber_publication_reconcile_active','uber_publication_reconcile_identity_changed','uber_publication_reconcile_pending_removal']) {
    const h=handlers({reconcile:async()=>({queued:0,blocked:[{platform:'rocket_now',code,payload:{secret:'never expose'}}],jobs:[]})});
    const response=await h.post(retry());
    const body=await response.json();
    assert.equal(response.status,409);
    assert.equal(body.queued,0);
    assert.ok(body.error.length>0&&body.error.length<=800);
    assert.deepEqual(Object.keys(body.blocked[0]).sort(),['platform','reason','retry']);
    assert.doesNotMatch(JSON.stringify(body),/uber_publication_reconcile|payload|secret/);
    assert.equal(h.adaptations.length,0);
    assert.equal(h.signals.length,0);
  }
});

test('new queue notifications are best-effort and cannot reverse a successful guarded enqueue',async()=>{
  const h=handlers({publish:async()=>{throw new Error('Bridge push unavailable');}});
  const response=await h.post(retry());
  assert.equal(response.status,200);
  assert.equal((await response.json()).queued,1);
  assert.deepEqual(h.signals,['available:store-id']);
});

test('unexpected service errors and missing job IDs do not leak data or trigger AI',async()=>{
  const failed=handlers({reconcile:async()=>{throw new Error('DATABASE_URL=private query');}});
  const response=await failed.post(retry());
  assert.equal(response.status,409);
  assert.doesNotMatch(JSON.stringify(await response.json()),/DATABASE_URL|private query/);
  const invalid=handlers();
  assert.equal((await invalid.post(retry({jobId:''}))).status,409);
  assert.equal(invalid.adaptations.length,0);
  assert.equal(invalid.reconciliations.length,0);
  assert.equal((await invalid.post(request(null))).status,409);
  assert.equal((await invalid.post(request({brandId:'brand-id',action:'invalid'}))).status,400);
});

const getRequest=()=>new Request('https://example.test/api/menus/uber-source?brandId=brand-id');

test('GET requires master authorization before any query or command service',async()=>{
  const h=handlers({authorized:false});
  const response=await h.get(getRequest());
  assert.equal(response.status,403);assert.equal(h.queries.length,0);
  assert.equal(h.adaptations.length,0);assert.equal(h.reconciliations.length,0);assert.equal(h.signals.length,0);
});

// Execute the real GET SELECTs against an isolated in-memory PostgreSQL engine,
// not a second implementation of their filtering. No credentials/env files or
// production database are loaded. The shared SQL test runtime is opt-in.
const sqlTestOptions={skip:!process.env.PGLITE_MODULE&&'set PGLITE_MODULE for isolated real-SQL GET checks'};
async function getFixture(scoped=false) {
  const {PGlite}=await import(process.env.PGLITE_MODULE!);
  const db=new PGlite();
  const idType=scoped?'uuid':'text';
  await db.exec(`
    create table stores(id ${idType} primary key,name text);
    create table menu_uber_sources(id ${idType} primary key,brand_id text,store_id ${idType},uber_store_uuid text,enabled boolean,auto_publish boolean,revision integer,last_checked_at timestamptz,last_error text,publish_config jsonb not null default '{}',updated_at timestamptz);
    create function lock_menu_uber_revision(source_uuid ${idType}, expected_revision integer) returns void language plpgsql as $$
    begin
      perform 1 from menu_uber_sources where id=source_uuid and enabled and revision=expected_revision for update;
      if not found then raise exception 'uber_source_revision_conflict'; end if;
    end $$;
    create table menu_uber_sync_runs(id text,source_id ${idType},command_id ${idType},revision integer,summary jsonb,created_at timestamptz);
    create table local_bridge_commands(id ${idType} primary key,store_id ${idType},platform text,command_type text,status text default 'pending',idempotency_key text unique,payload jsonb,result jsonb,created_at timestamptz,updated_at timestamptz,completed_at timestamptz,last_error text default '',attempts integer default 0,available_at timestamptz default now(),claimed_by_device_id ${idType},claimed_at timestamptz,claim_expires_at timestamptz);
    create table local_bridge_devices(id ${idType},store_id ${idType},platform text,last_seen_at timestamptz,is_enabled boolean,health_status jsonb);
    create table local_bridge_execution_routes(store_id ${idType},platform text,device_id ${idType},probe_command_id ${idType},execution_enabled boolean);
    create table menu_uber_objects(source_id ${idType},target_id text,kind text,price_mode text,last_uber_price numeric,archived boolean);
    create table menu_catalog_items(id text,name text,base_price numeric);
    create table menu_options(id text,name text,price_delta numeric);
  `);
  const source=scoped ? {id:shimizuDemaeOrderSource.sourceId,store_id:shimizuDemaeOrderSource.storeId,
    uberStoreId:shimizuDemaeOrderSource.uberStoreId} : {...currentSource,uberStoreId:'uber-store'};
  const review={revision:39,token:'review-token',hash:'review-hash',observedAt:new Date().toISOString(),targets:[]};
  const config=scoped ? {
    rocket_now:{merchantId:rocketMenuOrderScope.merchantId},
    demae_can:{merchantId:shimizuDemaeOrderSource.merchantId,menuPatternCode:shimizuDemaeOrderSource.menuPatternCode,
      draftPatternCode:'0001',selectionPolicy:shimizuDemaeOrderSource.selectionPolicy,autoOrder:{shopId:shimizuDemaeOrderGroup.shopId},...fullDemaePolicy},
    removalReview:review
  } : {};
  await db.query('insert into stores(id,name) values($1,$2)',[source.store_id,'Test store']);
  await db.query(`insert into menu_uber_sources(id,brand_id,store_id,uber_store_uuid,enabled,auto_publish,revision,last_checked_at,last_error,publish_config)
    values($1,$2,$3,$4,true,true,39,now(),'',$5)`,[source.id,'brand-id',source.store_id,source.uberStoreId,JSON.stringify(config)]);
  const h=handlers({readQuery:async(text,values)=>(await db.query(text,values)).rows,
    transact:async queries=>db.transaction(async (tx:{query:ReadQueryAsResult})=>{
      const rows=[];
      for(const {text,values} of queries)rows.push((await tx.query(text,values)).rows);
      return rows;
    })});
  const add=async(patch:Record<string,unknown>)=>{
    const row={id:scoped?randomUUID():'menu-rocket',storeId:source.store_id,platform:'rocket_now',type:'publish_menu_changes',status:'succeeded',
      payload:{sourceId:source.id,revision:38,authoritativePublication:true},createdAt:'2026-10-06T00:00:00Z',completedAt:'2026-10-06T00:01:00Z',
      result:{progress:{phase:'relationships',targetName:'Synthetic menu target'}},...patch};
    await db.query('insert into local_bridge_commands(id,store_id,platform,command_type,status,payload,result,created_at,updated_at,completed_at) values($1,$2,$3,$4,$5,$6,$7,$8,$8,$9)',
      [row.id,row.storeId,row.platform,row.type,row.status,JSON.stringify(row.payload),JSON.stringify(row.result),row.createdAt,row.completedAt]);
  };
  return {db,h,add,source,review,async state(){const response=await h.get(getRequest());assert.equal(response.status,200);assert.equal(response.headers.get('Cache-Control'),'no-store');return response.json();}};
}

test('newer inventory audits cannot replace menu successes or the currently processing menu heads',sqlTestOptions,async()=>{
  const f=await getFixture();try {
    await f.add({id:'menu-rocket'});await f.add({id:'menu-demae',platform:'demae_can',completedAt:'2026-10-06T00:02:00Z'});
    await f.add({id:'capture-uber',platform:'uber_eats',type:'capture_menu_snapshot',payload:{sourceId:currentSource.id,authoritativeSource:true,revision:38}});
    for(const platform of ['rocket_now','demae_can']) {
      await f.add({id:`audit-${platform}`,platform,type:'audit_inventory',createdAt:'2026-10-06T04:40:00Z',completedAt:'2026-10-06T04:40:24Z',
        payload:{sourceId:currentSource.id,creationHoldAuditForCommandId:'stock-command',authoritativePublication:true}});
      await f.add({id:`current-${platform}`,platform,status:'processing',createdAt:'2026-10-06T04:41:00Z',completedAt:null,
        payload:{sourceId:currentSource.id,revision:39,authoritativePublication:true}});
    }
    const body=await f.state();
    assert.equal(body.successes.find((row:Record<string,unknown>)=>row.platform==='rocket_now').revision,'38');
    assert.equal(Date.parse(body.successes.find((row:Record<string,unknown>)=>row.platform==='rocket_now').completed_at),Date.parse('2026-10-06T00:01:00Z'));
    assert.equal(Date.parse(body.successes.find((row:Record<string,unknown>)=>row.platform==='demae_can').completed_at),Date.parse('2026-10-06T00:02:00Z'));
    assert.deepEqual(body.jobHistory.map((row:Record<string,unknown>)=>row.id).sort(),['capture-uber','current-demae_can','current-rocket_now','menu-demae','menu-rocket']);
    for(const platform of ['rocket_now','demae_can'])assert.equal(body.jobs.find((row:Record<string,unknown>)=>row.platform===platform).status,'processing');
    assert.equal(f.h.signals.length,0);assert.equal(f.h.reconciliations.length,0);
  }finally {await f.db.close();}
});

test('GET excludes wrong command/authority/platform and foreign scopes from both menu data sets',sqlTestOptions,async()=>{
  const f=await getFixture();try {
    await f.add({id:'valid-menu'});
    const sourceId=currentSource.id;
    const invalid=[
      {type:'audit_inventory'}, {type:'set_inventory_availability'},
      {payload:{sourceId,authoritativePublication:false}}, {payload:{sourceId}},
      {payload:{sourceId,authoritativePublication:'true'}}, {payload:{sourceId,authoritativePublication:1}},
      {payload:{sourceId,authoritativeSource:true}},
      {platform:'uber_eats'}, {platform:'unknown-platform'},
      {platform:'rocket_now',type:'capture_menu_snapshot',payload:{sourceId,authoritativeSource:true}},
      {platform:'uber_eats',type:'capture_menu_snapshot',payload:{sourceId,authoritativePublication:true}},
      {storeId:'different-store'}, {payload:{sourceId:'different-source',authoritativePublication:true}}
    ];
    for(const [index,patch] of invalid.entries())await f.add({id:`invalid-${index}`,createdAt:'2026-10-06T04:40:00Z',completedAt:'2026-10-06T04:40:24Z',...patch});
    await f.add({id:'valid-failure',status:'failed',createdAt:'2026-10-06T04:41:00Z'});
    await f.add({id:'incomplete-success',completedAt:null,createdAt:'2026-10-06T04:42:00Z'});
    const body=await f.state();
    assert.deepEqual(body.successes.map((row:Record<string,unknown>)=>[row.platform,row.revision]),[['rocket_now','38']]);
    assert.deepEqual(body.jobHistory.map((row:Record<string,unknown>)=>row.id),['incomplete-success','valid-failure','valid-menu']);
    assert.equal(body.jobs.length,1);
  }finally {await f.db.close();}
});

test('actual menu completion wins over audits and has deterministic completion/creation/ID ordering',sqlTestOptions,async()=>{
  const f=await getFixture();try {
    await f.add({id:'old-menu'});
    await f.add({id:'audit-later',type:'audit_inventory',createdAt:'2026-10-06T04:40:00Z',completedAt:'2026-10-06T04:40:24Z'});
    for(const platform of ['rocket_now','demae_can','uber_eats']) {
      const isCapture=platform==='uber_eats';
      for(const [suffix,revision] of [['a',39],['b',40]] as const)await f.add({id:`real-${platform}-${suffix}`,platform,
        type:isCapture?'capture_menu_snapshot':'publish_menu_changes',createdAt:'2026-10-06T04:30:00Z',completedAt:'2026-10-06T04:35:00Z',
        payload:{sourceId:currentSource.id,revision,...(isCapture?{authoritativeSource:true}:{authoritativePublication:true})}});
    }
    let body=await f.state();
    assert.equal(body.successes.length,3);assert.ok(body.successes.every((row:Record<string,unknown>)=>row.revision==='40'));
    assert.ok(body.jobs.every((row:Record<string,unknown>)=>String(row.id).endsWith('-b')));
    // Same-revision replay can reuse an older command ID/creation timestamp.
    // Its fresh native completion, not its original creation, is last success.
    await f.add({id:'older-command-fresh-completion',createdAt:'2026-10-05T00:00:00Z',completedAt:'2026-10-06T04:39:00Z',
      payload:{sourceId:currentSource.id,revision:41,authoritativePublication:true}});
    body=await f.state();assert.equal(body.successes.find((row:Record<string,unknown>)=>row.platform==='rocket_now').revision,'41');
    assert.equal(f.h.adaptations.length,0);assert.equal(f.h.reconciliations.length,0);assert.equal(f.h.signals.length,0);
  }finally {await f.db.close();}
});

test('store-scoped approval saves the operator and queues one fresh source capture',sqlTestOptions,async()=>{
  const f=await getFixture(true);try {
    const before=await f.state();
    assert.equal(before.source.storeOnlyRemovalEnabled,true);
    assert.equal(before.source.storeOnlyRemovalRequired,true);
    assert.equal(before.source.reviewCaptureStatus,undefined);
    assert.equal(before.source.store_name,'Test store');
    assert.equal(before.source.publish_config,undefined);
    const approval={action:'approve-removal-for-store',brandId:'brand-id',storeId:f.source.store_id,reviewToken:f.review.token};
    const response=await f.h.post(request(approval));
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{approved:true,queued:1});
    const {rows:[capture]}=await f.db.query('select id,store_id,platform,command_type,payload,available_at from local_bridge_commands');
    assert.equal(capture.store_id,f.source.store_id);
    assert.equal(capture.platform,'uber_eats');
    assert.equal(capture.command_type,'capture_menu_snapshot');
    assert.equal(capture.payload.sourceId,f.source.id);
    assert.equal(capture.payload.expectedUberStoreUuid,f.source.uberStoreId);
    assert.equal(capture.payload.reviewToken,f.review.token);
    assert.ok(new Date(capture.available_at).getTime()>=Date.parse(f.review.observedAt)+60_000);
    const {rows:[current]}=await f.db.query('select revision,publish_config from menu_uber_sources');
    assert.equal(current.revision,f.review.revision);
    const stored=current.publish_config.removalReview;
    assert.equal(stored.approvedAt,undefined);
    assert.equal(stored.storePublication.storeId,f.source.store_id);
    assert.equal(stored.storePublication.expectedCaptureId,capture.id);
    assert.equal(stored.storePublication.approvedBy,'operator-id');
    assert.deepEqual(f.h.signals,[`available:${f.source.store_id}`]);
    assert.equal((await f.state()).source.removalReview.storePublication.failed,undefined);
    assert.equal((await f.h.post(request(approval))).status,409);
    assert.equal((await f.db.query('select id from local_bridge_commands')).rows.length,1);
    await f.db.query(`update local_bridge_commands set status='failed' where id=$1`,[capture.id]);
    assert.equal((await f.state()).source.removalReview.storePublication.failed,true);
    assert.equal((await f.h.post(request(approval))).status,200);
    const {rows:captures}=await f.db.query('select status from local_bridge_commands order by status');
    assert.deepEqual(captures,[{status:'failed'},{status:'pending'}]);
  }finally {await f.db.close();}
});

test('store-scoped approval rejects stale tokens, foreign stores, and active work',sqlTestOptions,async()=>{
  const f=await getFixture(true);try {
    const approval={action:'approve-removal-for-store',brandId:'brand-id',storeId:f.source.store_id,reviewToken:f.review.token};
    for(const patch of [{storeId:'foreign-store'},{reviewToken:'stale-token'},{action:'approve-removal'}])
      assert.equal((await f.h.post(request({...approval,...patch}))).status,409);
    await f.db.exec(`update menu_uber_sources set publish_config=jsonb_set(publish_config,'{demae_can,manualOnly}','true')`);
    assert.equal((await f.state()).source.storeOnlyRemovalEnabled,false);
    assert.equal((await f.h.post(request(approval))).status,409);
    await f.db.exec(`update menu_uber_sources set publish_config=jsonb_set(publish_config,'{demae_can,manualOnly}','false')`);
    const activeId=randomUUID();
    await f.add({id:activeId,status:'processing',payload:{sourceId:f.source.id,revision:f.review.revision}});
    assert.equal((await f.h.post(request(approval))).status,409);
    const {rows:[current]}=await f.db.query('select revision,publish_config from menu_uber_sources');
    assert.equal(current.revision,f.review.revision);
    assert.deepEqual(current.publish_config.removalReview,f.review);
    assert.deepEqual((await f.db.query('select id from local_bridge_commands')).rows,[{id:activeId}]);
    assert.deepEqual(f.h.signals,[]);
  }finally {await f.db.close();}
});


test('scoped rebuild requires both exact platform tasks to have stopped before writing',sqlTestOptions,async()=>{
  const f=await getFixture(true);
  try {
    const approval={action:'approve-removal-for-store',brandId:'brand-id',storeId:f.source.store_id,reviewToken:f.review.token};
    assert.equal((await f.h.post(request(approval))).status,200);
    const {rows:[capture]}=await f.db.query("select id from local_bridge_commands where command_type='capture_menu_snapshot'");
    await f.db.query("update local_bridge_commands set status='succeeded' where id=$1",[capture.id]);
    await f.db.query("update menu_uber_sources set publish_config=jsonb_set(publish_config,'{removalReview,storePublication,queuedAt}',to_jsonb(now()))");
    const payload={sourceId:f.source.id,revision:39,authoritativePublication:true,
      storePublication:{token:f.review.token,expectedCaptureId:capture.id}};
    const rocketId=randomUUID(),demaeId=randomUUID();
    await f.add({id:rocketId,status:'failed',payload});
    await f.add({id:demaeId,platform:'demae_can',status:'failed',payload,
      result:{demaeVpsFailure:{state:'confirmed_failed'},demaeVpsWriteGrantedAt:'old-grant'}});
    await f.db.query("update local_bridge_commands set last_error=case platform when 'rocket_now' then 'uber_authority_preflight_blocked:2' else 'demae_vps_confirmed_failed' end where id in ($1,$2)",[rocketId,demaeId]);
    assert.equal((await f.h.post(request(approval))).status,409,'a write grant cannot be replayed');
    await f.db.query("update local_bridge_commands set result=result-'demaeVpsWriteGrantedAt',status='succeeded' where id=$1",[demaeId]);
    assert.equal((await f.h.post(request(approval))).status,409,'a completed sibling is not rebuilt');
    await f.db.query("update local_bridge_commands set status='failed' where id=$1",[demaeId]);
    assert.equal((await f.state()).source.removalReview.storePublication.preflightFailed,true);
    assert.equal((await f.h.post(request(approval))).status,200);
    const {rows:[updated]}=await f.db.query("select publish_config->'removalReview'->'storePublication' as approval from menu_uber_sources");
    assert.notEqual(updated.approval.expectedCaptureId,capture.id);
    assert.equal(updated.approval.queuedAt,undefined);
    assert.equal((await f.h.post(request(approval))).status,409,'rebuild reserves one capture');
  }finally{await f.db.close();}
});

async function addDemaeCooldown(f:Awaited<ReturnType<typeof getFixture>>) {
  const captureId=randomUUID(),probeId=randomUUID(),jobId=randomUUID(),rocketId=randomUUID();
  const deviceId=fullDemaePolicy.vpsFull.deviceId;
  const merchant=shimizuDemaeOrderSource;
  const nativeAccount={merchantId:merchant.merchantId,menuPatternCode:merchant.menuPatternCode,draftPatternCode:'0001'};
  const approval={storeId:f.source.store_id,expectedCaptureId:captureId,approvedAt:new Date().toISOString(),
    approvedBy:'operator-id',queuedAt:new Date().toISOString()};
  const payload={...nativeAccount,selectionPolicy:merchant.selectionPolicy,sourceId:f.source.id,brandId:'brand-id',
    storeId:f.source.store_id,platformKey:'demae_can',revision:f.review.revision,authoritativePublication:true,
    storePublication:{storeId:approval.storeId,expectedCaptureId:captureId,queuedAt:approval.queuedAt,
      token:f.review.token,hash:f.review.hash},targets:[]};
  const cooldownFailure={version:1,state:'confirmed_failed',reason:'demae_can_login_cooldown'};
  await f.db.query("update menu_uber_sources set publish_config=jsonb_set(publish_config,'{removalReview,storePublication}',$1)",[JSON.stringify(approval)]);
  await f.add({id:captureId,platform:'uber_eats',type:'capture_menu_snapshot',
    payload:{sourceId:f.source.id,authoritativeSource:true,expectedUberStoreUuid:f.source.uberStoreId}});
  await f.add({id:probeId,platform:'demae_can',type:'bridge_read_probe',payload:{deviceId},result:{...nativeAccount,
    shopId:shimizuDemaeOrderGroup.shopId,demaeFullVersion:1,itemCount:25,optionCount:300}});
  await f.db.query('update local_bridge_commands set claimed_by_device_id=$1 where id=$2',[deviceId,probeId]);
  await f.db.query("insert into local_bridge_devices values($1,$2,'desktop_vps',now(),true,'{\"demaeFullVersion\":1}')",[deviceId,f.source.store_id]);
  await f.db.query("insert into local_bridge_execution_routes values($1,'demae_can',$2,$3,true)",[f.source.store_id,deviceId,probeId]);
  await f.add({id:rocketId,status:'succeeded',payload:{...payload,platformKey:'rocket_now'}});
  await f.add({id:jobId,platform:'demae_can',status:'failed',payload,result:{demaeVpsFailure:cooldownFailure}});
  await f.db.query(`update local_bridge_commands set status='failed',claimed_by_device_id=$1,claimed_at=now()-interval '3 minutes',
    completed_at=now()-interval '2 minutes',last_error='demae_vps_confirmed_failed',attempts=1,idempotency_key=$2
    where id=$3`,[deviceId,'original-key',jobId]);
  const retryBody={action:'retry-demae-vps',brandId:'brand-id',jobId,storeId:f.source.store_id,language:'zh'};
  const retryAvailable=async()=>{
    const value=await f.state();
    return value.jobs.find((row:{id:string})=>row.id===jobId)?.scopedRetry;
  };
  return {jobId,rocketId,deviceId,payload,retryBody,retryAvailable};
}

test('a verified scoped Demae cooldown requeues only the original Tokyo command',sqlTestOptions,async()=>{
  const f=await getFixture(true);
  try {
    const {jobId,rocketId,payload,retryBody,retryAvailable}=await addDemaeCooldown(f);
    assert.equal(await retryAvailable(),'demae_login_cooldown');
    assert.equal((await f.h.post(request({...retryBody,storeId:randomUUID()}))).status,409);
    const response=await f.h.post(request(retryBody));
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{queued:1,blocked:[],jobs:[{id:jobId,platform:'demae_can'}]});
    assert.equal((await f.h.post(request(retryBody))).status,409);
    assert.deepEqual(f.h.signals,[`available:${f.source.store_id}`]);
    const {rows:[job]}=await f.db.query('select * from local_bridge_commands where id=$1',[jobId]);
    const {manualRetryAt,...original}=job.payload;
    assert.ok(Number.isFinite(Date.parse(manualRetryAt)));
    assert.deepEqual(original,payload);
    assert.deepEqual({status:job.status,key:job.idempotency_key,result:job.result,attempts:job.attempts,claimed:job.claimed_by_device_id},
      {status:'pending',key:'original-key',result:{},attempts:0,claimed:null});
    assert.equal((await f.db.query('select status from local_bridge_commands where id=$1',[rocketId])).rows[0].status,'succeeded');
    assert.equal(await retryAvailable(),null);
  }finally{await f.db.close();}
});

test('scoped Demae cooldown cannot retry a grant, changed route, or superseded approval',sqlTestOptions,async()=>{
  const f=await getFixture(true);
  try {
    const {jobId,deviceId,retryBody,retryAvailable}=await addDemaeCooldown(f);
    const blocked=async()=>{
      assert.equal(await retryAvailable(),null);
      assert.equal((await f.h.post(request(retryBody))).status,409);
    };
    await f.db.query("update local_bridge_commands set result=result||'{\"demaeVpsWriteGrantedAt\":\"prior\"}' where id=$1",[jobId]);
    await blocked();
    await f.db.query("update local_bridge_commands set result=result-'demaeVpsWriteGrantedAt',claimed_by_device_id=$2 where id=$1",[jobId,randomUUID()]);
    await blocked();
    await f.db.query("update local_bridge_commands set claimed_by_device_id=$2 where id=$1",[jobId,deviceId]);
    await f.db.exec('update local_bridge_execution_routes set execution_enabled=false');
    await blocked();
    await f.db.exec('update local_bridge_execution_routes set execution_enabled=true');
    await f.db.query("update local_bridge_commands set last_error='demae_vps_write_result_unknown' where id=$1",[jobId]);
    await blocked();
    await f.db.query("update local_bridge_commands set last_error='demae_vps_confirmed_failed' where id=$1",[jobId]);
    await f.db.query("update menu_uber_sources set publish_config=jsonb_set(publish_config,'{removalReview,storePublication,expectedCaptureId}',to_jsonb($1::text))",[randomUUID()]);
    await blocked();
    assert.deepEqual(f.h.signals,[]);
  }finally{await f.db.close();}
});

test('scoped Rocket group timeout requeues the same job once, with its mappings',sqlTestOptions,async()=>{
  const f=await getFixture(true);
  try {
    const {jobId:demaeId,rocketId,payload}=await addDemaeCooldown(f);
    const groupId='1467440';
    const rocketPayload={...payload,platformKey:'rocket_now',merchantId:rocketMenuOrderScope.merchantId,
      storePublication:{...payload.storePublication,rocketReadbackVersion:1},
      targets:[{kind:'option_group',sourceKey:'option_group:test',
        mappings:[{externalId:groupId,externalParentId:''}]}]};
    const failure=`merchant_menu_operation_failed:POST:/api/v1/merchant/web/catalog/stores/${rocketMenuOrderScope.merchantId}/options/${groupId}/update:TimeoutError: signal timed out`;
    await f.db.query(`update local_bridge_commands set status='failed',result='{}',attempts=1,
      completed_at=now(),last_error=$1,payload=$2,idempotency_key='rocket-original' where id=$3`,
      [failure,JSON.stringify(rocketPayload),rocketId]);
    const retry={action:'retry-rocket-vps',brandId:'brand-id',jobId:rocketId,storeId:f.source.store_id};
    const retryAvailable=async()=>(await f.state()).jobs.find((row:{id:string})=>row.id===rocketId)?.scopedRetry;
    assert.equal(await retryAvailable(),'rocket_group_timeout');
    await f.db.query("update local_bridge_commands set status='processing' where id=$1",[demaeId]);
    assert.equal(await retryAvailable(),null);
    assert.equal((await f.h.post(request(retry))).status,409);
    await f.db.query("update local_bridge_commands set status='failed' where id=$1",[demaeId]);
    const response=await f.h.post(request(retry));
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{queued:1,blocked:[],jobs:[{id:rocketId,platform:'rocket_now'}]});
    const {rows:[job]}=await f.db.query("select payload,status,idempotency_key from local_bridge_commands where id=$1",[rocketId]);
    const {manualRetryAt,scopedRocketGroupRetryAt,...original}=job.payload;
    assert.ok(Number.isFinite(Date.parse(manualRetryAt)));
    assert.equal(scopedRocketGroupRetryAt,manualRetryAt);
    assert.deepEqual(original,rocketPayload);
    assert.equal(job.idempotency_key,'rocket-original');
    assert.equal(job.status,'pending');
    await f.db.query("update local_bridge_commands set status='failed',attempts=1,completed_at=now(),last_error=$1 where id=$2",[failure,rocketId]);
    assert.equal(await retryAvailable(),null);
    assert.equal((await f.h.post(request(retry))).status,409);
    assert.deepEqual(f.h.signals,[`available:${f.source.store_id}`]);
  }finally{await f.db.close();}
});

test('scoped Demae can recover an ungranted all-held proof once on the updated worker',sqlTestOptions,async()=>{
  const f=await getFixture(true);
  try {
    const {jobId,retryBody,retryAvailable,payload}=await addDemaeCooldown(f);
    const proof={version:1,basis:'uber_public_delivery_card_base',sourceId:payload.sourceId,storeId:payload.storeId,
      revision:payload.revision,observedAt:new Date(Date.now()-9*60_000).toISOString(),
      entries:[{status:'held',reason:'public_delivery_store_unverified'}]};
    const failure={demaeVpsFailure:{version:1,state:'write_result_unknown'},demaeVpsPublicPriceEvidence:proof};
    await f.db.query(`update local_bridge_commands set claimed_at=now()-interval '10 minutes',
      last_error='demae_vps_write_result_unknown',result=$1 where id=$2`,[JSON.stringify(failure),jobId]);
    assert.equal(await retryAvailable(),null);
    assert.equal((await f.h.post(request(retryBody))).status,409);
    await f.db.exec(`update local_bridge_devices set health_status=health_status||'{"demaeVpsGrantRecoveryVersion":1}'`);
    assert.equal(await retryAvailable(),'demae_price_hold');
    await f.db.query(`update local_bridge_commands set result=jsonb_set(result,'{demaeVpsPublicPriceEvidence,entries,0,status}','"quoted"') where id=$1`,[jobId]);
    assert.equal((await f.h.post(request(retryBody))).status,409);
    await f.db.query(`update local_bridge_commands set result=$1::jsonb||'{"demaeVpsWriteGrantedAt":"prior"}' where id=$2`,[JSON.stringify(failure),jobId]);
    assert.equal((await f.h.post(request(retryBody))).status,409);
    await f.db.query('update local_bridge_commands set result=$1 where id=$2',[JSON.stringify(failure),jobId]);
    const response=await f.h.post(request(retryBody));
    assert.equal(response.status,200);
    assert.deepEqual((await response.json()).jobs,[{id:jobId,platform:'demae_can'}]);
    const {rows:[job]}=await f.db.query('select * from local_bridge_commands where id=$1',[jobId]);
    const {scopedDemaePriceRetryAt,manualRetryAt,...original}=job.payload;
    assert.equal(scopedDemaePriceRetryAt,manualRetryAt);
    assert.deepEqual(original,payload);
    assert.equal(job.idempotency_key,'original-key');
    await f.db.query(`update local_bridge_commands set result=$1,status='failed',attempts=1,
      claimed_by_device_id=$2,claimed_at=now()-interval '10 minutes',completed_at=now()-interval '2 minutes',
      last_error='demae_vps_write_result_unknown' where id=$3`,[JSON.stringify(failure),fullDemaePolicy.vpsFull.deviceId,jobId]);
    assert.equal(await retryAvailable(),null);
    assert.equal((await f.h.post(request(retryBody))).status,409);
  }finally{await f.db.close();}
});

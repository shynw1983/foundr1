// Actual authenticated relay route and PostgreSQL query execution in an isolated database.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';

const require=createRequire(import.meta.url);
const ts=require('typescript');
const {PGlite}=await import(process.env.FOUNDR1_PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite();
const sourceRoot=new URL(process.env.FOUNDR1_TEST_SOURCE_ROOT||'../../',import.meta.url);

const schema=readFileSync(new URL('db/schema.sql',sourceRoot),'utf8');
for(const name of ['store_relay_stations','store_relay_devices','store_relay_print_jobs','pos_cash_sessions','pos_store_settings']){
  const create=schema.match(new RegExp('create table if not exists '+name+' \\([\\s\\S]*?\\n\\);'));
  assert.ok(create,name);
  await db.exec(create[0].replace(/references\s+[\w.]+\s*\([^)]*\)(?:\s+on\s+delete\s+(?:cascade|set\s+null|restrict|no\s+action))?/gi,''));
  for(const alter of schema.matchAll(new RegExp('alter table '+name+' add column[^;]*;','g'))){
    await db.exec(alter[0].replace(/references\s+[\w.]+\s*\([^)]*\)(?:\s+on\s+delete\s+(?:cascade|set\s+null|restrict|no\s+action))?/gi,''));
  }
}
const stationId='abb94180-e2a2-426c-a585-3bd9130baf40';
const storeId='2626f4db-0eb0-448a-a83c-1917f102f02d';
const weighingId='16ecc39b-ceb0-480c-9090-b50d7c9d1774';
const token='A'.repeat(43);
const hash=createHash('sha256').update(token).digest('hex');
await db.query("insert into store_relay_stations(id,store_id,name,enabled,scale_enabled,owner_until,epoch,scale_session) values($1,$2,'Relay test',true,true,clock_timestamp()+interval '5 minutes',29,$3)",[stationId,storeId,weighingId]);
await db.query('insert into store_relay_devices(station_id,token_hash) values($1,$2)',[stationId,hash]);
await db.query("insert into pos_cash_sessions(store_id,business_date,status) values($1,current_date,'open')",[storeId]);

function statement(strings,...values){
  const params=[];
  const text=strings.reduce((result,part,index)=>{
    const value=values[index];
    if(index===values.length)return result+part;
    if(value?.unsafeSql)return result+part+value.unsafeSql;
    params.push(value);
    return result+part+'$'+params.length;
  },'');
  return {text,params,then(resolve,reject){return execute(this,db).then(resolve,reject);}};
}
async function execute(query,connection){
  return (await connection.query(query.text,query.params)).rows;
}
const sql=Object.assign(statement,{
  unsafe:unsafeSql=>({unsafeSql}),
  transaction:queries=>db.transaction(async connection=>{
    const results=[];
    for(const query of queries)results.push(await execute(query,connection));
    return results;
  }),
});
const realtime={key:'test',cluster:'ap3',channel:'private-store-relay-'+stationId};
let availableRealtime;
const modules={
  db:{sql},
  'foundr1-traffic-diagnostics':{annotateTraffic(){},withTrafficDiagnostics:(_,fn)=>fn},
  'store-order-access':{},
  'store-relay-realtime':{storeRelayRealtimeConfig:()=>availableRealtime},
  'store-relay-print-policy':{},
  'pos-print-document-ledger':{},
  'store-relay-scale-diagnostics':{acceptScaleDiagnostics:async()=>undefined,recordScaleFault(){}},
};
function load(path){
  const exports={};
  const text=readFileSync(new URL(path,sourceRoot),'utf8');
  runInNewContext(ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
    exports,Request,Response,URL,console,performance,
    require(name){
      if(name.startsWith('node:'))return require(name);
      const key=name.split('/').at(-1);
      if(!Object.hasOwn(modules,key))modules[key]=load('lib/'+key+'.ts');
      return modules[key];
    }
  });
  return exports;
}
const api=load('app/api/store/device-relay/agent/route.ts');
const request=(body,credential=token)=>api.POST(new Request('https://relay.invalid/api',{
  method:'POST',headers:{'Content-Type':'application/json',...(credential?{Authorization:'Bearer '+credential}:{})},body:JSON.stringify(body),
}));
const heartbeat={action:'heartbeat',status:{scale:'connected',scaleTareVersion:1,scaleClockVersion:1}};
try {
  const legacy=await request({action:'heartbeat',status:{scale:'connected'}});
  assert.equal(legacy.status,200);
  assert.equal((await legacy.json()).station.scaleServerNowMs,undefined);

  for(const credential of ['', 'B'.repeat(43)]){
    const denied=await request(heartbeat,credential);
    assert.equal(denied.status,401);
    assert.equal((await denied.json()).station,undefined);
  }

  const sent=Date.now();
  const authenticated=await request({...heartbeat,stationId:'ignored-untrusted-body-station'});
  assert.equal(authenticated.status,200);
  const {station}=await authenticated.json();
  assert.equal(station.id,stationId);
  assert.equal(station.scale_session,weighingId);
  assert.ok(Number.isSafeInteger(station.scaleServerNowMs));
  assert.ok(station.scaleServerNowMs>=sent&&station.scaleServerNowMs<=Date.now());
  availableRealtime=realtime;
  const pilot=await request({...heartbeat,status:{...heartbeat.status,realtimeVersion:1}});
  assert.equal(pilot.status,200);
  const {station:pilotStation}=await pilot.json();
  assert.deepEqual(pilotStation.realtime,realtime);
  assert.ok(pilotStation.scaleServerNowMs>=station.scaleServerNowMs);
  console.log('PASS scoped clock handshake, legacy behavior, realtime and wrong credential denial');

  // The monotonic conversion supplies the original Q time. One real sample is
  // deliberately earlier than the authenticated heartbeat to verify preservation.
  const reading={action:'reading',line:'ST,+000300.0  g\r\n',sequence:0,epoch:29,scaleSession:weighingId};
  const measuredAt=station.scaleServerNowMs-330;
  const accepted=await request({...reading,measuredAt});
  assert.equal(accepted.status,200,JSON.stringify(await accepted.clone().json()));
  const [stored]=(await db.query('select scale_received_at,scale_sequence from store_relay_stations where id=$1',[stationId])).rows;
  assert.equal(new Date(stored.scale_received_at).getTime(),measuredAt);
  assert.equal(Number(stored.scale_sequence),0);
  for(const measuredAt of [Date.now()-6000,Date.now()+3000]){
    const denied=await request({...reading,sequence:1,measuredAt});
    assert.equal(denied.status,409,'Existing freshness bounds still apply with the clock contract enabled.');
  }
  console.log('PASS original Q timestamp is persisted; stale and future samples still rejected');
} finally {
  await db.close();
}

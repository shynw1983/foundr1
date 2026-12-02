import test from 'node:test';
import assert from 'node:assert/strict';
import {AuthorityNativeDriver} from '../src/uber-authority-native-driver.mjs';
import {runUberAuthorityPublication} from '../src/uber-authority-runner.mjs';

const target=(kind,id,fields={})=>({kind,sourceKey:`${kind}:${id}`,targetId:id,name:`native-${id}`,
 price:kind==='item'?200:null,description:'',sortOrder:0,marker:'FS0123456789abcd',mappings:[{externalId:id}],...fields});

function fixture() {
 const payload={authoritativePublication:true,platformKey:'rocket_now',merchantId:'118575',revision:92,
  sourceId:'87e2dfe2-a0a8-4a1a-b6ab-29d552e155ff',storeId:'ed6c3b1f-e68a-4cbd-92e2-06a800eb7183',
  newItemsHidden:true,imagePolicy:'read_only',targets:[
   target('category','1652420'),target('category','1652419',{sortOrder:1}),
   target('item','10059490',{parentId:'1652420',price:250}),target('item','10059495',{parentId:'1652420',sortOrder:1}),
   target('item','10059481',{readbackOnly:true,archived:true,price:null,mappings:[{externalId:'sub_checkbox_1652420_10059481'}]}),
   target('item','10059485',{readbackOnly:true,archived:true,price:null}),
  ]};
 payload.storePublication={storeId:payload.storeId,token:'11111111-1111-4111-8111-111111111111',hash:'a'.repeat(64),
  expectedCaptureId:'22222222-2222-4222-8222-222222222222',queuedAt:'2026-12-02T10:00:00.000Z'};
 const menus=[{menuId:1652420,menuName:'native-1652420',dishes:[{dishId:10059490},{dishId:10059481},{dishId:10059495}]},
  {menuId:1652419,menuName:'native-1652419',dishes:[]}];
 const dish=(dishId,displayStatus)=>({dishId,dishName:`native-${dishId}`,salePrice:200,description:'',displayStatus,
  mappingMenus:[{menuId:1652420}],options:[],targetAvailableTime:'2026-12-03T00:00:00+09:00'});
 const dishes=new Map([dish(10059481,'NOT_EXPOSE'),dish(10059490,'SOLD_OUT_TODAY'),dish(10059495,'ON_SALE')]
  .map(value=>[String(value.dishId),value]));
 const driver=new AuthorityNativeDriver({},payload),reads=[],writes=[],progress=[];
 driver.client.catalog=async()=>{reads.push('catalog');return {menus:structuredClone(menus),groups:[]};};
 driver.client.detail=async id=>{reads.push(String(id));return structuredClone(dishes.get(String(id)));};
 driver.client.updateDish=async(id,patch)=>{writes.push({id,patch});dishes.get(id).salePrice=patch.price;};
 driver.client.reorderCategoryItems=async()=>{throw Error('unexpected native category item write');};
 const run=()=>runUberAuthorityPublication(payload,driver,async row=>progress.push(row));
 return {payload,driver,menus,dishes,reads,writes,progress,run};
}

test('scoped Rocket publication observes hidden and absent archived mappings without retirement or stock writes',async()=>{
 const {driver,dishes,writes,progress,run}=fixture();
 const before=structuredClone(dishes.get('10059481'));
 driver.retire=async()=>{throw Error('readback-only targets must skip the retire loop');};
 const result=await run();
 assert.deepEqual(writes,[{id:'10059490',patch:{name:'native-10059490',price:250,description:''}}]);
 assert.equal(dishes.get('10059490').displayStatus,'SOLD_OUT_TODAY');
 assert.deepEqual(dishes.get('10059481'),before);
 assert.equal(result.observations.find(row=>row.externalId==='sub_checkbox_1652420_10059481')?.hidden,true);
 assert.deepEqual(result.observations.find(row=>row.externalId==='10059485'),{sourceKey:'item:10059485',externalId:'10059485',exists:false});
 assert.ok(!progress.some(row=>row.phase==='retiring'));
});

test('visible, sold out, unreadable, or wrongly identified historical dishes fail before unrelated writes',async()=>{
 for(const status of ['ON_SALE','SOLD_OUT_TODAY',null,'wrong-id']) {
  const {payload,menus,dishes,writes,run}=fixture();
  // Also prove the guard examines every bound occurrence of a logical target.
  payload.targets[4].mappings.push(...payload.targets.pop().mappings);
  menus[1].dishes.push({dishId:10059485});
  dishes.set('10059485',{...dishes.get('10059481'),dishId:status==='wrong-id'?10059500:10059485,displayStatus:status});
  await assert.rejects(run,status==='wrong-id'?/readback_item_identity_mismatch/:/readback_only_item_not_hidden/);
  assert.deepEqual(writes,[]);
 }
});

test('fresh final observations still block a historical dish that reappears visible',async()=>{
 const {driver,menus,dishes,run}=fixture();
 const beginPhase=driver.beginPhase.bind(driver);
 driver.beginPhase=async(phase,...args)=>{
  if(phase==='verifying') {
   menus.push({menuId:1652421,menuName:'another menu',dishes:[{dishId:10059485}]});
   dishes.set('10059485',{...dishes.get('10059481'),dishId:10059485,displayStatus:'ON_SALE',mappingMenus:[{menuId:1652421}]});
  }
  return beginPhase(phase,...args);
 };
 await assert.rejects(run,/retirement_unverified:item:10059485/);
});

test('a category order write including a readback-only dish fails closed',async()=>{
 const {driver,menus,payload,writes,run}=fixture();
 menus[0].dishes.reverse();
 await assert.rejects(run,/readback_only_category_order_requires_write/);
 assert.deepEqual(writes,[]);
 await driver.beginPhase('categories');
 await assert.rejects(()=>driver.updateRelationships(payload.targets[0]),/readback_only_category_order_requires_write/);
});

test('a second owner of the same physical historical dish fails before writes',async()=>{
 const {payload,writes,run}=fixture();
 payload.targets.push(target('item','duplicate',{archived:true,name:'native-10059481',price:null,mappings:[{externalId:'10059481'}]}));
 await assert.rejects(run,/conflicting_physical_object/);
 assert.deepEqual(writes,[]);
});

test('readback-only targets require the exact Rocket scope and a mapped archived item',async()=>{
 for(const change of [
  ({payload})=>{delete payload.storePublication;},
  ({payload})=>{payload.storePublication.expectedCaptureId='unverified';},
  ({payload})=>{payload.storePublication.storeId='another-store';},
  ({payload})=>{payload.sourceId='another-source';},
  ({payload,driver})=>{payload.platformKey=driver.platform='demae_can';},
  ({payload,driver})=>{payload.merchantId=driver.merchantId='9999';},
  ({payload})=>{payload.targets[4].readbackOnly='true';},
  ({payload})=>{payload.targets[4].kind='option';},
  ({payload})=>{payload.targets[4].archived=false;},
  ({payload})=>{payload.targets[4].quarantined=true;},
  ({payload})=>{payload.targets[4].mappings=[];},
  ({payload})=>{payload.targets[4].mappings=[{externalId:'010059481'}];},
 ]) {
  const state=fixture();change(state);
  await assert.rejects(state.run,/uber_authority_readback_target_invalid/);
  assert.deepEqual(state.reads,[]);
 }
});

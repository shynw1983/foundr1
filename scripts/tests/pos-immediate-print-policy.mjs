// Real print builders with synthetic sale snapshots. No database, native or HTTP calls.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
const source=process.cwd(),require=createRequire(resolve(source,'package.json')),{build,stop}=require('esbuild');
const output=process.argv[2]||'/private/tmp/foundr1-pos-immediate-20261103/evidence/print-policy';await mkdir(output,{recursive:true});
const bundle=await build({stdin:{contents:`export * from './lib/pos-print-document-builder';export * from './lib/store-relay-documents';export * from './lib/pos-item-fulfillment';export * from './lib/pos-serving-policy';export * from './lib/pos-print-jobs';export {normalizePosPrinterSettings} from './lib/pos-printer';`,resolveDir:source,loader:'ts'},bundle:true,write:false,platform:'node',format:'cjs'});const mod={exports:{}};new Function('module','exports','require',bundle.outputFiles[0].text)(mod,mod.exports,require);stop();const api=mod.exports;
const results=[],check=(name,fn)=>{fn();results.push(name)};
const settings=api.normalizePosPrinterSettings({enabled:true,receiptEnabled:true,receiptCopies:1,kitchenEnabled:true,kitchenCopies:1,receiptPrinter:{deviceType:'escpos_network',connectionType:'lan',host:'192.0.2.10',port:9100},kitchenPrinter:{deviceType:'escpos_network',connectionType:'lan',host:'',port:9100}});
const sale={pickupCode:'D1234ABCD',orderType:'eat_in',paymentMethod:'cash',amount:1350,subtotalAmount:1350,discountAmount:0,couponDiscountAmount:0,taxAmount:123,taxRate:10,cashTenderedAmount:2000,cashChangeAmount:650,receiptRequested:false,note:'注文メモ',memberLanguage:'ja',printedAt:'2026-11-03T03:00:00.000Z'};
const drink={fulfillmentMode:'immediate',productionType:'drink',itemKind:'drink',brandId:'maamaa',brandName:'まぁ麻',name:'缶ウーロン茶',quantity:1,amount:300,measuredQuantity:null,measuredUnit:'',preparationNote:'',selectedOptions:[]};
const condiment={...drink,productionType:'item',itemKind:'fixed_product',name:'調味料',amount:50};
const bowl={...drink,productionType:'bowl',itemKind:'buildable_product',name:'麻辣湯',amount:1000,measuredQuantity:250,measuredUnit:'g',selectedOptions:[{id:'heat',groupId:'heat',groupName:'辛さ',name:'1'}, {id:'drink',groupId:'drink',groupName:'飲み物',name:'缶ウーロン茶'}],preparationNote:'辛さ控えめ'};
const handmade={...drink,brandId:'nanacha',brandName:'nanacha',name:'手作りミルクティー',fulfillmentMode:undefined,amount:500};
const docs=(items,tickets=[],opts=settings,mode='auto')=>api.buildPosPrintDocumentSnapshots(opts,'Fixture',sale,items,tickets,mode);
check('Only explicit standalone immediate setting bypasses preparation',()=>{assert.equal(api.getPosItemFulfillmentMode(drink),'immediate');assert.equal(api.getPosItemFulfillmentMode(handmade),'prepare');assert.equal(api.getPosItemFulfillmentMode({...drink,fulfillmentMode:'unknown'}),'prepare');assert.equal(api.getPosItemFulfillmentMode(bowl),'prepare')});
const instant=docs([drink,condiment]);
check('Instant-only sale generates receipt and no preparation document',()=>{assert.deepEqual(instant.map(d=>d.kind),['receipt']);assert.equal(instant[0].requested,true);assert.equal(instant[0].payload.order.items.length,2);assert.equal(instant[0].payload.order.pickupCode,sale.pickupCode);assert.match(instant[0].label,/^会計番号 D1234ABCD レシート/)});
check('Instant receipt preserves all customer-facing amounts and lines',()=>{assert.equal(instant[0].payload.order.totalAmount,1350);assert.equal(instant[0].payload.order.items[0].amount,300);assert.equal(instant[0].payload.order.items[1].amount,50);assert.equal(instant[0].payload.order.cashChangeAmount,650)});
check('No-print setting keeps accounting snapshot without requesting paper',()=>{const xs=docs([drink],[],settings,'none');assert.equal(xs.length,1);assert.equal(xs[0].requested,false);assert.equal(xs[0].payload.printer.openCashDrawer,false)});
check('Immediate standalone items cannot create stray pickup tickets',()=>{const xs=docs([drink],[{itemIndex:0,pickupCode:'999'}]);assert.deepEqual(xs.map(x=>x.kind),['receipt']);assert.equal(xs[0].payload.order.items[0].name,'缶ウーロン茶');assert.equal(api.offlineServingTickets([drink,condiment],'O1').length,0)});
const mixed=docs([bowl,drink],[{itemIndex:0,pickupCode:'001',itemId:'bowl-one'}]);
check('Mixed bowl and instant sale keeps only three bowl roles plus all-lines receipt',()=>{assert.deepEqual(mixed.map(d=>d.kind),['kitchen','finishing','pickup','receipt']);assert(mixed.slice(0,3).every(d=>d.payload.order.items.length===1&&d.payload.order.items[0].name==='麻辣湯'));assert.equal(mixed[3].payload.order.items.length,2);assert.equal(mixed[3].payload.order.items[1].name,'缶ウーロン茶')});
check('Parent-bowl linked drinks and flavor selections remain on preparation ticket',()=>{assert(mixed[0].payload.order.items[0].options.some(x=>x.includes('飲み物: 缶ウーロン茶')));assert(mixed[0].payload.order.items[0].options.some(x=>x.includes('辛さ: 1')));assert.equal(mixed[0].payload.order.note,'辛さ控えめ / 注文メモ')});
check('Prepared nanacha drink still generates kitchen document by default',()=>{const xs=docs([handmade,drink]);assert.deepEqual(xs.map(d=>d.kind),['kitchen','receipt']);assert.deepEqual(xs[0].payload.order.items.map(x=>x.name),['手作りミルクティー']);assert.equal(xs[0].payload.order.totalAmount,500);assert.equal(xs[1].payload.order.items.length,2)});
check('Legacy items without fulfillment mode retain preparation printing',()=>{assert.equal(docs([{...condiment,fulfillmentMode:undefined}])[0].kind,'kitchen')});
check('Relay instant-only receipt ignores unrelated kitchen destination gate',()=>{const xs=api.buildRelayDocuments(settings,'Fixture',sale,[drink,condiment],[]);assert.deepEqual(xs.map(d=>d.kind),['receipt']);assert.equal(xs[0].payload.order.items.length,2)});
check('Relay with only kitchen enabled produces no immediate-only document or printer gate',()=>{assert.deepEqual(api.buildRelayDocuments({...settings,receiptEnabled:false},'Fixture',sale,[drink],[]),[])});
check('Relay still requires a kitchen destination for an actually prepared standalone drink',()=>{assert.throws(()=>api.buildRelayDocuments(settings,'Fixture',sale,[handmade,drink],[]),/厨房プリンター/)});
check('Relay mixed bowl/instant keeps bowl options and all receipt lines',()=>{const xs=api.buildRelayDocuments(settings,'Fixture',sale,[bowl,drink],[{itemIndex:0,pickupCode:'001'}]);assert.deepEqual(xs.map(d=>d.kind),['kitchen','kitchen','pickup','receipt']);assert.equal(xs[0].payload.order.items[0].name,'麻辣湯');assert(xs[0].payload.order.items[0].options.includes('飲み物: 缶ウーロン茶'));assert.equal(xs[3].payload.order.items.length,2)});
check('Relay preparation amounts exclude the immediate standalone item',()=>{const configured={...settings,kitchenPrinter:{...settings.receiptPrinter}};const xs=api.buildRelayDocuments(configured,'Fixture',sale,[handmade,drink],[]);assert.equal(xs[0].payload.order.totalAmount,500);assert.equal(xs[1].payload.order.totalAmount,1350)});
check('Document building never mutates submitted sale or menu snapshots',()=>{const input={sale:structuredClone(sale),items:[structuredClone(bowl),structuredClone(drink)]},before=JSON.stringify(input);docs(input.items,[{itemIndex:0,pickupCode:'001'}]);assert.equal(JSON.stringify(input),before)});
const noodle={...condiment,fulfillmentMode:'prepare',posTicketMode:'kitchen_only',name:'板春雨50g',quantity:2,amount:400};
const otherNoodle={...noodle,name:'細春雨50g',quantity:1,amount:200};
const rice={...condiment,name:'白ご飯',amount:200};
const counter={...settings,kitchenEnabled:false};
check('Standalone noodles group on one counter kitchen document and one receipt',()=>{
  const xs=docs([noodle,otherNoodle,rice,condiment],[],counter);
  assert.deepEqual(xs.map(doc=>[doc.kind,doc.target,doc.requested]),[['kitchen','receipt',true],['receipt','receipt',true]]);
  assert.equal(xs[0].payload.printer.host,'192.0.2.10');
  assert.equal(xs[0].payload.printer.openCashDrawer,false);
  assert.equal(xs[0].payload.order.pickupCode,sale.pickupCode);
  assert.deepEqual(xs[0].payload.order.items.map(item=>[item.name,item.quantity]),[['板春雨50g',2],['細春雨50g',1]]);
  assert.deepEqual(xs[1].payload.order.items.map(item=>item.name),['板春雨50g','細春雨50g','白ご飯','調味料']);
  assert.deepEqual(api.offlineServingTickets([noodle,rice,condiment],'O1'),[]);
});
check('A mixed order prints the existing bowl roles and an independent noodle kitchen document',()=>{
  const xs=docs([bowl,noodle,rice,condiment],[{itemIndex:0,pickupCode:'001',itemId:'bowl-one'}],counter);
  assert.deepEqual(xs.map(doc=>doc.kind),['kitchen','finishing','pickup','kitchen','receipt']);
  assert.deepEqual(xs.slice(0,3).map(doc=>doc.payload.order.items[0].name),['麻辣湯','麻辣湯','麻辣湯']);
  assert.equal(xs[3].payload.order.items[0].name,'板春雨50g');
  assert.equal(xs[4].payload.order.items.length,4);
  assert.deepEqual(docs([rice,condiment],[],counter).map(doc=>doc.kind),['receipt']);
});
check('A standalone kitchen document follows the counter kitchen role and does not join legacy routing',()=>{
  const disabled={...counter,bowlTickets:{...(counter.bowlTickets||{}),kitchen:{enabled:false,copies:1,template:null,templateVariants:[]}}};
  assert.deepEqual(docs([noodle,rice],[],disabled).map(doc=>doc.requested),[false,true]);
  assert.deepEqual(docs([noodle,rice],[],counter,'none').map(doc=>doc.requested),[false,false]);
  const legacy={...settings,kitchenPrinter:{...settings.receiptPrinter}};
  const mixedLegacy=docs([noodle,handmade],[],legacy);
  assert.deepEqual(mixedLegacy.map(doc=>[doc.kind,doc.target]),[['kitchen','receipt'],['kitchen','kitchen'],['receipt','receipt']]);
  assert.deepEqual(mixedLegacy[1].payload.order.items.map(item=>item.name),['手作りミルクティー']);
});
check('Legacy Android relay uses the same counter-only side ticket and honors receipt settings',()=>{
  const xs=api.buildRelayDocuments(counter,'Fixture',sale,[noodle,rice,condiment],[]);
  assert.deepEqual(xs.map(doc=>doc.kind),['kitchen','receipt']);
  assert.deepEqual(xs[0].payload.order.items.map(item=>item.name),['板春雨50g']);
  assert.deepEqual(xs[1].payload.order.items.map(item=>item.name),['板春雨50g','白ご飯','調味料']);
  assert.deepEqual(api.buildRelayDocuments({...counter,receiptEnabled:false},'Fixture',sale,[noodle,rice],[]).map(doc=>doc.kind),['kitchen']);
  assert.deepEqual(api.buildRelayDocuments(settings,'Fixture',sale,[noodle,rice],[]).map(doc=>doc.kind),['kitchen','receipt']);
});
const standaloneRice={...rice,quantity:2,amount:400};
const paidRice={id:'rice',groupId:'noodles',groupName:'麺',name:'白ご飯',finishingTicketOnly:true,priceDelta:200};
const topping={id:'glass',groupId:'noodles',groupName:'麺',name:'板春雨50g'};
const optionsBowl={...bowl,selectedOptions:[topping,topping,paidRice,paidRice]};
check('Two servings of standalone rice are counter handoff and receipt only',()=>{
  const xs=docs([standaloneRice],[],counter);
  assert.deepEqual(xs.map(x=>x.kind),['receipt']);
  assert.deepEqual(xs[0].payload.order.items.map(i=>[i.name,i.quantity]),[['白ご飯',2]]);
  assert.equal(api.getPosItemFulfillmentMode(standaloneRice),'immediate');
  assert.equal(api.offlineServingTickets([standaloneRice],'O1').length,0);
  assert.deepEqual(api.buildRelayDocuments({...counter,receiptEnabled:false},'Fixture',sale,[standaloneRice],[]),[]);
});
check('Selected rice is printed once on its bowl finishing ticket, never on the kitchen ticket',()=>{
  const config=api.normalizePosPrinterSettings({...settings,bowlTickets:{kitchen:{template:{quantityHighlightGroupIds:['noodles']}},finishing:{template:{showOptions:false,showWeight:false,optionGroupVisibility:{noodles:false}}}}});
  const xs=docs([optionsBowl,noodle,standaloneRice],[{itemIndex:0,pickupCode:'001'}],config);
  assert.deepEqual(xs.map(x=>x.kind),['kitchen','finishing','pickup','kitchen','receipt']);
  const kitchen=xs[0].payload.order.items[0], finish=xs[1].payload.order.items[0];
  assert.deepEqual(kitchen.optionRows?.find(row=>row.quantityPrefix),{text:'板春雨50g',quantityPrefix:2,quantityLabelPrefix:'麺: '});
  assert.ok(kitchen.options.includes('麺: 2x 板春雨50g'));
  assert.ok(!kitchen.options.some(x=>x.includes('白ご飯')));
  assert.deepEqual(finish.options,['麺: 2x 白ご飯']);
  assert.equal(xs[1].payload.kitchenTicketTemplate.showOptions,true);
  assert.equal(xs[3].payload.order.items[0].quantityAtStart,true);
  assert.equal(xs[4].payload.order.items[2].name,'白ご飯');
  assert.ok(xs[4].payload.order.items[0].options.some(x=>x.includes('白ご飯')));
  const relay = api.buildRelayDocuments(config,'Fixture',sale,[optionsBowl,standaloneRice],[{itemIndex:0,pickupCode:'001'}]);
  assert.deepEqual(relay.map(x=>x.payload.documentRole || x.kind),['kitchen','finishing','pickup','receipt']);
  assert.deepEqual(relay[1].payload.order.items[0].options,['麺: 2x 白ご飯']);
});
check('Kitchen topping names are bold for single and multiple portions while finishing and receipts remain plain',()=>{
  const topping={id:'beef',groupId:'topping',groupName:'追加トッピング',name:'国産牛すじ'};
  const single={...topping,id:'shrimp',name:'大海老1匹'};
  const cfg=api.normalizePosPrinterSettings({...settings,bowlTickets:{kitchen:{template:{
    showOptionGroupNames:false,boldOptionGroupIds:['topping'],quantityHighlightGroupIds:['topping']
  }}}});
  const xs=docs([{...bowl,selectedOptions:[single,topping,topping]}],[{itemIndex:0,pickupCode:'001'}],cfg);
  const row=kind=>xs.find(doc=>doc.kind===kind).payload.order.items[0];
  assert.deepEqual(row('kitchen').optionRows,[
    {text:'250g'},
    {text:'大海老1匹',emphasis:'bold'},
    {text:'国産牛すじ',emphasis:'bold',quantityPrefix:2}
  ]);
  assert.deepEqual(row('kitchen').options,['250g','大海老1匹','2x 国産牛すじ']);
  assert.equal(row('finishing').optionRows,undefined);
  assert.equal(row('receipt').optionRows,undefined);
});
const job={id:'offline-receipt',storeId:'store',orderId:'order',label:'会計番号 O1 レシート',kind:'receipt',payload:instant[0].payload,state:'pending',error:''};let printed=0;const saved=[];await api.runPosPrintJobs([job],async j=>saved.push(structuredClone(j)),async()=>{printed++;throw Error('Printer disconnected after unknown send')});check('Unknown offline receipt send remains failed with saved sending evidence',()=>{assert.equal(printed,1);assert.deepEqual(saved.map(j=>j.state),['sending','failed']);assert.equal(job.state,'failed')});await api.runPosPrintJobs([job],async j=>saved.push(structuredClone(j)),async()=>{printed++;return{ok:true}});check('Refreshing or restoring an unknown receipt does not print again',()=>assert.equal(printed,1));
await writeFile(output+'/results.json',JSON.stringify({passed:true,checks:results.length,results,synthetic:true,businessWrites:0,physicalPrints:0},null,2));console.log(JSON.stringify({passed:true,checks:results.length,output}));

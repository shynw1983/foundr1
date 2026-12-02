import {RocketMenuClient} from './rocket-menu-client.mjs';
import {DemaeMenuClient} from './demae-menu-client.mjs';
import {authorityPhysicalId} from './uber-authority-parents.mjs';
import {sameMenuValue} from './merchant-menu-client.mjs';
import {DemaeStagedOption} from './demae-staged-option.mjs';
import {DemaeDraftClient} from './demae-draft-client.mjs';
import {collectDemaeInternalCarriers,readDemaeInternalCarriers} from './demae-internal-carriers.mjs';
import {migrateRocketOption,rocketMigrationIdentity} from './rocket-option-migration.mjs';
import {nativeMenuOrder} from './native-menu-order.mjs';
import {inspectMenuNameContract} from './menu-name-contract.mjs';
import {authorityTargetProgress} from './uber-authority-runner.mjs';

const ordered=rows=>[...rows].sort((a,b)=>a.sortOrder-b.sortOrder);
const equalIds=(a,b)=>sameMenuValue(a.map(String),b.map(String));

const completeDemaeRetirementValue=value=>value!==null&&typeof value==='object'
  &&['hasMore','isContinueNextPage','truncated','isTruncated'].every(key=>!Object.hasOwn(value,key)||value[key]===false);
const demaeRetirementCode=value=>typeof value==='string'&&/^[A-Za-z0-9_-]+$/.test(value);
function validDemaeRetirementPeriod(row) {
  if(row.applyStartDate===undefined&&row.applyEndDate===undefined)return true;
  const parse=value=>{
    if(typeof value!=='string'||!/^\d{4}([/-])\d{2}\1\d{2}$/.test(value))return null;
    const [year,month,day]=value.split(/[/-]/).map(Number);
    const days=[31,year%4===0&&(year%100!==0||year%400===0)?29:28,31,30,31,30,31,31,30,31,30,31];
    return year>0&&month>=1&&month<=12&&day>=1&&day<=days[month-1]?value.replaceAll('/','-'):null;
  };
  const start=parse(row.applyStartDate),end=parse(row.applyEndDate);
  return start!==null&&end!==null&&start<=end;
}
function demaeUnlinkedItemProof(catalog,item,id,chainId) {
  const exactIdentity=(value,expected)=>(typeof value==='string'||typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)&&String(value)===expected;
  if(!demaeRetirementCode(id)||!completeDemaeRetirementValue(item)||Array.isArray(item)
    ||!exactIdentity(item.itemCode,id)||!exactIdentity(item.chainId,chainId)
    ||!Array.isArray(item.categoryItemLinkList)||!completeDemaeRetirementValue(item.categoryItemLinkList)
    ||item.categoryItemLinkList.length!==0||!completeDemaeRetirementValue(catalog?.items)||Array.isArray(catalog.items))return false;
  const validRows=(rows,key)=>{
    if(!Array.isArray(rows)||!completeDemaeRetirementValue(rows))return false;
    const seen=new Set();
    return rows.every(row=>{
      if(!completeDemaeRetirementValue(row)||Array.isArray(row)||!demaeRetirementCode(row[key])
        ||Object.hasOwn(row,'chainId')&&!exactIdentity(row.chainId,chainId)
        ||!validDemaeRetirementPeriod(row)||seen.has(row[key]))return false;
      seen.add(row[key]);return true;
    });
  };
  const categories=catalog.items.categoryList;
  // Scoped native category/item summaries may omit chainId, but a present
  // conflicting or malformed identity never establishes complete absence.
  return validRows(categories,'categoryCode')&&categories.every(category=>
    validRows(category.itemList,'itemCode')&&!category.itemList.some(row=>row.itemCode===id));
}

export class AuthorityNativeDriver {
  constructor(transport,payload) {
    this.platform=payload.platformKey;this.merchantId=String(payload.merchantId);this.payload=payload;
    this.completedContentWrites=new Map();
    this.completePreflightSnapshot=false;
    this.demaeRelationshipSnapshotReusable=false;
    this.client=this.platform==='rocket_now'?new RocketMenuClient(transport,this.merchantId)
      :new DemaeMenuClient(transport,this.merchantId,payload.menuPatternCode,{draftPatternCode:payload.draftPatternCode,draftCarrierItemCode:payload.draftCarrierItemCode});
  }
  id(kind,value){return authorityPhysicalId(this.platform,kind,value,this.merchantId);}
  invalidateDemaePhaseReuse() {
    if(this.platform!=='demae_can')return;
    // Keep the original relationship rows as the concurrent-edit baseline.
    // Only their eligibility for later read-only no-op decisions is revoked.
    this.demaeRelationshipSnapshotReusable=false;
    this.categorySnapshot=undefined;
  }
  assertDemaeOwnedGroupMembers(ids) {
    if(ids.some(id=>!this.payload.targets.some(row=>row.kind==='option'&&!row.quarantined&&this.ids(row).includes(id))))throw Error('uber_authority_unowned_group_member');
  }
  async ensureDemaeRelationshipWriteProof() {
    if(this.platform==='demae_can'&&this.demaeRelationshipWriteProofPending) {
      // Restore the former second complete boundary only if this phase will
      // actually write. No-op checks must not authorize a relationship write.
      this.invalidateDemaePhaseReuse();
      this.demaeRelationshipWriteProofSnapshot=await this.snapshot();
      this.demaeRelationshipWriteProofPending=false;
    }
    return this.demaeRelationshipWriteProofSnapshot;
  }
  ids(target){return target.mappings.map(row=>this.id(target.kind,row.externalId));}
  withRequestProgress(context,operation) {
    return this.client.transport?.withProgress?this.client.transport.withProgress(context,operation):operation();
  }
  withTargetProgress(target,operation) {
    return this.withRequestProgress(authorityTargetProgress(target,this.payload),operation);
  }
  nativeRequestContext(kind,id,name,parentName) {
    const matches=this.payload.targets.filter(target=>target.kind===kind&&this.ids(target).includes(String(id)));
    // Native names are presentation only. An unowned or shared native record
    // never borrows a source identity from a similar name.
    const target=matches.length===1?matches[0]:undefined;
    return {sourceKey:target?.sourceKey,targetKind:kind,targetName:name??target?.name,
      parentName:parentName??(target?authorityTargetProgress(target,this.payload).parentName:undefined)};
  }
  hasCreationCollision(rows,target,{includeMarker=true}={}) {
    return rows.some(row=>row.kind===target.kind&&((includeMarker&&row.name===target.marker)
      ||(row.name===target.name&&!this.isIdentifiedOtherGroupOption(row,target))));
  }
  isDefiniteRejection(error) {
    // Only our own pre-write guard carries this flag. Network errors and
    // missing receipts must never authorize another creation attempt.
    return error?.authorityCreationNotAttempted===true;
  }
  isIdentifiedOtherGroupOption(row,target) {
    if(target.kind!=='option'||!target.parentId)return false;
    const identity=t=>/^option:[^:]+:[^:]+$/.test(t.sourceKey??'')?t.sourceKey.split(':')[2]:null;
    if(!identity(target))return false;
    const owners=this.payload.targets.filter(t=>t.kind==='option'&&this.ids(t).includes(row.id));
    if(owners.length!==1)return false;
    const owner=owners[0];
    if(owner.archived||owner.quarantined||!owner.parentId||owner.parentId===target.parentId
      ||!identity(owner)||identity(owner)===identity(target))return false;
    const group=this.payload.targets.find(t=>t.kind==='option_group'&&t.targetId===owner.parentId&&!t.archived&&!t.quarantined);
    return Boolean(group&&row.parentIds?.length&&row.parentIds.every(id=>this.ids(group).includes(id)));
  }
  groupIds(target){
    const ids=(target.source?.groupIds??[]).flatMap(id=>this.ids(this.payload.targets.find(row=>row.sourceKey===`option_group:${id}`)??{kind:'option_group',mappings:[]}));
    const snapshot=this.relationshipSnapshot??this.contentSnapshot??[];
    const row=snapshot.find(row=>row.kind==='item'&&this.ids(target).includes(row.id));
    const carriers=this.platform==='demae_can'&&row?.staged&&row.hidden?(row.groupIds??[]).filter(id=>snapshot.some(group=>
      group.kind==='option_group'&&group.id===id&&group.internalCarrier===true&&group.carrierItemId===row.id)):[];
    return [...new Set([...ids,...carriers])].filter(id=>!(this.platform==='demae_can'&&snapshot.some(row=>
      row.kind==='option_group'&&row.id===id&&row.staged&&!row.internalCarrier&&row.childIds.length===0)));
  }
  children(target){return ordered(this.payload.targets.filter(row=>!row.archived&&!row.quarantined&&row.parentId===target.targetId));}
  categoryItemIds(target,rows){return this.children(target).filter(child=>child.kind==='item').flatMap(child=>this.ids(child))
    .filter(id=>!rows.some(row=>row.kind==='item'&&row.id===id&&row.staged));}
  readbackItemIds(){return new Set(this.payload.targets.filter(target=>target.readbackOnly===true).flatMap(target=>this.ids(target)));}
  retainedCategoryItemIds(row,rows,{preflight=false}={}){return row.childIds.filter(id=>!this.payload.targets.some(child=>{
    if(!child.archived||child.quarantined||child.kind!=='item'||!this.ids(child).includes(String(id)))return false;
    if(child.readbackOnly===true) {
      const occurrences=this.matches(child,rows,String(id));
      return occurrences.length>0&&occurrences.every(item=>item.hidden===true);
    }
    return preflight||rows.some(item=>item.kind==='item'&&item.id===String(id)&&item.hidden);
  }));}
  categoryIds(){return ordered(this.payload.targets.filter(target=>target.kind==='category'&&!target.archived&&!target.quarantined))
    .flatMap(target=>this.ids(target));}
  ownsItem(id){return this.payload.targets.some(target=>target.kind==='item'&&!target.quarantined&&this.ids(target).includes(String(id)));}
  activeChildIds(target,rows){return this.children(target).flatMap(child=>this.ids(child)).filter(id=>!rows.some(row=>row.kind==='option'&&row.id===id&&row.staged&&row.hidden));}
  managedGroup(id,rows) {
    if(this.platform==='demae_can'&&rows.some(row=>row.kind==='option_group'&&row.id===String(id)&&row.internalCarrier===true))return true;
    if(this.payload.targets.some(group=>group.kind==='option_group'&&this.ids(group).includes(String(id))))return true;
    // The private storage item must not adopt an unrecorded carrier merely
    // because its member is a known option. Require the separate native proof.
    if(this.platform==='demae_can'&&rows.some(row=>row.kind==='item'&&row.id===String(this.payload.draftCarrierItemCode)
      &&row.groupIds.includes(String(id))))return false;
    const group=rows.find(row=>row.kind==='option_group'&&row.id===String(id));
    const migrations=Object.values(this.payload.migrationState??{}).filter(state=>state.fromParentId===String(id)
      &&this.payload.targets.some(target=>target.targetId===state.targetId&&!target.quarantined));
    return Boolean(group&&(group.childIds.length||migrations.length)&&group.childIds.every(childId=>
      this.payload.targets.some(child=>child.kind==='option'&&!child.quarantined&&this.ids(child).includes(String(childId)))
      ||migrations.some(state=>state.fromId===String(childId))));
  }
  hiddenOptionParent(target,rows) {
    if(this.platform!=='rocket_now'||target.kind!=='option')return null;
    const parent=this.payload.targets.find(row=>row.targetId===target.parentId&&row.kind==='option_group'&&!row.archived&&!row.quarantined);
    const ids=parent?this.ids(parent):[];
    return ids.length===1&&rows.filter(row=>row.kind==='option_group'&&row.id===ids[0]).length===1?ids[0]:null;
  }
  async findMarker(marker,target) {
    if(this.platform==='demae_can'&&target.kind==='item') {
      // Demae creations live only in the private draft pattern. Recover them
      // by durable receipt ID; a live marker is a collision, not an adoption.
      const live=await this.client.catalog();
      if(live.items.categoryList.some(category=>(category.itemList??[]).some(item=>item.itemName===marker)))throw Error('uber_authority_marker_already_published');
      return [];
    }
    if(this.platform==='demae_can'&&target.kind==='option') {
      // Unlinked creations are recovered from the durable receipt by ID.
      // A live marker is a collision, never permission to create a duplicate.
      if((await this.client.options()).some(row=>row.optionName===marker))throw Error('uber_authority_marker_already_published');
      return [];
    }
    const rows=await this.snapshot({itemDetails:target.kind==='item'});
    return rows.filter(row=>row.kind===target.kind&&row.name===marker).map(row=>this.creationIdentity(row));
  }
  creationIdentity(row) {
    if(this.platform==='demae_can'&&row.kind==='option'&&row.staged)return {externalId:`itemList_${this.merchantId}${row.id}true`,externalParentId:`stage:${row.parentIds[0]}`,marker:row.name,hidden:row.hidden};
    if(this.platform==='demae_can'&&row.kind==='item'&&row.staged)return {externalId:`itemList_${this.merchantId}${row.id}false`,externalParentId:`draft:${this.payload.draftPatternCode}`,marker:row.name,hidden:row.hidden};
    if(this.platform==='demae_can'&&['category','option_group'].includes(row.kind))return {externalId:row.id,externalParentId:'',marker:row.name,hidden:row.hidden};
    if(this.platform!=='rocket_now')throw Error('uber_authority_creation_identity_unsupported');
    const child=['item','option'].includes(row.kind);
    if(child&&row.parentIds?.length!==1)throw Error('uber_authority_creation_parent_ambiguous');
    return {externalId:child?`sub_checkbox_${row.parentIds[0]}_${row.id}`:row.id,externalParentId:child?row.parentIds[0]:'',marker:row.name,hidden:row.hidden};
  }
  async findById(externalId,target,candidate) {
    if(this.platform==='demae_can') {
      if(target.kind==='item') {
        const actual=await new DemaeDraftClient(this.client.transport,this.merchantId,this.payload.menuPatternCode).assertHiddenItem(this.payload.draftPatternCode,this.id('item',externalId));
        return {externalId,externalParentId:`draft:${this.payload.draftPatternCode}`,marker:actual.itemName,hidden:true};
      }
      if(['category','option_group'].includes(target.kind)) {
        const actual=(await this.snapshot()).find(row=>row.kind===target.kind&&row.id===this.id(target.kind,externalId));
        return actual?this.creationIdentity(actual):null;
      }
      const parent=candidate?.externalParentId??target.mappings.find(row=>row.externalId===externalId)?.externalParentId??this.payload.authorityState?.[target.sourceKey]?.externalParentId;
      if(target.kind!=='option'||!parent?.startsWith('stage:')||parent==='stage:__creating__')return null;
      const actual=await new DemaeStagedOption(this.client).read({optionCode:this.id('option',externalId),groupCode:parent.slice(6),marker:target.marker});
      return {externalId,externalParentId:parent,marker:actual.option.optionName,hidden:actual.hidden};
    }
    const rows=(await this.snapshot({itemDetails:target.kind==='item'})).filter(row=>row.kind===target.kind&&row.id===this.id(target.kind,externalId));
    if(rows.length>1)throw Error('uber_authority_receipt_identity_ambiguous');
    return rows[0]?this.creationIdentity(rows[0]):null;
  }
  async stageOption(target,{receipt,saveReceipt,allowCreate}) {
    if(target.quarantined||target.kind!=='option')throw Error('uber_authority_staging_target_invalid');
    const options=await this.client.options();
    if(!options.length||options.some(row=>row.itemType!=='REDUCED_RATE_NORMAL_ITEM'))throw Error('uber_authority_staging_tax_type_unverified');
    const externalId=id=>`itemList_${this.merchantId}${id}true`;
    const actual=await new DemaeStagedOption(this.client).ensure({marker:target.marker,price:target.price,itemType:'REDUCED_RATE_NORMAL_ITEM',allowCreate,
      receipt:receipt?.externalId?{optionCode:this.id('option',receipt.externalId),groupCode:receipt.externalParentId?.startsWith('stage:')?receipt.externalParentId.slice(6):''}:undefined
    },async row=>saveReceipt({externalId:externalId(row.optionCode),externalParentId:row.groupCode?`stage:${row.groupCode}`:''}));
    return {externalId:externalId(actual.option.optionCode),externalParentId:`stage:${actual.groupCode}`};
  }
  async resumeHidden(target,context) {
    this.invalidateDemaePhaseReuse();
    if(this.platform!=='demae_can'||target.kind!=='option')return null;
    return this.stageOption(target,{...context,allowCreate:false});
  }
  async createHidden(target,context={}) {
    this.invalidateDemaePhaseReuse();
    if(this.platform==='demae_can'&&target.kind==='option')return this.stageOption(target,{...context,allowCreate:true});
    if(this.platform==='demae_can'&&target.kind==='category') {
      const receipt=await this.client.createEmptyCategory(target.marker);
      if(!receipt?.categoryCode)throw Error('uber_authority_category_receipt_missing');
      return {externalId:String(receipt.categoryCode),externalParentId:''};
    }
    if(this.platform==='demae_can'&&target.kind==='item') {
      const actual=await this.client.createHiddenDraftItem(target,async receipt=>context.saveReceipt({externalId:`itemList_${this.merchantId}${receipt.externalId}false`,externalParentId:`draft:${this.payload.draftPatternCode}`}));
      return {externalId:`itemList_${this.merchantId}${actual.itemCode}false`,externalParentId:`draft:${this.payload.draftPatternCode}`};
    }
    if(this.platform==='demae_can'&&target.kind==='option_group') {
      const rows=await this.snapshot();
      const group=await this.client.createStagedGroup({marker:target.marker,optionCodes:this.activeChildIds(target,rows),buttonType:target.source?.max===1?'RADIO':'CHECKBOX'},async id=>context.saveReceipt({externalId:id,externalParentId:''}));
      return {externalId:String(group.detail.optionGroupCode),externalParentId:''};
    }
    const rows=await this.snapshot({itemDetails:target.kind==='item'});
    if(this.platform!=='rocket_now')throw Error('uber_authority_creation_requires_verified_staging');
    if(this.hasCreationCollision(rows,target))throw Object.assign(Error('uber_authority_creation_existing_candidate'),{authorityCreationNotAttempted:true});
    let receipt,parentId='',id;
    if(target.kind==='category') {receipt=await this.client.createCategory(target.marker);id=receipt?.menuId;}
    else if(target.kind==='option_group') {receipt=await this.client.createGroup(target.marker);id=receipt?.optionId;}
    else {
      const parent=this.payload.targets.find(row=>row.targetId===target.parentId);
      const ids=parent?this.ids(parent):[];
      if(ids.length!==1)throw Error('uber_authority_creation_requires_verified_parent');
      parentId=ids[0];
      if(target.kind==='option') {
        if(!this.hiddenOptionParent(target,rows))throw Error('uber_authority_creation_requires_verified_parent');
        receipt=await this.client.createHiddenOption({marker:target.marker,price:target.price,groupId:parentId});id=receipt?.optionItemId;
      } else if(target.kind==='item') {
        if(!rows.some(row=>row.kind==='category'&&row.id===parentId))throw Error('uber_authority_creation_requires_verified_parent');
        receipt=await this.client.createHiddenDish({marker:target.marker,price:target.price,description:target.description,menuId:parentId});id=receipt?.dishId;
      } else throw Error('uber_authority_creation_kind_invalid');
    }
    // Persist the native ID before the marker is renamed. Missing receipts do
    // not authorize retries; the marker protocol still requires a fresh read.
    if(id)return {externalId:parentId?`sub_checkbox_${parentId}_${id}`:String(id),externalParentId:parentId};
    return undefined;
  }
  rocketQuantityLimits(target) {
    const count=this.children(target).length;
    const sourceMax=target.source.max??-1;
    // Native adaptation only caps the number of choices. It must not
    // preserve an accidentally single-choice group or disabled quantities.
    const max=this.payload.selectionPolicy==='preserve_native'&&sourceMax!==-1
      ?Math.min(sourceMax,count):sourceMax;
    return {min:target.source.min,max:count===0&&target.source.min===0?0:max,
      isMultiSelect:count>0&&(sourceMax===-1||sourceMax>1)};
  }
  quantityMatches(target,row) {
    if(target.kind!=='option_group'||target.source?.min===undefined)return true;
    if(this.platform==='demae_can')return this.payload.selectionPolicy==='preserve_native';
    // An unused empty Uber placeholder can still carry a required minimum.
    // Rocket stores these as 0/0. Preserve only verified, unlinked placeholders;
    // never relax a required group used by an item or containing real choices.
    if(this.payload.selectionPolicy==='preserve_native'&&this.children(target).length===0
      &&row.childIds?.length===0&&row.native?.mappingDishCount===0
      &&!(row.native?.mappingDishes??[]).length
      &&!this.payload.targets.some(item=>item.kind==='item'&&!item.archived&&!item.quarantined
        &&(item.source?.groupIds??[]).includes(target.source.id)))
      return row.native?.minSelect===0&&row.native?.maxSelect===0&&row.native?.isMandatory===false;
    const limits=this.rocketQuantityLimits(target),max=limits.max;
    // Rocket normalizes an empty optional group to 0/0. With no source
    // choices this is equivalent, but never accept it for a populated group.
    if(target.source.min===0&&this.children(target).length===0&&row.childIds?.length===0)
      return row.native?.minSelect===0&&row.native?.maxSelect===0&&row.native?.isMandatory===false;
    return row.native?.minSelect===target.source.min&&row.native?.maxSelect===max
      &&row.native?.isMultiSelect===limits.isMultiSelect;
  }
  matches(target,rows,id) {
    const parent=this.payload.targets.find(row=>row.targetId===target.parentId);
    const physical=rows.filter(row=>row.kind===target.kind&&row.id===id);
    if(target.kind!=='option'||target.archived||!parent)return physical;
    const placed=physical.filter(row=>row.parentIds.some(id=>this.ids(parent).includes(id)));
    // A changed parent is a move, not a missing physical product. Keep the
    // actual record visible to structural validation instead of creating a copy.
    return placed.length?placed:physical;
  }
  async snapshot(options={}) {
    return this.withRequestProgress({},()=>this.readSnapshot(options));
  }
  async readSnapshot({itemDetails=true}={}) {
    const c=this.client,remote=await c.catalog(),rows=[];
    if(this.platform==='rocket_now') {
      const readbackIds=this.readbackItemIds();
      const items=[...new Map(remote.menus.flatMap(menu=>menu.dishes??[]).map(item=>[String(item.dishId),item])).values()];
      const details=itemDetails?await Promise.all(items.map(item=>{
        const parents=remote.menus.filter(menu=>(menu.dishes??[]).some(row=>String(row.dishId)===String(item.dishId)));
        return this.withRequestProgress(this.nativeRequestContext('item',item.dishId,item.dishName,parents.length===1?parents[0].menuName:undefined),async()=>{
          const detail=await c.detail(item.dishId),requestedId=String(item.dishId),actualId=String(detail?.dishId);
          if(requestedId!==actualId&&(readbackIds.has(requestedId)||readbackIds.has(actualId)))throw Error(`uber_authority_readback_item_identity_mismatch:${requestedId}`);
          return detail;
        });
      })):[];
      for(const item of details)rows.push({kind:'item',id:String(item.dishId),name:item.dishName,price:Number(item.salePrice),description:item.description??'',hidden:item.displayStatus==='NOT_EXPOSE',
        parentIds:(item.mappingMenus??[]).map(row=>String(row.menuId)),groupIds:(item.options??[]).map(row=>String(row.optionId)),native:item});
      for(const group of remote.groups) {
        rows.push({kind:'option_group',id:String(group.optionId),name:group.optionName,price:null,childIds:(group.optionItems??[]).map(row=>String(row.optionItemId)),hidden:itemDetails?!rows.some(row=>row.kind==='item'&&!row.hidden&&row.groupIds.includes(String(group.optionId))):group.mappingDishCount===0, native:group});
        for(const option of group.optionItems??[])rows.push({kind:'option',id:String(option.optionItemId),name:option.optionItemName,price:Number(option.salePrice),hidden:option.displayStatus==='NOT_EXPOSE',parentIds:[String(group.optionId)],native:option});
      }
      for(const menu of remote.menus)rows.push({kind:'category',id:String(menu.menuId),name:menu.menuName,price:null,childIds:(menu.dishes??[]).map(row=>String(row.dishId)),hidden:itemDetails?!(menu.dishes??[]).some(item=>rows.some(row=>row.kind==='item'&&row.id===String(item.dishId)&&!row.hidden)):(menu.dishes??[]).length===0,native:menu});
    } else {
      const stock=await c.stockCatalog();
      const hidden=(kind,id)=>{
        const data=(kind==='item'?stock.itemList:stock.optionList).find(row=>String(row.chainId)===this.merchantId&&String(row[kind==='item'?'itemCode':'optionCode'])===String(id));
        if(!data)return true;
        const records=kind==='item'?data.stockoutItemList:data.stockoutOptionList;
        return Array.isArray(data.linkedShopList)&&data.linkedShopList.every(shop=>records?.some(record=>String(record.shopId)===String(shop.shopId)&&record.orderType===shop.orderType&&record.isEndSale===true&&record.isCurrentApplying===true));
      };
      const itemIds=[...new Set(remote.items.categoryList.flatMap(category=>category.itemList??[]).map(item=>String(item.itemCode)))];
      const draftIds=this.payload.targets.filter(target=>target.kind==='item'&&!target.quarantined).flatMap(target=>[...target.mappings,this.payload.authorityState?.[target.sourceKey]].filter(mapping=>mapping?.externalId).map(mapping=>this.id('item',mapping.externalId))).filter(id=>!itemIds.includes(id));
      const draftClient=new DemaeDraftClient(c.transport,this.merchantId,this.payload.menuPatternCode);
      const readItem=id=>{
        const parents=remote.items.categoryList.filter(category=>(category.itemList??[]).some(item=>String(item.itemCode)===id));
        const native=parents.flatMap(category=>category.itemList??[]).find(item=>String(item.itemCode)===id);
        return this.withRequestProgress(this.nativeRequestContext('item',id,native?.itemName,parents.length===1?parents[0].categoryName:undefined),()=>c.item(id));
      };
      const items=await Promise.all([...itemIds.map(readItem),...[...new Set(draftIds)].map(async id=>{
        const item=await readItem(id);
        if(String(item.itemCode)!==id||String(item.chainId)!==this.merchantId)throw Error('demae_retired_item_identity_invalid');
        // Stable owned IDs may remain in the library after retirement. A
        // reappearing source must not release them: keep them staged/hidden.
        if(Array.isArray(item.categoryItemLinkList)&&item.categoryItemLinkList.length===0)return item;
        return this.withRequestProgress(this.nativeRequestContext('item',id,item.itemName),()=>draftClient.assertHiddenItem(this.payload.draftPatternCode,id));
      })]);
      for(const item of items) {
        const sizes=(item.sizeInfoList??[]).filter(size=>String(size.applyStartDate).replaceAll('/','-')<=c.today&&String(size.applyEndDate).replaceAll('/','-')>=c.today);
        rows.push({kind:'item',id:String(item.itemCode),name:item.itemName,price:sizes.length===1?Number(sizes[0].price):null,description:String(item.itemDescription??'').replaceAll('<br>','\n'),hidden:!itemIds.includes(String(item.itemCode))||hidden('item',item.itemCode),staged:!itemIds.includes(String(item.itemCode)),parentIds:remote.items.categoryList.filter(cat=>cat.itemList?.some(row=>row.itemCode===item.itemCode)).map(cat=>String(cat.categoryCode)),groupIds:sizes.length===1?nativeMenuOrder(sizes[0].sizeOptionGroupLinkList??[],'dispOrder').map(row=>String(row.optionGroupCode)):[],native:item});
      }
      const liveGroupIds=remote.groups.map(row=>String(row.optionGroupCode));
      const knownGroupIds=this.payload.targets.filter(target=>target.kind==='option_group'&&!target.quarantined).flatMap(target=>[...target.mappings,this.payload.authorityState?.[target.sourceKey]].filter(mapping=>mapping?.externalId).map(mapping=>this.id('option_group',mapping.externalId)));
      const groups=await Promise.all([...new Set([...liveGroupIds,...knownGroupIds])].map(id=>{
        const native=remote.groups.find(group=>String(group.optionGroupCode)===id);
        return this.withRequestProgress(this.nativeRequestContext('option_group',id,native?.optionGroupName),()=>c.group(id));
      }));
      const internalCarriers=await readDemaeInternalCarriers(c,this.payload,{
        identities:collectDemaeInternalCarriers(this.payload),groups,liveGroupIds,liveItemIds:itemIds});
      const allGroups=[...new Map([...groups,...[...internalCarriers.values()].map(row=>row.native)]
        .map(group=>[String(group.detail.optionGroupCode),group])).values()];
      const publishedOptionIds=new Set(internalCarriers.size?[...stock.optionList,...await c.options()]
        .filter(row=>String(row.chainId)===this.merchantId).map(row=>String(row.optionCode)):[]);
      const hiddenConsumers=[...new Map(groups.filter(group=>!liveGroupIds.includes(String(group.detail.optionGroupCode)))
        .flatMap(group=>group.items).map(item=>[String(item.itemCode),item])).values()];
      const drafts=hiddenConsumers.filter(consumer=>!items.some(item=>String(item.itemCode)===String(consumer.itemCode)&&!itemIds.includes(String(item.itemCode))&&Array.isArray(item.categoryItemLinkList)&&item.categoryItemLinkList.length===0));
      if(drafts.length)await c.hiddenGroupItems(drafts);
      for(const group of allGroups) {
        const id=String(group.detail.optionGroupCode);
        const staged=!liveGroupIds.includes(id);
        const carrier=internalCarriers.get(id);
        const options=group.options.filter(row=>String(row.applyStartDate).replaceAll('/','-')<=c.today&&String(row.applyEndDate).replaceAll('/','-')>=c.today);
        rows.push({kind:'option_group',id,name:group.detail.optionGroupName,price:null,childIds:[...new Set(options.map(row=>String(row.optionCode)))],staged,hidden:staged||group.items.every(item=>hidden('item',item.itemCode)),native:group,
          ...(carrier?{internalCarrier:true,carrierItemId:carrier.carrierId}: {})});
        for(const option of options) {
          // Keep real live occurrences for a published option. Its private
          // carrier is still owned, but is not another business placement or
          // evidence that the option is unavailable.
          if(carrier&&publishedOptionIds.has(String(option.optionCode)))continue;
          rows.push({kind:'option',id:String(option.optionCode),name:option.optionName,price:Number(option.price),hidden:carrier?true:hidden('option',option.optionCode),parentIds:[id],native:option,
            ...(carrier?{staged:true}: {})});
        }
      }
      for(const category of remote.items.categoryList)rows.push({kind:'category',id:String(category.categoryCode),name:category.categoryName,price:null,childIds:(category.itemList??[]).map(row=>String(row.itemCode)),hidden:(category.itemList??[]).every(item=>hidden('item',item.itemCode)),native:category});
    }
    return rows;
  }
  structureIssues(target,rows,{preflight=false}={}) {
    const issues=[];
    const add=code=>issues.push({sourceKey:target.sourceKey,code});
    for(const id of this.ids(target)) {
      const actual=this.matches(target,rows,id);
      if(!actual.length){add('mapped_object_missing');continue;}
      for(const row of actual) {
        if(target.kind==='option_group') {
          const expected=this.children(target).flatMap(child=>this.ids(child).length?this.ids(child).filter(id=>!rows.some(row=>row.kind==='option'&&row.id===id&&row.staged&&row.hidden))
            :preflight?rows.filter(row=>row.kind===child.kind&&row.name===child.marker).map(row=>row.id):[]);
          const reorderAllowed=preflight&&this.platform==='rocket_now';
          const retiredIds=preflight?this.payload.targets.filter(target=>target.kind==='option'&&target.archived&&!target.quarantined).flatMap(target=>this.ids(target)):[];
          const moves=preflight?(this.plannedMoves??[]):[];
          const actualIds=[...row.childIds.filter(id=>!retiredIds.includes(String(id))&&!moves.some(move=>move.id===String(id)&&move.from===row.id)),
            ...moves.filter(move=>move.to===row.id).map(move=>move.id)];
          const knownDemaeMigration=preflight&&this.platform==='demae_can'&&row.childIds.every(id=>this.payload.targets.some(child=>child.kind==='option'&&!child.quarantined&&this.ids(child).includes(String(id))));
          if(!equalIds(reorderAllowed?[...actualIds].sort():actualIds,reorderAllowed?[...expected].sort():expected)&&!knownDemaeMigration)add('group_membership_migration_required');
        }
        if(target.kind==='category') {
          const expected=this.categoryItemIds(target,rows);
          const retained=this.retainedCategoryItemIds(row,rows,{preflight});
          // Preflight may admit an owned move/reorder. The final read must
          // prove the customer-facing sequence, not merely the same ID set.
          if(!equalIds(retained,expected)&&!(preflight&&row.childIds.every(id=>this.ownsItem(id))))add('category_membership_migration_required');
          if(preflight&&!equalIds(retained,expected)&&equalIds([...retained].sort(),[...expected].sort())) {
            const readbackIds=this.readbackItemIds();
            if(row.childIds.some(id=>readbackIds.has(String(id))))add('readback_only_category_order_requires_write');
          }
          if(!preflight) {
            const expectedCategories=this.categoryIds();
            const actualCategories=rows.filter(row=>row.kind==='category'&&expectedCategories.includes(row.id)).map(row=>row.id);
            if(actualCategories.indexOf(id)!==expectedCategories.indexOf(id))add('category_order_migration_required');
          }
        }
        if(target.kind==='item') {
          const parent=this.payload.targets.find(row=>row.targetId===target.parentId);
          if(parent&&!row.staged&&!equalIds(row.parentIds,this.ids(parent))&&!(preflight&&row.parentIds.length===1&&(parent.mappings.length===1||!parent.mappings.length)))add('item_category_migration_required');
          if(!equalIds(row.groupIds,this.groupIds(target))&&!(preflight&&row.groupIds.every(id=>this.managedGroup(id,rows))))add('item_group_migration_required');
        }
        if(target.kind==='option') {
          if(row.staged&&row.hidden)continue;
          const parent=this.payload.targets.find(row=>row.targetId===target.parentId);
          if((!parent||!row.parentIds.some(id=>this.ids(parent).includes(id)))&&!(preflight&&this.plannedMoves?.some(move=>move.sourceKey===target.sourceKey)))add('option_group_migration_required');
        }
      }
    }
    return issues;
  }
  async preflight(payload) {
    this.invalidateDemaePhaseReuse();
    this.demaeRelationshipWriteProofPending=false;
    this.demaeRelationshipWriteProofSnapshot=undefined;
    this.payload=payload;
    this.completedContentWrites.clear();
    this.completePreflightSnapshot=false;
    const rows=await this.snapshot(),issues=[];
    if(this.platform==='rocket_now')for(const state of Object.values(payload.migrationState??{}).filter(state=>state.phase!=='complete')) {
      const target=payload.targets.find(target=>target.sourceKey===state.sourceKey&&target.targetId===state.targetId&&!target.quarantined&&!target.archived);
      const fail=code=>issues.push({sourceKey:state.sourceKey,code});
      if(!target||payload.optionMigrationPolicy!=='preserve_stock'||state.name!==target.name||state.price!==target.price){fail('migration_intent_changed');continue;}
      let newId=state.newId;
      if(!newId) {
        const receipt=await this.client.transport.creationReceipt(`rocket:${this.merchantId}:option:${state.marker}`);
        if(receipt?.status==='received')newId=String(receipt.data?.optionItemId??'');
      }
      if(!newId){fail('migration_creation_uncertain');continue;}
      const next=rows.filter(row=>row.kind==='option'&&row.id===newId),old=rows.filter(row=>row.kind==='option'&&row.id===state.fromId);
      if(next.length!==1||old.length>1||!equalIds(next[0].parentIds,[state.toParentId])||next[0].price!==state.price
        ||![state.marker,state.name].includes(next[0].name)||next[0].native?.forceNotExpose
        ||!['NOT_EXPOSE',...(state.phase==='prepared'?[state.displayStatus]:[])].includes(next[0].native?.displayStatus)) {fail('migration_replacement_invalid');continue;}
      if(!old.length) {
        if(state.phase!=='prepared'||next[0].name!==state.name||next[0].native.displayStatus!==state.displayStatus){fail('migration_predecessor_missing');continue;}
        target.mappings=target.mappings.map(mapping=>mapping.externalId===state.fromExternalId
          ?{externalId:`sub_checkbox_${state.toParentId}_${newId}`,externalParentId:state.toParentId,migrated:true}:mapping);
      }else {
        if(old[0].name!==state.name||old[0].price!==state.price||!equalIds(old[0].parentIds,[state.fromParentId])||old[0].native.displayStatus!==state.displayStatus){fail('migration_predecessor_changed');continue;}
        // This journaled replacement is not yet part of the source graph.
        // Exclude only its independently validated ID during transition.
        rows.splice(rows.indexOf(next[0]),1);
        for(const group of rows.filter(row=>row.kind==='option_group'))group.childIds=group.childIds.filter(id=>id!==newId);
      }
    }
    this.contentSnapshot=rows;
    this.plannedMoves=[];
    if(this.platform==='rocket_now')for(const target of payload.targets.filter(row=>row.kind==='option'&&!row.archived&&!row.quarantined)) {
      const parent=payload.targets.find(row=>row.targetId===target.parentId&&!row.archived&&!row.quarantined);
      if(!parent)continue;
      const to=this.ids(parent);
      for(const id of this.ids(target)) {
        const actual=rows.filter(row=>row.kind==='option'&&row.id===id);
        if(actual.length===1&&actual[0].parentIds.length===1&&to.length<=1&&actual[0].parentIds[0]!==to[0]) {
          if(!['ON_SALE','NOT_EXPOSE'].includes(actual[0].native?.displayStatus))issues.push({sourceKey:target.sourceKey,code:'move_requires_stable_availability'});
          else this.plannedMoves.push({sourceKey:target.sourceKey,id,from:actual[0].parentIds[0],to:to[0],toTargetId:parent.targetId});
        }
      }
    }
    if(this.platform==='rocket_now') {
      for(const state of Object.values(payload.migrationState??{}).filter(state=>state.phase!=='complete')) {
        if(!this.plannedMoves.some(move=>move.id===state.fromId)) {
          const target=payload.targets.find(row=>row.sourceKey===state.sourceKey);
          if(target)this.plannedMoves.push({sourceKey:state.sourceKey,id:state.fromId,from:state.fromParentId,to:state.toParentId,toTargetId:target.parentId});
        }
      }
      if(this.plannedMoves.length&&payload.optionMigrationPolicy!=='preserve_stock')for(const move of this.plannedMoves)issues.push({sourceKey:move.sourceKey,code:'option_migration_policy_required'});
    }
    const owners=new Map();
    for(const target of payload.targets.filter(row=>!row.quarantined)) {
      if(!target.archived&&!target.name.trim())issues.push({sourceKey:target.sourceKey,code:'empty_projected_name'});
      if(!target.archived&&this.platform==='demae_can'&&target.kind==='option_group'&&target.name.length>50)issues.push({sourceKey:target.sourceKey,code:'native_group_name_too_long'});
      if(!target.archived)for(const issue of inspectMenuNameContract(this.platform,target.kind,target.name))issues.push({sourceKey:target.sourceKey,...issue});
      if(this.platform==='demae_can'&&target.kind==='option_group'&&!target.archived&&target.source?.min!==undefined&&payload.selectionPolicy!=='preserve_native')issues.push({sourceKey:target.sourceKey,code:'selection_policy_requires_confirmation'});
      for(const id of this.ids(target)) {
        const key=`${target.kind}:${id}`,other=owners.get(key);
        if(other&&other!==target&&(other.name!==target.name||other.price!==target.price||other.archived!==target.archived
          ||other.readbackOnly===true||target.readbackOnly===true))issues.push({sourceKey:target.sourceKey,code:'conflicting_physical_object'});
        owners.set(key,target);
      }
      if(target.archived) {
        if(target.readbackOnly===true&&this.ids(target).some(id=>this.matches(target,rows,id).some(row=>row.hidden!==true))) {
          issues.push({sourceKey:target.sourceKey,code:'readback_only_item_not_hidden'});
        }
        if(this.platform==='demae_can')for(const id of this.ids(target)) {
          const row=rows.find(row=>row.kind===target.kind&&row.id===id);
          if(target.kind==='category'&&row?.childIds.some(childId=>!this.ownsItem(childId)))issues.push({sourceKey:target.sourceKey,code:'retirement_unowned_item'});
          if(target.kind==='option_group'&&row?.native?.items?.some(item=>!this.ownsItem(item.itemCode)))issues.push({sourceKey:target.sourceKey,code:'retirement_unowned_consumer'});
        }
        continue;
      }
      if(!target.mappings.length){
        const parent=payload.targets.find(row=>row.targetId===target.parentId&&!row.archived&&!row.quarantined);
        const rocketCreate=this.platform==='rocket_now'&&(['category','option_group'].includes(target.kind)||parent&&parent.mappings.length<=1);
        const demaeOptionCreate=this.platform==='demae_can'&&(target.kind==='category'||target.kind==='option'&&parent||['item','option_group'].includes(target.kind)&&payload.draftPatternCode);
        if(!rocketCreate&&!demaeOptionCreate&&!this.hiddenOptionParent(target,rows))issues.push({sourceKey:target.sourceKey,code:'creation_requires_verified_staging'});
        // Markers are recovered by the receipt protocol after preflight;
        // immediately before a new write they must still block duplicates.
        else if(this.hasCreationCollision(rows,target,{includeMarker:false}))issues.push({sourceKey:target.sourceKey,code:'existing_unmapped_candidate'});
        continue;
      }
      issues.push(...this.structureIssues(target,rows,{preflight:true}));
    }
    const uniqueIssues=[...new Map(issues.map(row=>[`${row.sourceKey}:${row.code}`,row])).values()];
    this.completePreflightSnapshot=uniqueIssues.length===0;
    return {issues:uniqueIssues};
  }
  contentDiffers(target,before) {
    return before.name!==target.name
      ||target.price!==null&&before.price!==target.price
      ||target.kind==='item'&&before.description!==target.description
      ||target.kind!=='option_group'&&!this.quantityMatches(target,before);
  }
  contentNeedsUpdate(target) {
    if(!target.mappings.length)return true;
    return this.ids(target).some(id=>{
      const before=this.contentSnapshot?.find(row=>row.kind===target.kind&&row.id===id);
      return !before||this.contentDiffers(target,before);
    });
  }
  async updateContent(target) {
    // Newly journaled records did not exist in the preflight snapshot.
    let rows;
    if(this.platform==='demae_can'&&target.kind==='item'&&target.mappings.some(mapping=>mapping.created)
      &&this.ids(target).some(id=>!this.contentSnapshot.some(row=>row.kind==='item'&&row.id===id))) {
      rows=await Promise.all(this.ids(target).map(async id=>{
        const actual=await new DemaeDraftClient(this.client.transport,this.merchantId,this.payload.menuPatternCode).assertHiddenItem(this.payload.draftPatternCode,id);
        const sizes=(actual.sizeInfoList??[]).filter(size=>String(size.applyStartDate).replaceAll('/','-')<=this.client.today&&String(size.applyEndDate).replaceAll('/','-')>=this.client.today);
        if(sizes.length!==1)throw Error('demae_menu_ambiguous_active_size');
        return {kind:'item',id,name:actual.itemName,price:Number(sizes[0].price),description:String(actual.itemDescription??'').replaceAll('<br>','\n'),staged:true,hidden:true,parentIds:[],groupIds:(sizes[0].sizeOptionGroupLinkList??[]).map(group=>String(group.optionGroupCode)),native:actual};
      }));
    }else if(this.platform==='demae_can'&&target.kind==='option'&&target.mappings.some(mapping=>mapping.externalParentId?.startsWith('stage:'))
      &&this.ids(target).some(id=>!this.contentSnapshot.some(row=>row.kind==='option'&&row.id===id))) {
      rows=await Promise.all(target.mappings.map(async mapping=>{
        const actual=await new DemaeStagedOption(this.client).read({optionCode:this.id('option',mapping.externalId),groupCode:mapping.externalParentId.slice(6),marker:target.marker});
        return {kind:'option',id:String(actual.option.optionCode),name:actual.option.optionName,price:Number(actual.option.price),staged:true,parentIds:[actual.groupCode]};
      }));
    }else {
      // `created` is a durable receipt/hidden-state guard, not a signal that an
      // object is new to this execution. A later verification already read its
      // exact kind/ID during preflight; only a newly received missing identity
      // still needs the original fresh creation proof below.
      rows=target.mappings.some(mapping=>mapping.created&&!this.contentSnapshot.some(row=>
        row.kind===target.kind&&row.id===this.id(target.kind,mapping.externalId)))
        ?await this.snapshot({itemDetails:target.kind==='item'}):this.contentSnapshot;
    }
    for(const id of this.ids(target)) {
      const before=rows.find(row=>row.kind===target.kind&&row.id===id);
      if(!before)throw Error('uber_authority_native_object_missing');
      // Newly created items were not in preflight. Retain their independently
      // read initial relationships for the later drift check.
      if(target.kind==='item'&&target.mappings.some(mapping=>mapping.created)
        &&!this.contentSnapshot.some(row=>row.kind==='item'&&row.id===id))this.contentSnapshot.push(structuredClone(before));
      if(!this.contentDiffers(target,before))continue;
      const patch={name:target.name,...(target.price!==null?{price:target.price}:{}),...(target.kind==='item'?{description:target.description}:{})};
      const writeKey=`${target.kind}:${id}`,signature=JSON.stringify(patch);
      if(this.completedContentWrites.get(writeKey)===signature)continue;
      this.invalidateDemaePhaseReuse();
      if(target.kind==='item')await (this.platform==='rocket_now'?this.client.updateDish(id,patch):this.client.updateItem(id,patch));
      else if(target.kind==='option'&&before.staged)await new DemaeStagedOption(this.client).update({optionCode:id,groupCode:before.parentIds[0],marker:target.marker},patch);
      else if(target.kind==='option')await this.client.updateOption(id,patch);
      else if(target.kind==='option_group')await this.client.updateGroup(id,{name:target.name});
      else await this.client.updateCategory(id,{name:target.name});
      // A physical option may have several logical source-group occurrences.
      // Client promises resolve only after independent native readback. Reuse
      // that successful write within this execution, without replacing the
      // original drift baseline or the mandatory final native observations.
      this.completedContentWrites.set(writeKey,signature);
    }
  }
  async updateRelationships(target) {
    if(this.platform==='demae_can'&&target.kind==='item') {
      for(const id of this.ids(target)) {
        const inspect=rows=>{
          const before=this.contentSnapshot.find(row=>row.kind==='item'&&row.id===id);
          const current=rows.find(row=>row.kind==='item'&&row.id===id);
          // Creating isolated option carriers intentionally adds groups to the
          // existing hidden draft item. Admit only our identified additions;
          // never accept removals, unknown groups or changes to a selling item.
          const ownedDraftAdditions=before?.staged&&current?.staged
            &&before.groupIds.every(groupId=>current.groupIds.includes(groupId))
            &&current.groupIds.filter(groupId=>!before.groupIds.includes(groupId)).every(groupId=>
              rows.some(row=>row.staged&&row.kind==='option_group'&&row.id===groupId
                &&(!row.internalCarrier||row.carrierItemId===id))
              &&this.managedGroup(groupId,rows));
          if(!before||!current||!equalIds(before.parentIds,current.parentIds)
            ||!equalIds(before.groupIds,current.groupIds)&&!ownedDraftAdditions)throw Error('uber_authority_relationship_drift');
          const parent=this.payload.targets.find(row=>row.targetId===target.parentId&&!row.archived&&!row.quarantined);
          const categoryChanged=!current.staged&&parent&&!equalIds(current.parentIds,this.ids(parent));
          if(categoryChanged&&(current.parentIds.length!==1||this.ids(parent).length!==1))throw Error('demae_menu_category_move_ambiguous');
          return {current,parent,categoryChanged};
        };
        let {current,parent,categoryChanged}=inspect(this.demaeRelationshipWriteProofSnapshot??this.relationshipSnapshot);
        if(equalIds(current.groupIds,this.groupIds(target))&&!categoryChanged)continue;
        const writeRows=await this.ensureDemaeRelationshipWriteProof();
        ({current,parent,categoryChanged}=inspect(writeRows??this.relationshipSnapshot));
        if(equalIds(current.groupIds,this.groupIds(target))&&!categoryChanged)continue;
        if(current.groupIds.some(id=>!this.managedGroup(id,writeRows??this.relationshipSnapshot)))throw Error('uber_authority_unowned_item_group');
        const links=[];
        for(const groupId of this.groupIds(target)) {
          const group=await this.client.group(groupId);
          links.push({chainId:Number(this.merchantId),optionGroupCode:groupId,optionGroupName:group.detail.optionGroupName,dispOrder:links.length+1});
        }
        this.invalidateDemaePhaseReuse();
        await this.client.updateItem(id,{groupLinks:links,...(categoryChanged?{categoryLinks:[{categoryCode:this.ids(parent)[0]}],allowCategoryMove:true}:{})});
      }
      return;
    }
    if(this.platform==='demae_can'&&target.kind==='option_group') {
      const expected=this.activeChildIds(target,this.relationshipSnapshot);
      for(const id of this.ids(target)) {
        const cached=this.demaeRelationshipSnapshotReusable
          ?this.relationshipSnapshot.filter(row=>row.kind==='option_group'&&row.id===id):[];
        // Snapshot childIds contains only today's periods. Preserve the old
        // all-period membership check, including future/expired native rows.
        if(cached.length===1&&Array.isArray(cached[0].native?.options)) {
          const current=[...new Set(cached[0].native.options.map(row=>String(row.optionCode)))];
          this.assertDemaeOwnedGroupMembers(current);
          if(equalIds(current,expected))continue;
        }
        await this.ensureDemaeRelationshipWriteProof();
        const actual=await this.client.group(id),current=[...new Set(actual.options.map(row=>String(row.optionCode)))];
        this.assertDemaeOwnedGroupMembers(current);
        if(!equalIds(current,expected)) {
          this.invalidateDemaePhaseReuse();
          await this.client.updateGroup(id,{optionCodes:expected});
        }
      }
      return;
    }
    if(this.platform==='rocket_now'&&target.kind==='option_group') {
      const expected=this.children(target).flatMap(child=>this.ids(child));
      for(const id of this.ids(target)) {
        const rows=await this.snapshot({itemDetails:false});
        const actual=rows.find(row=>row.kind==='option_group'&&row.id===id);
        if(!actual||!equalIds([...actual.childIds].sort(),[...expected].sort()))throw Error(`uber_authority_relationship_drift:${target.sourceKey}`);
        const limits=target.source?.min!==undefined?this.rocketQuantityLimits(target):{};
        // Apply quantities after creating and moving all children. Empty
        // freshly-created native groups cannot retain a positive maximum.
        if(!equalIds(actual.childIds,expected)||!this.quantityMatches(target,actual))await this.client.updateGroup(id,{memberIds:expected,...limits});
      }
      return;
    }
    if(this.platform==='rocket_now'&&target.kind==='item') {
      for(const id of this.ids(target)) {
        const before=this.contentSnapshot?.find(row=>row.kind==='item'&&row.id===id);
        const current=this.relationshipSnapshot?.find(row=>row.kind==='item'&&row.id===id);
        if(before&&current&&(!equalIds(before.groupIds,current.groupIds)||!equalIds(before.parentIds,current.parentIds)))throw Error(`uber_authority_relationship_drift:${target.sourceKey}`);
      }
      if(!this.structureIssues(target,this.relationshipSnapshot).length)return;
      const parent=this.payload.targets.find(row=>row.targetId===target.parentId);
      if(!parent||this.ids(parent).length!==1)throw Error('uber_authority_item_parent_ambiguous');
      const catalog=await this.client.catalog();
      const groups=this.groupIds(target).map(id=>{
        const group=catalog.groups.find(row=>String(row.optionId)===id);
        if(!group)throw Error('uber_authority_item_group_missing');
        return group;
      });
      for(const id of this.ids(target)) {
        const actual=await this.client.detail(id);
        const prior=(actual.options??[]).map(row=>String(row.optionId));
        if(prior.some(id=>!this.managedGroup(id,this.contentSnapshot)))throw Error('uber_authority_unowned_item_group');
        if(!equalIds(prior,this.groupIds(target))||!equalIds((actual.mappingMenus??[]).map(row=>String(row.menuId)),this.ids(parent))) {
          await this.client.updateDish(id,{menuId:this.ids(parent)[0],groups});
        }
      }
      return;
    }
    if(target.kind==='category') {
      let rows=this.categorySnapshot??await this.snapshot();
      if(this.platform==='demae_can')this.categorySnapshot=rows;
      for(const id of this.ids(target)) {
        let expected=this.categoryItemIds(target,rows);
        let actual=rows.find(row=>row.kind==='category'&&row.id===id);
        if(!actual||!equalIds([...this.retainedCategoryItemIds(actual,rows)].sort(),[...expected].sort()))throw Error(`uber_authority_relationship_drift:${target.sourceKey}`);
        if(equalIds(this.retainedCategoryItemIds(actual,rows),expected))continue;
        if(this.platform==='demae_can') {
          // Reused rows can only authorize a no-op. A real category write
          // retains a fresh complete private-carrier/hidden-item barrier.
          this.invalidateDemaePhaseReuse();
          rows=await this.snapshot();
          expected=this.categoryItemIds(target,rows);
          actual=rows.find(row=>row.kind==='category'&&row.id===id);
          if(!actual||!equalIds([...this.retainedCategoryItemIds(actual,rows)].sort(),[...expected].sort()))throw Error(`uber_authority_relationship_drift:${target.sourceKey}`);
          if(equalIds(this.retainedCategoryItemIds(actual,rows),expected))continue;
        }
        // Hidden retired Rocket items can retain their category relationship.
        // Never remove those records or reopen them just to sort active items.
        const retained=actual.childIds.filter(id=>!expected.includes(String(id)));
        if(this.platform==='demae_can')await this.client.updateCategory(id,{itemCodes:[...expected,...retained]});
        else if(typeof this.client.reorderCategoryItems==='function') {
          // The native request assigns positions to every dish in the menu.
          const readbackIds=this.readbackItemIds();
          if(retained.some(id=>readbackIds.has(String(id))))throw Error(`uber_authority_readback_only_category_order_requires_write:${target.sourceKey}`);
          await this.client.reorderCategoryItems(id,[...expected,...retained]);
        }
        else throw Error(`uber_authority_category_order_unsupported:${target.sourceKey}`);
      }
      return;
    }
    // Preflight currently admits only verified unchanged relationships. Any
    // drift during execution fails instead of overwriting a concurrent edit.
    if(this.structureIssues(target,this.relationshipSnapshot).length)throw Error(`uber_authority_relationship_drift:${target.sourceKey}`);
  }
  async retire(target) {
    if(target.readbackOnly===true)return;
    for(const id of this.ids(target)) {
      if(this.platform==='demae_can'&&target.kind==='item'&&target.archived===true) {
        try {
          const [catalog,item]=await Promise.all([this.client.catalog(),this.client.item(id)]);
          if(demaeUnlinkedItemProof(catalog,item,id,this.merchantId))continue;
          if(typeof this.client.retirementNoop==='function'&&await this.client.retirementNoop('item',id,{catalog,item})===true)continue;
        } catch {
          // A failed read is not absence. Preserve the original complete
          // snapshot/private-carrier barrier and native writer checks below.
        }
      }
      if(this.platform==='rocket_now'&&this.completePreflightSnapshot&&target.archived===true
        &&this.payload.targets.includes(target)&&Array.isArray(this.contentSnapshot)) {
        const before=this.contentSnapshot.filter(row=>row.kind===target.kind&&row.id===id);
        // These records already need no mutation. A later external exposure or
        // reappearance must still fail the independent final read; it is not
        // permission to rewrite another actor's newer state during retirement.
        if(['item','category','option_group'].includes(target.kind)&&(!before.length||before.length===1&&before[0].hidden===true)
          ||target.kind==='option'&&!before.length)continue;
      }
      if(this.platform==='demae_can'&&['option','option_group','category'].includes(target.kind)
        &&typeof this.client.retirementNoop==='function'&&await this.client.retirementNoop(target.kind,id)===true)continue;
      this.invalidateDemaePhaseReuse();
      const row=(await this.snapshot()).find(row=>row.kind===target.kind&&row.id===id);
      if(target.kind==='option') {await this.client.retireOption(id);continue;}
      if(this.platform==='demae_can') {
        if(target.kind==='item') {
          if(row?.native?.categoryItemLinkList?.length||row?.parentIds?.length)await this.client.retireItem(id);
        }else if(target.kind==='option_group')await this.client.retireGroup(id,{ownedItemIds:this.payload.targets.filter(target=>target.kind==='item'&&!target.quarantined).flatMap(target=>this.ids(target))});
        else if(target.kind==='category')await this.client.retireCategory(id);
        continue;
      }
      if(!row||row.hidden)continue;
      if(target.kind==='item')await this.client.updateDish(id,{retire:true});
      else if(target.kind==='option')await this.client.updateOption(id,{retire:true});
      else throw Error('uber_authority_parent_still_available');
    }
  }
  async updateCategoryOrder() {
    const expected=this.categoryIds();
    if(expected.length<2)return;
    const remote=await this.client.catalog();
    const current=(this.platform==='rocket_now'?remote.menus:remote.items.categoryList)
      .map(row=>String(this.platform==='rocket_now'?row.menuId:row.categoryCode));
    const managed=current.filter(id=>expected.includes(id));
    if(!equalIds([...managed].sort(),[...expected].sort()))throw Error('uber_authority_category_order_identity_mismatch');
    if(equalIds(managed,expected))return;
    // Only reorder our mapped categories within their current native slots.
    // Unmanaged categories retain both their identity and absolute position.
    let index=0;
    const ordered=current.map(id=>expected.includes(id)?expected[index++]:id);
    if(typeof this.client.reorderCategories!=='function')throw Error('uber_authority_category_order_unsupported');
    if(this.platform==='demae_can') {
      // No-op retirements do not need a global snapshot, but any subsequent
      // write still must freshly prove every private carrier is private.
      const rows=await this.snapshot();
      if(!equalIds(rows.filter(row=>row.kind==='category').map(row=>String(row.id)),current))throw Error('uber_authority_category_order_identity_mismatch');
    }
    this.invalidateDemaePhaseReuse();
    await this.client.reorderCategories(ordered);
  }
  async observe(target) {
    const rows=this.observationSnapshot,structureVerified=this.structureIssues(target,rows).length===0;
    if(target.archived&&!target.mappings.length)return [{sourceKey:target.sourceKey,exists:false}];
    return target.mappings.flatMap(mapping=>{
      const matches=this.matches(target,rows,this.id(target.kind,mapping.externalId));
      if(!matches.length)return [{sourceKey:target.sourceKey,externalId:mapping.externalId,exists:false}];
      return matches.map(row=>({sourceKey:target.sourceKey,externalId:mapping.externalId,exists:true,name:row.name,price:row.price,hidden:row.hidden,...(row.staged?{placement:'staged'}:{}),structureVerified:structureVerified&&this.quantityMatches(target,row)}));
    });
  }
  async beginPhase(phase,reportProgress) {
    // Rocket category membership/order is carried by its catalog. Retained
    // retired dishes still need fresh hidden-state proof; Demae also needs its
    // staged/hidden-item and private-carrier proofs from the complete snapshot.
    if(phase==='categories') {
      const retainedRetirements=this.payload.targets.some(target=>target.kind==='item'&&target.archived&&!target.quarantined&&target.mappings.length);
      this.categorySnapshot=this.platform==='demae_can'&&this.demaeRelationshipSnapshotReusable
        ?this.relationshipSnapshot:await this.snapshot(this.platform==='rocket_now'&&!retainedRetirements?{itemDetails:false}:{});
    }
    if(phase==='relationships') {
      this.invalidateDemaePhaseReuse();
      this.demaeRelationshipWriteProofPending=false;
      this.demaeRelationshipWriteProofSnapshot=undefined;
      let unchangedDemaeRows;
      if(this.platform==='demae_can') {
        const rows=await this.snapshot();
        const groups=this.payload.targets.filter(row=>row.kind==='option_group'&&!row.archived&&!row.quarantined);
        // The fresh snapshot already read every exact native group. If all
        // memberships match, there is no add-before-remove work: avoid reading
        // those groups a second time just to establish the same fact. The
        // same fresh complete rows can also serve the no-op relationship
        // checks. They never replace the independent final verification.
        const membershipUnchanged=groups.every(target=>{
          const ids=this.ids(target);
          return ids.length>0&&new Set(ids).size===ids.length&&ids.every(id=>{
            const actual=rows.filter(row=>row.kind==='option_group'&&row.id===id);
            const expected=this.activeChildIds(target,rows);
            return actual.length===1&&equalIds([...actual[0].childIds].sort(),[...expected].sort());
          });
        });
        if(membershipUnchanged)unchangedDemaeRows=rows;
        // Add existing, independently listed options at their destination
        // BEFORE dropping any old association. This keeps stockout records
        // attached throughout a move. Permanently staged options stay out.
        if(!membershipUnchanged)for(const target of groups)for(const id of this.ids(target)) {
          await this.withTargetProgress(target,async()=>{
            const actual=await this.client.group(id),current=[...new Set(actual.options.map(row=>String(row.optionCode)))];
            const added=this.activeChildIds(target,rows).filter(id=>!current.includes(id));
            if(added.length)await this.client.updateGroup(id,{optionCodes:[...current,...added]});
          });
        }
      }
      for(const move of this.plannedMoves??[]) {
        const parent=this.payload.targets.find(row=>row.targetId===move.toTargetId);
        if(!parent||this.ids(parent).length!==1)throw Error('uber_authority_move_parent_ambiguous');
        move.to=this.ids(parent)[0];
        if(this.platform!=='rocket_now'||this.payload.optionMigrationPolicy!=='preserve_stock'||typeof reportProgress!=='function')throw Error('uber_authority_migration_not_authorized');
        const target=this.payload.targets.find(row=>row.sourceKey===move.sourceKey);
        const {key}=rocketMigrationIdentity(this.payload.sourceId,target.sourceKey,move.id,move.to);
        await this.withTargetProgress(target,()=>migrateRocketOption({client:this.client,sourceId:this.payload.sourceId,target,fromId:move.id,toParentId:move.to,state:this.payload.migrationState?.[key],save:async state=>{
          await reportProgress({phase:'migrating',...authorityTargetProgress(target,this.payload),authorityMigration:state});
          this.payload.migrationState??={};this.payload.migrationState[key]=state;
          if(state.phase==='complete')target.mappings=[...target.mappings.filter(mapping=>mapping.externalId!==state.fromExternalId&&this.id('option',mapping.externalId)!==state.newId),
            {externalId:`sub_checkbox_${state.toParentId}_${state.newId}`,externalParentId:state.toParentId,migrated:true}];
        }}));
      }
      this.relationshipSnapshot=unchangedDemaeRows??await this.snapshot();
      this.demaeRelationshipSnapshotReusable=this.platform==='demae_can';
      this.demaeRelationshipWriteProofPending=Boolean(unchangedDemaeRows);
    }
    if(phase==='verifying') {
      this.observationSnapshot=await this.snapshot();
      // A no-op can reuse earlier rows, but later unowned membership in any
      // native period must still fail the independent final native boundary.
      // childIds alone omits future/expired periods and cannot prove this.
      if(this.platform==='demae_can')for(const target of this.payload.targets.filter(row=>row.kind==='option_group'&&!row.archived&&!row.quarantined)) {
        for(const id of this.ids(target))for(const row of this.observationSnapshot.filter(row=>row.kind==='option_group'&&row.id===id)) {
          if(Array.isArray(row.native?.options))this.assertDemaeOwnedGroupMembers(row.native.options.map(option=>String(option.optionCode)));
        }
      }
    }
  }
}

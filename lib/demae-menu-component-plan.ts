import { authorityPhysicalId } from '../desktop-bridge/src/uber-authority-parents.mjs';
import type { UberSourceCatalog } from './uber-menu-authority.ts';

export const demaeOrderKinds = ['categories', 'category_items', 'item_groups', 'options'] as const;
export type DemaeOrderKind = typeof demaeOrderKinds[number];
export type DemaeOrderTarget = {kind:DemaeOrderKind; id:string; sourceKey:string; order:string[]};
export type BlockedDemaeOrderTarget = {kind:DemaeOrderKind; sourceKey:string; name:string; reason:string;
  partial?:boolean; unresolvedSourceKeys?:string[]};
export type DemaeOrderPlan = {targets:DemaeOrderTarget[]; blocked:BlockedDemaeOrderTarget[]};
export type DemaeOrderNode = {
  kind:string; sourceKey:string; targetId:string; uberId:string; parentUberId:string;
  name:string; parentId:string|null; archived:boolean; payload:Record<string,unknown>;
};
export type DemaeOrderMapping = {kind:string; targetId:string; externalId:string; externalParentId:string|null};

const nativeCode=/^[A-Za-z0-9_-]{1,64}$/u;
const sourceId=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const staged=/^(?:stage|draft):/u;
const sourceKeyFor=(kind:string,id:string)=>`${kind}:${id}`;

export function planDemaeMenuComponents(input:{
  catalog:UberSourceCatalog; merchantId:string; menuPatternCode:string;
  nodes:DemaeOrderNode[]; mappings:DemaeOrderMapping[]; missingKeys:string[]; excludedKeys:ReadonlySet<string>;
}):DemaeOrderPlan {
  const {catalog,merchantId,menuPatternCode,nodes,mappings,excludedKeys}=input;
  const result:DemaeOrderPlan={targets:[],blocked:[]};
  const seenNodes=new Map<string,DemaeOrderNode[]>();
  for(const node of nodes.filter(row=>!row.archived)) {
    const matches=seenNodes.get(node.sourceKey)??[];
    matches.push(node);
    seenNodes.set(node.sourceKey,matches);
  }
  const ownerByCode=new Map<string,Set<string>>();
  const singleRefs=new Map<string,{code:string; staged:boolean}[]>();
  for(const row of mappings) {
    const key=sourceKeyFor(row.kind,row.targetId);
    const refs=singleRefs.get(key)??[];
    // Invalid, split and draft references can block their own target and
    // still contribute ownership evidence for valid native IDs.
    const rawCodes=row.externalId.split(',');
    const codes=rawCodes.map(raw=>{
      try { return authorityPhysicalId('demae_can',row.kind,raw.trim(),merchantId); }
      catch { return ''; }
    });
    for(const code of codes.filter(value=>nativeCode.test(value))) {
      const key=sourceKeyFor(row.kind,code);
      const owners=ownerByCode.get(key)??new Set<string>();
      owners.add(row.targetId);
      ownerByCode.set(key,owners);
    }
    refs.push({code:codes.length===1?codes[0]:'',staged:staged.test(row.externalParentId??'')});
    singleRefs.set(key,refs);
  }
  const missing=new Set(input.missingKeys);
  function mapMember(kind:string,uberId:string) {
    const key=sourceKeyFor(kind,uberId);
    const rows=seenNodes.get(key)??[];
    if(!sourceId.test(uberId)||rows.length!==1||rows[0].kind!==kind||rows[0].uberId!==uberId||rows[0].parentUberId!==''
      || missing.has(`object:${key}`)||missing.has(`entity:${uberId}`)
      || missing.has(`group:${uberId}`)||missing.has(`category:${uberId}`)) return '';
    const refs=singleRefs.get(sourceKeyFor(kind,rows[0].targetId))??[];
    if(refs.length!==1||refs[0].staged||!nativeCode.test(refs[0].code)
      ||ownerByCode.get(sourceKeyFor(kind,refs[0].code))?.size!==1) return '';
    return refs[0].code;
  }
  function project(kind:string,ids:string[]) {
    const codes=eligible(kind,ids).map(id=>mapMember(kind,id));
    return codes.length&&!codes.includes('')&&new Set(codes).size===codes.length?codes:null;
  }
  function eligible(kind:string,ids:string[]) {
    return ids.filter(id=>!excludedKeys.has(sourceKeyFor(kind,id)));
  }
  function add(kind:DemaeOrderKind,sourceKey:string,name:string,id:string,order:string[]|null) {
    if(!id||!order)result.blocked.push({kind,sourceKey,name,reason:'demae_order_mapping_unverified'});
    else result.targets.push({kind,id,sourceKey,order});
  }

  const sectionIds=catalog.sections.flatMap(section=>section.categoryIds);
  const categoryIds=[...new Set(sectionIds)];
  const ranks=new Map(categoryIds.map((id,index)=>[id,index]));
  const consistent=catalog.sections.every(section=>section.categoryIds.every((id,index)=>index===0
    || ranks.get(section.categoryIds[index-1])!<ranks.get(id)!));
  const menuKey=`menu_pattern:${menuPatternCode}`;
  if(consistent) add('categories',menuKey,'',menuPatternCode,project('category',categoryIds));
  else result.blocked.push({kind:'categories',sourceKey:menuKey,name:'',reason:'demae_order_source_order_conflict'});

  for(const category of catalog.categories) {
    const key=sourceKeyFor('category',category.id);
    if(excludedKeys.has(key)||!ranks.has(category.id)||eligible('item',category.itemIds).length<2)continue;
    add('category_items',key,category.name,mapMember('category',category.id),project('item',category.itemIds));
  }
  const attachedItems=new Set(catalog.categories.flatMap(row=>row.itemIds));
  for(const item of catalog.entities) {
    const key=sourceKeyFor('item',item.id);
    const groupIds=eligible('option_group',item.groupIds);
    if(!attachedItems.has(item.id)||excludedKeys.has(key)||groupIds.length<2)continue;
    // A different ordered override would require choosing a different native
    // item size. The source has not established such a correspondence.
    if(item.groupOverrides?.length) {
      result.blocked.push({kind:'item_groups',sourceKey:key,name:item.name,reason:'demae_order_source_group_override'});
      continue;
    }
    const id=mapMember('item',item.id);
    const groups=groupIds.map(uberId=>({uberId,code:mapMember('option_group',uberId)}));
    const order=groups.flatMap(group=>group.code?[group.code]:[]);
    const unresolvedSourceKeys=groups.filter(group=>!group.code).map(group=>sourceKeyFor('option_group',group.uberId));
    const canOrder=Boolean(id)&&order.length>1&&new Set(order).size===order.length;
    if(!canOrder||unresolvedSourceKeys.length)result.blocked.push({kind:'item_groups',sourceKey:key,name:item.name,
      reason:'demae_order_mapping_unverified',...(canOrder?{partial:true}:{}),unresolvedSourceKeys});
    if(canOrder)result.targets.push({kind:'item_groups',id,sourceKey:key,order});
  }
  return result;
}

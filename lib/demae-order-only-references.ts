import { authorityPhysicalId } from "../desktop-bridge/src/uber-authority-parents.mjs";
import { planDemaeGroupOrder } from "../desktop-bridge/src/demae-order-plan.mjs";
import type { DemaeOrderMapping, DemaeOrderNode, DemaeOrderPlan } from "./demae-menu-component-plan.ts";

type Node = {
  kind: string;
  sourceKey: string;
  targetId: string;
  uberId: string;
  parentUberId: string;
  archived: boolean;
  optionIds?: unknown;
};

type Mapping = { kind: string; targetId: string; externalId: string; externalParentId: string | null };
type Rule = { kind: string; uberId: string; parentUberId: string; ids: string[]; blocked: boolean; blockReason?: string };
type Reference = { uberId: string; nativeId: string };

export type DemaeOrderOnlyGroup = Reference & { memberReferences: Reference[] };

type Scope = {
  sourceId: string;
  storeId: string;
  uberStoreId: string;
  merchantId: string;
  menuPatternCode: string;
  selectionPolicy: string;
  missingKeys?: string[];
};

export const shimizuDemaeOrderSource = {
  sourceId: "87e2dfe2-a0a8-4a1a-b6ab-29d552e155ff",
  storeId: "ed6c3b1f-e68a-4cbd-92e2-06a800eb7183",
  uberStoreId: "d6205da2-b809-531c-a7b2-d9cf505cf1c0",
  merchantId: "410649",
  menuPatternCode: "D8Ta",
  selectionPolicy: "preserve_native",
} as const;

// Official D8Ta group and independent stock readbacks. The three newly assigned
// IDs have order references only until the normal binding workflow verifies them.
// See desktop-bridge/docs/menu-changes/2026-11-28-demae-chrome-reconcile.md.
const basicToppings = {
  uberId: "42a2d7e8-64b2-41f2-ad6b-2a0a7d40500f",
  targetId: "f05676c5-e4be-4d5d-9aab-32eea0ca7ba2",
  nativeId: "a013",
  members: [
    { uberId: "04703c1c-74e4-4842-bb30-9f96a7ef8768", targetId: "c42d9874-1616-44f9-a6d1-566678aa1f22", nativeId: "00000302" },
    { uberId: "6e2888dd-81df-4c48-9a6e-2d5715bd1a9d", targetId: "003f8339-35f5-470f-8329-32225252af5f", nativeId: "00000303" },
    { uberId: "d2860c6b-a900-4e56-bf10-0b71a1d54907", targetId: "394df57f-cf64-49e2-9db4-58cdad2b6291", nativeId: "00000304" },
  ],
};

export const shimizuDemaeOrderGroup = {uberId:basicToppings.uberId,shopId:"3487460"} as const;

const nativeIdPattern = /^[A-Za-z0-9_-]{1,64}$/;
const stagedParentPattern = /^stage:[A-Za-z0-9_-]{1,64}$/;
const greenPepperOrderReference={uberId:'93a5b7d1-df3f-4473-b7f9-7dcfbab54b21',
  targetId:'e6dc2d3a-9e16-4db2-8aea-036e84f70a63',nativeId:'00000068',categoryCode:'a1'};
const beefSauceOrderReference={uberId:'7c596881-61c2-45ba-ad28-807951e8bfbc',targetId:'76e59bad-4e6e-4358-8d7b-c3b18cb69f75',nativeId:'0131',members:[
  {uberId:'f4111de2-2f58-43b8-95e4-c24496156bc5',targetId:'ac09de69-1fe7-409c-8b26-bf14cb1b641b',nativeId:'00000314'},
  {uberId:'a0e72ca2-2c5e-4f25-86c4-c620adc4171e',targetId:'2fcc3019-db5a-4152-a01d-9d422e7bb70f',nativeId:'00000315'},
  {uberId:'8a16352d-4166-4443-8c24-5ab1f3386932',targetId:'f58c14c1-771e-45a0-b1ed-3791275d557c',nativeId:'00000316'},
]};

function conflictingReference(mappings:DemaeOrderMapping[],kind:string,targetId:string,nativeId:string,merchantId:string) {
  return mappings.some(m=>m.kind===kind&&(m.targetId===targetId||m.externalId.split(',').some(externalId=>{
    try {return authorityPhysicalId('demae_can',kind,externalId.trim(),merchantId)===nativeId;}
    catch {return false;}
  })));
}

// Recorded formal-menu creation and stock readback. Pass the result only to
// component-order planning, where native membership is independently checked.
export function demaeOrderComponentReferences(input:Scope & {nodes:DemaeOrderNode[];mappings:DemaeOrderMapping[]}):DemaeOrderMapping[] {
  if(Object.entries(shimizuDemaeOrderSource).some(([key,value])=>input[key as keyof Scope]!==value))return [];
  const ref=greenPepperOrderReference;
  const nodes=input.nodes.filter(n=>n.kind==='item'&&(n.uberId===ref.uberId||n.targetId===ref.targetId));
  if(nodes.length!==1||nodes[0].archived||nodes[0].uberId!==ref.uberId||nodes[0].targetId!==ref.targetId
    ||nodes[0].sourceKey!==`item:${ref.uberId}`||nodes[0].parentUberId!==''
    ||input.missingKeys?.some(key=>key===`entity:${ref.uberId}`||key===`object:item:${ref.uberId}`))return [];
  const conflict=conflictingReference(input.mappings,'item',ref.targetId,ref.nativeId,input.merchantId);
  return conflict?[]:[{kind:'item',targetId:ref.targetId,externalId:`itemList_${input.merchantId}${ref.nativeId}false`,externalParentId:ref.categoryCode}];
}

export function hasValidDemaeOrderOnlyGroups(value: unknown, rows: Rule[]): value is DemaeOrderOnlyGroup[] {
  if (!Array.isArray(value) || value.length !== 1) return false;
  const [entry] = value as DemaeOrderOnlyGroup[];
  const { uberId, nativeId, members } = basicToppings;
  if (!entry || entry.uberId !== uberId || entry.nativeId !== nativeId
      || !Array.isArray(entry.memberReferences) || entry.memberReferences.length > members.length) return false;
  const groups = rows.filter(row => row.kind === "option_group" && row.uberId === uberId && row.parentUberId === "");
  if (groups.length !== 1 || groups[0].blocked || groups[0].ids.length !== 1 || groups[0].ids[0] !== nativeId) return false;
  const referenced = new Set<string>();
  for (const ref of entry.memberReferences) {
    if (!ref || referenced.has(ref.uberId) || !members.some(member => member.uberId === ref.uberId && member.nativeId === ref.nativeId)) return false;
    const options = rows.filter(row => row.kind === "option" && row.uberId === ref.uberId && row.parentUberId === uberId);
    if (options.length !== 1 || options[0].blocked || options[0].ids.length
        || rows.some(row => row.kind === "option" && row.ids.includes(ref.nativeId))) return false;
    referenced.add(ref.uberId);
  }
  return true;
}

export function buildDemaeOrderOnlyGroups(scope: Scope, nodes: Node[], mappings: Mapping[], rows: Rule[]): DemaeOrderOnlyGroup[] {
  if (Object.entries(shimizuDemaeOrderSource).some(([key, value]) => scope[key as keyof typeof shimizuDemaeOrderSource] !== value)) return [];

  const { uberId, targetId, nativeId, members } = basicToppings;
  const active = nodes.filter(node => !node.archived);
  const groupNodes = active.filter(node => node.kind === "option_group" && (node.uberId === uberId || node.targetId === targetId));
  const group = groupNodes[0];
  if (groupNodes.length !== 1 || group.uberId !== uberId || group.targetId !== targetId
      || group.sourceKey !== `option_group:${uberId}` || group.parentUberId !== ""
      || !Array.isArray(group.optionIds) || !group.optionIds.length) return [];

  const missing = new Set(scope.missingKeys ?? []);
  const canonicalIds = new Set(group.optionIds);
  const children = active.filter(node => node.kind === "option" && node.parentUberId === uberId);
  if (canonicalIds.size !== group.optionIds.length || children.length !== canonicalIds.size
      || new Set(children.map(child => child.uberId)).size !== children.length
      || new Set(children.map(child => child.targetId)).size !== children.length
      || children.some(child => !canonicalIds.has(child.uberId) || child.sourceKey !== `option:${uberId}:${child.uberId}`
        || missing.has(`entity:${child.uberId}`) || missing.has(`object:${child.sourceKey}`))
      || missing.has(`group:${uberId}`) || missing.has(`object:${group.sourceKey}`)) return [];

  const references: Reference[] = [];
  const nativeMembers = new Set<string>();
  for (const node of [group, ...children]) {
    const rules = rows.filter(row => row.kind === node.kind && row.uberId === node.uberId && row.parentUberId === node.parentUberId);
    if (rules.length !== 1) return [];
    const [rule] = rules;
    const receipt = members.find(member => member.uberId === node.uberId);
    const ownMappings = mappings.filter(mapping => mapping.kind === node.kind && mapping.targetId === node.targetId);
    if (receipt && receipt.targetId !== node.targetId) return [];

    const override = receipt && !rule.blocked && !rule.ids.length && !ownMappings.length;
    const id = override ? receipt.nativeId : rule.ids[0];
    if (!nativeIdPattern.test(id ?? "") || (receipt && id !== receipt.nativeId)
        || (node === group && id !== nativeId) || (node !== group && nativeMembers.has(id))) return [];

    const owners = mappings.filter(mapping => mapping.kind === node.kind
      && mapping.externalId.split(",").some(token => {
        try { return authorityPhysicalId("demae_can", node.kind, token.trim(), shimizuDemaeOrderSource.merchantId) === id; }
        catch { return false; }
      }));

    if (override) {
      if (owners.length) return [];
      references.push({ uberId: node.uberId, nativeId: id });
    } else {
      if (rule.ids.length !== 1 || ownMappings.length !== 1 || owners.length !== 1 || owners[0] !== ownMappings[0]
          || ownMappings[0].externalId.includes(",")) return [];
      const parent = ownMappings[0].externalParentId ?? "";
      const isStaged = node !== group && !receipt && rule.blocked && rule.blockReason === "staged_option_mapping"
        && stagedParentPattern.test(parent) && parent !== "stage:__creating__";
      if (!isStaged && (rule.blocked || (parent !== "" && (node === group || parent !== nativeId)))) return [];
    }
    if (node !== group) nativeMembers.add(id);
  }

  if (members.some(member => !canonicalIds.has(member.uberId))) return [];
  references.sort((left, right) => left.uberId.localeCompare(right.uberId));
  return [{ uberId, nativeId, memberReferences: references }];
}

/** Existing identities establish a projection, never a new or moved option. */
export function planDemaeOptionGroups(input: Scope & {
  nodes: DemaeOrderNode[];
  mappings: DemaeOrderMapping[];
  missingKeys: string[];
  excludedKeys: ReadonlySet<string>;
}): DemaeOrderPlan {
  const result: DemaeOrderPlan = {targets:[],blocked:[]};
  if (Object.entries(shimizuDemaeOrderSource).some(([key,value]) => input[key as keyof Scope] !== value)) return result;

  const key=(kind:string,id:string)=>`${kind}:${id}`;
  const mappingsByTarget=new Map<string,{code:string;row:DemaeOrderMapping}[]>();
  const owners=new Map<string,number>();
  // The three independently read formal beef-sauce records correspond to the
  // one/two/three spoon source IDs. This reference has no item-link authority.
  const beef=beefSauceOrderReference;
  const beefRows=[{kind:'option_group',parent:'',...beef},...beef.members.map(m=>({kind:'option',parent:beef.uberId,...m}))];
  const verifiedBeef=beefRows.every(ref=>{
    const sourceKey=ref.kind==='option_group'?key(ref.kind,ref.uberId):`option:${ref.parent}:${ref.uberId}`;
    const rows=input.nodes.filter(n=>n.kind===ref.kind&&(n.sourceKey===sourceKey||n.targetId===ref.targetId));
    return rows.length===1&&!rows[0].archived&&rows[0].targetId===ref.targetId
      &&rows[0].sourceKey===sourceKey&&rows[0].uberId===ref.uberId&&rows[0].parentUberId===ref.parent
      &&!input.excludedKeys.has(sourceKey)&&!conflictingReference(input.mappings,ref.kind,ref.targetId,ref.nativeId,input.merchantId);
  });
  const beefReferences=verifiedBeef?beefRows.map(ref=>({kind:ref.kind,targetId:ref.targetId,externalId:ref.nativeId,
    externalParentId:ref.kind==='option'?beef.nativeId:null})):[];
  for(const row of [...input.mappings,...beefReferences]) {
    if(row.kind!=='option_group'&&row.kind!=='option') continue;
    const codes=row.externalId.split(',').map(raw=>{
      try {return authorityPhysicalId('demae_can',row.kind,raw.trim(),input.merchantId);}
      catch {return '';}
    });
    for(const code of codes.filter(code=>nativeIdPattern.test(code))) {
      const nativeKey=key(row.kind,code);
      owners.set(nativeKey,(owners.get(nativeKey)??0)+1);
    }
    const targetKey=key(row.kind,row.targetId);
    const records=mappingsByTarget.get(targetKey)??[];
    records.push({code:codes.length===1?codes[0]:'',row});
    mappingsByTarget.set(targetKey,records);
  }
  const native=(node:DemaeOrderNode,parent='')=>{
    const records=mappingsByTarget.get(key(node.kind,node.targetId))??[];
    if(records.length!==1) return '';
    const [{code,row}]=records;
    const binding=row.externalParentId??'';
    return nativeIdPattern.test(code)&&owners.get(key(node.kind,code))===1
      &&(binding===''||binding===parent) ? code : '';
  };
  const active=input.nodes.filter(node=>!node.archived);
  const byKey=new Map<string,DemaeOrderNode[]>();
  for(const node of active) {
    const matches=byKey.get(node.sourceKey)??[];
    matches.push(node);
    byKey.set(node.sourceKey,matches);
  }
  const missing=new Set(input.missingKeys);
  const oldNodes=input.nodes.map(node=>({...node,optionIds:node.payload.optionIds}));
  const oldRows=oldNodes.map(node=>{
    const records=mappingsByTarget.get(key(node.kind,node.targetId))??[];
    const ids=[...new Set(records.map(record=>record.code).filter(code=>nativeIdPattern.test(code)))];
    const isStage=records.some(record=>/^(stage|draft):/u.test(record.row.externalParentId??''));
    const excluded=node.archived||input.excludedKeys.has(node.sourceKey);
    const isValidStage=!excluded&&node.kind==='option'&&records.length===1&&ids.length===1
      &&stagedParentPattern.test(records[0].row.externalParentId??'')&&records[0].row.externalParentId!=='stage:__creating__';
    return {kind:node.kind,uberId:node.uberId,parentUberId:node.parentUberId,ids,blocked:excluded||isStage,
      ...(isValidStage?{blockReason:'staged_option_mapping'}:{})};
  });
  for(const group of active.filter(node=>node.kind==='option_group'&&!input.excludedKeys.has(node.sourceKey))) {
    const block=(reason:string,unresolvedSourceKeys?:string[],partial=false)=>result.blocked.push({
      kind:'options',sourceKey:group.sourceKey,name:group.name,reason,...(unresolvedSourceKeys?{unresolvedSourceKeys,partial}:{})});
    const memberIds=group.payload.optionIds;
    if(!Array.isArray(memberIds)||!memberIds.every(id=>typeof id==='string')||new Set(memberIds).size!==memberIds.length
      ||group.sourceKey!==key('option_group',group.uberId)||(byKey.get(group.sourceKey)?.length??0)!==1
      ||missing.has(`object:${group.sourceKey}`)||missing.has(`group:${group.uberId}`)) {
      block('demae_order_source_unverified'); continue;
    }
    const memberKey=(id:string)=>`option:${group.uberId}:${id}`;
    const projected=memberIds.filter(id=>!input.excludedKeys.has(memberKey(id)));
    if(projected.some(id=>missing.has(`entity:${id}`)||missing.has(`object:${memberKey(id)}`))) {
      block('demae_order_source_unverified'); continue;
    }
    if(projected.length<2) continue;

    if(group.uberId===basicToppings.uberId) {
      try {
        const orderOnlyGroups=buildDemaeOrderOnlyGroups(input,oldNodes,input.mappings,oldRows);
        const {groupId,order}=planDemaeGroupOrder({selectionPolicy:input.selectionPolicy,orderOnlyGroups,rows:oldRows},
          {id:group.uberId,members:projected});
        result.targets.push({kind:'options',id:groupId,sourceKey:group.sourceKey,order});
      } catch {block('demae_order_mapping_unverified');}
      continue;
    }
    const id=native(group);
    if(!id) {block('demae_order_mapping_unverified');continue;}
    const order:string[]=[], unbound:string[]=[];
    for(const member of projected) {
      const rows=byKey.get(memberKey(member))??[];
      const memberId=rows.length===1&&rows[0].kind==='option'&&rows[0].uberId===member
        &&rows[0].parentUberId===group.uberId&&rows[0].parentId===group.targetId?native(rows[0],id):'';
      if(memberId) order.push(memberId);
      else unbound.push(memberKey(member));
    }
    if(new Set(order).size!==order.length) {block('demae_order_mapping_unverified');continue;}
    if(unbound.length) block('demae_order_mapping_unverified',unbound,order.length>1);
    if(order.length>1) result.targets.push({kind:'options',id,sourceKey:group.sourceKey,order});
  }
  return result;
}

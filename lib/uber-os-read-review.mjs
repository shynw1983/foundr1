// Read-only stage. Never pass its output to a publication/writer.
// Previous is the last applied snapshot; current is an authenticated capture
// scoped to the same configured native delivery menu, not a public page scrape.
export function planUberOsReadReview({previous,current,storeUuid,mappings}) {
  const index=(rows)=>{ if(!Array.isArray(rows)) throw Error('invalid_capture');
    const ids=new Map(); for(const row of rows){if(typeof row?.id!=='string'||!row.id||ids.has(row.id))throw Error('duplicate_capture_identity'); ids.set(row.id,row);} return ids; };
  const check=(snap)=>{if(snap?.version!==1||!storeUuid||snap.storeUuid!==storeUuid
    ||!snap.menuId||!Number.isFinite(Date.parse(snap.capturedAt)))throw Error('wrong_capture_scope');};
  check(previous);check(current);
  if(previous.menuId!==current.menuId||Date.parse(current.capturedAt)<=Date.parse(previous.capturedAt))throw Error('stale_or_changed_menu');
  const old=index(previous.entities), now=index(current.entities), groups=index(current.groups),
    categories=index(current.categories),sections=index(current.sections);
  const refs=(ids,registry)=>Array.isArray(ids)&&ids.every(id=>registry.has(id))&&new Set(ids).size===ids.length;
  const parents=new Map(),attached=new Set();
  for(const group of groups.values()){
    if(!refs(group.optionIds,now))throw Error('invalid_capture_reference');
    for(const id of group.optionIds){const p=parents.get(id)??[];p.push(group.id);parents.set(id,p);}
  }
  const attachedCategories=new Set();
  for(const section of sections.values()){
    if(!refs(section.categoryIds,categories))throw Error('invalid_capture_reference');
    if(!section.hidden)for(const id of section.categoryIds)attachedCategories.add(id);
  }
  for(const category of categories.values()){
    if(!refs(category.itemIds,now))throw Error('invalid_capture_reference');
    if(attachedCategories.has(category.id)&&!category.hidden)for(const id of category.itemIds)attached.add(id);
  }
  const byId=new Map(),targets=new Set();
  for(const m of mappings){
    if(m.storeUuid!==storeUuid||m.archived)continue;
    const key=JSON.stringify([m.kind,m.groupId??'',m.nativeId]);
    const target=JSON.stringify([m.kind,m.osId]);
    if(!m.osId||byId.has(key)||targets.has(target))throw Error('ambiguous_mapping');
    byId.set(key,m.osId);targets.add(target);
  }
  const renames=[], newItems=[], blocked=[];
  for(const [id,entity] of now) {
    if(typeof entity.name!=='string'||!entity.name.trim()||!refs(entity.groupIds,groups))throw Error('invalid_capture_entity');
    if(entity.groupOverrides?.length)blocked.push(id);
    const groupIds=parents.get(id)??[];
    const keys=[...groupIds.map(g=>['option',g,id]),...(attached.has(id)?[['item','',id]]:[])];
    for(const [kind,group,nativeId] of keys) {
      const osId=byId.get(JSON.stringify([kind,group,nativeId]));
      if(osId&&old.has(id)&&old.get(id).name!==entity.name){
        if(kind==='option'&&!previous.groups.some(g=>g.id===group&&g.optionIds.includes(id)))continue;
        renames.push({kind,nativeId,group,osId,oldName:old.get(id).name,newName:entity.name, action:'verify_name_metadata_only'});
      } else if(kind==='item'&&!osId&&!old.has(id)) {
        newItems.push({nativeId,name:entity.name,action:'draft_only',websiteEnabled:false,available:false,propagate:false});
      }
    }
  }
  return {capturedAt:current.capturedAt,mode:'review_only',renames,newItems,blocked};
}

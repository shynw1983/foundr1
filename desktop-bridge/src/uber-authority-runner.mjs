import {ensureUberAuthorityObject} from './uber-authority-create.mjs';
import {isCreationHoldReleased} from './uber-authority-hold-release.mjs';
import {rocketPhysicalId} from './rocket-menu-client.mjs';

const shimizuRocketPublication = {
  sourceId:'87e2dfe2-a0a8-4a1a-b6ab-29d552e155ff',
  storeId:'ed6c3b1f-e68a-4cbd-92e2-06a800eb7183',
  merchantId:'118575',
};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

function isScopedRocketPublication(payload) {
  const scope=payload.storePublication;
  return payload.platformKey==='rocket_now'
    &&Object.entries(shimizuRocketPublication).every(([key,value])=>payload[key]===value)
    &&scope?.storeId===payload.storeId&&typeof scope.token==='string'&&uuid.test(scope.token)
    &&typeof scope.hash==='string'&&/^[0-9a-f]{64}$/u.test(scope.hash)
    &&typeof scope.expectedCaptureId==='string'&&uuid.test(scope.expectedCaptureId)
    &&typeof scope.queuedAt==='string'&&Number.isFinite(Date.parse(scope.queuedAt));
}

function validReadbackMapping(mapping) {
  if(typeof mapping?.externalId!=='string')return false;
  try {
    const id=rocketPhysicalId(mapping.externalId);
    return String(Number(id))===id;
  } catch {return false;}
}

export function authorityTargetProgress(target,payload) {
  const parent=payload.targets.find(row=>row.targetId===target.parentId);
  return {sourceKey:target.sourceKey,targetName:target.name,targetKind:target.kind,parentName:parent?.name};
}

export function validateAuthorityCommand(payload,platform,merchantId) {
  if(payload?.authoritativePublication!==true||payload.platformKey!==platform
    ||String(payload.merchantId)!==String(merchantId)||!payload.sourceId||!payload.storeId
    ||!Number.isSafeInteger(payload.revision)||payload.revision<1||payload.newItemsHidden!==true
    ||payload.imagePolicy!=='read_only'||!Array.isArray(payload.targets)||!payload.targets.length)
    throw Error('uber_authority_command_invalid');
  const keys=new Set();
  for(const target of payload.targets) {
    if(!target.sourceKey||keys.has(target.sourceKey)||!target.targetId
      ||!['category','option_group','item','option'].includes(target.kind)
      ||!Array.isArray(target.mappings)||!/^FS[0-9a-f]{14}$/.test(target.marker))throw Error('uber_authority_target_invalid');
    keys.add(target.sourceKey);
    if(Object.hasOwn(target,'readbackOnly')&&(target.readbackOnly!==true||!isScopedRocketPublication(payload)||target.kind!=='item'
      ||target.archived!==true||target.quarantined||!target.mappings.length
      ||!target.mappings.every(validReadbackMapping)))throw Error('uber_authority_readback_target_invalid');
    if(!target.archived&&['item','option'].includes(target.kind)&&(!Number.isSafeInteger(target.price)||target.price<0))throw Error('uber_authority_price_invalid');
  }
}

/** A single resumable execution path for both platforms. Drivers must preflight
 * the complete graph before writes and must return fresh native observations,
 * never desired-state echoes. Progress acknowledgements are mandatory. */
export async function runUberAuthorityPublication(payload,driver,reportProgress) {
  // A first missing observation is not deletion permission. Stop before any
  // platform work, including parent updates that could indirectly remove it.
  if(Array.isArray(payload?.pendingRemovals)&&payload.pendingRemovals.length) {
    throw Error(`uber_source_pending_removal:${JSON.stringify(payload.pendingRemovals.map(row=>({sourceKey:row.sourceKey,name:row.name}))).slice(0,2400)}`);
  }
  validateAuthorityCommand(payload,driver.platform,driver.merchantId);
  if(typeof reportProgress!=='function')throw Error('uber_authority_progress_required');
  await reportProgress({phase:'preflight',total:payload.targets.length,telemetryVersion:2});
  const plan=await driver.preflight(payload);
  if(!plan||!Array.isArray(plan.issues))throw Error('uber_authority_preflight_missing');
  if(plan.issues.length) {
    await reportProgress({phase:'blocked',issues:plan.issues});
    const error=Error(`uber_authority_preflight_blocked:${plan.issues.length}:${JSON.stringify(plan.issues).slice(0,2500)}`);
    error.issues=plan.issues;
    throw error;
  }
  const active=payload.targets.filter(target=>!target.archived&&!target.quarantined);
  // Preflight has already compared the complete graph. Only actual content
  // differences (or records still needing creation/proof) enter the content
  // execution phase. Relationship/stock/identity verification remains separate.
  const contentWork=active.filter(target=>!target.mappings.length
    ||typeof driver.contentNeedsUpdate!=='function'||driver.contentNeedsUpdate(target));
  const contentSummary={checkedTargets:active.length,totalTargets:active.length,
    skippedTargets:active.length-contentWork.length,contentChanges:contentWork.length};
  await reportProgress({phase:'preflight',...contentSummary,contentCompleted:0});
  const retirements=payload.targets.filter(target=>target.archived&&!target.quarantined&&target.readbackOnly!==true);
  const retireTargets=async targets=>{
    if(!targets.length)return;
    let retired=0;
    await reportProgress({phase:'retiring',completed:0,total:targets.length});
    for(const target of targets) {
      await reportProgress({phase:'retiring',...authorityTargetProgress(target,payload),completed:retired,total:targets.length});
      await withTarget(target,()=>driver.retire(target,payload));
      await reportProgress({phase:'retiring',completed:++retired,total:targets.length});
    }
  };
  const withTarget=(target,operation)=>driver.withTargetProgress?driver.withTargetProgress(target,operation):operation();
  let completed=0;
  await reportProgress({phase:'content',...contentSummary,contentCompleted:0,completed,total:contentWork.length});
  await driver.beginPhase?.('content');
  // Categories/groups must exist before creating products/options. Native
  // drivers may stage all children with a group creation, journaled separately.
  for(const kind of ['category','option_group','option','item']) {
    for(const target of contentWork.filter(target=>target.kind===kind)) {
      await reportProgress({phase:'content',...authorityTargetProgress(target,payload),completed,total:contentWork.length});
      if(!target.mappings.length)await withTarget(target,()=>ensureUberAuthorityObject(target,payload,driver,
        update=>reportProgress({...authorityTargetProgress(target,payload),...update})));
      await reportProgress({phase:'content',...authorityTargetProgress(target,payload),completed,total:contentWork.length});
      try {await withTarget(target,()=>driver.updateContent(target,payload));}
      catch(error) {throw new Error(`uber_authority_content_failed:${target.sourceKey}:${target.name}:${error.message}`,{cause:error});}
      await reportProgress({phase:'content',contentCompleted:++completed,completed,total:contentWork.length});
    }
  }
  // Remove retired choices before validating the remaining group membership.
  // Content updates never restore stock; removals cannot expose a new choice.
  await retireTargets(retirements.filter(target=>['option','item'].includes(target.kind)));
  // Relationship changes come last, after children are persisted and hidden.
  const relationshipTotal=active.filter(target=>['option_group','item','category'].includes(target.kind)).length;
  completed=0;
  await reportProgress({phase:'relationships',completed,total:relationshipTotal});
  await driver.beginPhase?.('relationships',reportProgress);
  for(const kind of ['option_group','item','category']) {
    if(kind==='category')await driver.beginPhase?.('categories');
    for(const target of active.filter(target=>target.kind===kind)) {
      await reportProgress({phase:'relationships',...authorityTargetProgress(target,payload),completed,total:relationshipTotal});
      await withTarget(target,()=>driver.updateRelationships(target,payload));
      await reportProgress({phase:'relationships',completed:++completed,total:relationshipTotal});
    }
  }
  await retireTargets(['option_group','category'].flatMap(kind=>retirements.filter(target=>target.kind===kind)));
  if(typeof driver.updateCategoryOrder==='function') {
    await reportProgress({phase:'relationships',completed:relationshipTotal,total:relationshipTotal,orderScope:'categories'});
    await driver.updateCategoryOrder(payload);
  }
  completed=0;
  const verifyTotal=payload.targets.filter(target=>!target.quarantined).length;
  await reportProgress({phase:'verifying',completed,total:verifyTotal});
  await driver.beginPhase?.('verifying');
  const observations=[];
  for(const target of payload.targets) {
    if(target.quarantined){observations.push({sourceKey:target.sourceKey,quarantined:true});continue;}
    await reportProgress({phase:'verifying',...authorityTargetProgress(target,payload),completed,total:verifyTotal});
    const rows=await withTarget(target,()=>driver.observe(target,payload));
    if(!Array.isArray(rows)||!rows.length)throw Error(`uber_authority_observation_missing:${target.sourceKey}`);
    for(const row of rows) {
      if(row.sourceKey!==target.sourceKey)throw Error('uber_authority_observation_identity_mismatch');
      if(target.archived) {
        if(row.exists!==false&&row.hidden!==true)throw Error(`uber_authority_retirement_unverified:${target.sourceKey}`);
      } else if(row.name!==target.name||(target.price!==null&&row.price!==target.price)||row.structureVerified!==true) {
        throw Error(`uber_authority_content_unverified:${target.sourceKey}`);
      }
      // A new category/group may contain an already-selling product moved
      // from another parent. Only newly created sellable records must remain
      // hidden; all parent memberships are independently verified above.
      const occurrence=target.mappings.find(mapping=>mapping.externalId===row.externalId);
      if(['item','option'].includes(target.kind)&&occurrence?.created===true
        &&!(target.readbackOnly===true&&row.exists===false)
        &&!isCreationHoldReleased(payload,target,occurrence)&&row.hidden!==true)throw Error(`uber_authority_draft_exposed:${target.sourceKey}`);
    }
    for(const mapping of target.mappings)if(!rows.some(row=>row.externalId===mapping.externalId))throw Error(`uber_authority_occurrence_unverified:${target.sourceKey}`);
    observations.push(...rows);
    await reportProgress({phase:'verifying',completed:++completed,total:verifyTotal});
  }
  return {outcome:'applied',observations,imagePolicy:'read_only'};
}

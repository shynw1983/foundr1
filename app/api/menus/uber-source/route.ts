import { randomUUID } from 'node:crypto';
import { rocketStorePublicationTimeoutRetrySql, storeMenuPublicationEnabled, storeMenuPublicationRequired, storeMenuPublicationScopeSql } from '../../../../lib/uber-store-publication';
import { requireMasterOsSession } from '../../../../lib/api-auth';
import { sql } from '../../../../lib/db';
import { lockBridgeExecutionRoute } from '../../../../lib/bridge-execution-route';
import { demaeManualOnlyError, isDemaeManualOnly } from '../../../../lib/bridge-manual-platform';
import { demaeVpsScope, hasDemaeVpsFullPolicy, scopedDemaeVpsRetryReasonSql } from '../../../../lib/demae-vps-execution';
import { demaeMenuOrderCommand, demaeMenuOrderScope, tokyoDemaeOrderDeviceId } from '../../../../lib/demae-menu-order-command';
import { scheduleUberSourceScans } from '../../../../lib/uber-menu-source-sync';
import { nextMenuCheck, menuSyncIssue, menuSyncIssueContext } from '../../../../lib/menu-sync-status';
import { reconcileUberPublications } from '../../../../lib/uber-menu-publication-reconcile';
import { projectMenuSyncProgress } from '../../../../lib/menu-sync-progress';
import { publishBridgeCommandAvailable } from '../../../../lib/local-bridge-realtime';
import { annotateBrowserTraffic, annotateTraffic, withTrafficDiagnostics } from '../../../../lib/foundr1-traffic-diagnostics';
const demaeOrderKinds = ['categories', 'category_items', 'item_groups', 'options'] as const;
type DemaeOrderKind = typeof demaeOrderKinds[number];
type OrderPlanRow = {
  kind: DemaeOrderKind;
  planned: number;
  blocked: number;
  partial?: number;
  blockedScopes?: Array<{sourceKey?: string; name?: string; partial?: boolean}>;
  targets?: Array<{id: string; sourceKey: string; orderFingerprint: string}>;
};

function mayRetryScopedRocketGroupSql() {
  const command=sql`local_bridge_commands`;
  return sql`(
    ${rocketStorePublicationTimeoutRetrySql(sql,command)}
    and exists (select 1 from menu_uber_sources s
      where ${storeMenuPublicationScopeSql(sql,{source:sql`s`,command})})
    and not exists (
      select 1 from local_bridge_commands other where other.store_id=${command}.store_id and other.id<>${command}.id
        and ((other.status in ('pending','processing') and (other.platform='rocket_now'
          or other.payload->>'sourceId'=${command}.payload->>'sourceId'))
          or (other.platform='rocket_now' and other.command_type='publish_menu_changes'
            and other.payload->>'sourceId'=${command}.payload->>'sourceId'
            and (other.created_at,other.id)>(${command}.created_at,${command}.id)))
    )
  )`;
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// A manual retry may prepare bounded name candidates before normal reconciliation.
export const maxDuration = 60;
export const GET = withTrafficDiagnostics('menu_source_status',async function getMenuSourceStatus(request: Request) {
  annotateBrowserTraffic(request);
  const session=await requireMasterOsSession();
  if (!session) return Response.json({error:'権限がありません。'},{status:403});
  annotateBrowserTraffic(request,session);
  annotateTraffic({action:'status'});
  const brandId = new URL(request.url).searchParams.get('brandId') ?? '';
  const sources = await sql`select id::text,brand_id::text,store_id::text,uber_store_uuid,enabled,auto_publish,revision,last_checked_at,last_error,
    coalesce(publish_config->'demae_can'->'manualOnly'='true'::jsonb,false) as "demaeManualOnly",
    publish_config->'demae_can' as "demaeOrderConfig",
    publish_config, (select name from stores where id=menu_uber_sources.store_id) as store_name,
    (select status from local_bridge_commands c where c.store_id=menu_uber_sources.store_id
      and c.id::text=publish_config->'removalReview'->'storePublication'->>'expectedCaptureId') as "reviewCaptureStatus",
    publish_config->'removalReview' as "removalReview" from menu_uber_sources where brand_id::text=${brandId}`;
  const [sourceRow]=sources;
  const demaeVpsAvailable=Boolean(sourceRow?.enabled&&sourceRow.id===demaeVpsScope.sourceId&&sourceRow.store_id===demaeVpsScope.storeId);
  const demaeVpsFull=demaeVpsAvailable&&sourceRow.demaeOrderConfig&&hasDemaeVpsFullPolicy(sourceRow.demaeOrderConfig);
  const orderScope=sourceRow?.enabled===true ? demaeMenuOrderScope({demae_can:sourceRow.demaeOrderConfig},
    {sourceId:sourceRow.id,storeId:sourceRow.store_id,uberStoreId:sourceRow.uber_store_uuid}) : null;
  const demaeOrderScope=orderScope ? ('scope' in orderScope&&orderScope.scope==='full_menu' ? 'full_menu' : 'option_group') : null;
  const demaeAutoOrder=demaeOrderScope!==null;
  const orderJob = demaeOrderScope==='option_group' ? (await sql`select id::text,status,updated_at,last_error,payload->>'revision' as revision,
    payload->>'revision'=${String(sourceRow.revision)} as current
    from local_bridge_commands where store_id=${sourceRow.store_id} and platform='demae_can' and command_type=${demaeMenuOrderCommand}
      and payload->>'sourceId'=${String(sourceRow.id)} and payload->>'deviceId'=${tokyoDemaeOrderDeviceId}
      and payload->'version'='1'::jsonb
    order by created_at desc,id desc limit 1`)[0]??null : null;
  const runRows = sources.length ? await sql`select r.id::text,r.revision,r.summary,r.created_at,r.command_id::text as "captureCommandId",coalesce(c.payload->>'trigger','unknown') as trigger from menu_uber_sync_runs r left join local_bridge_commands c on c.id=r.command_id where r.source_id=${sources[0].id} order by r.created_at desc,r.id desc limit 20` : [];
  const latestRun=runRows[0];
  const plan=latestRun?.summary?.demaeOrderPlan;
  const runs=runRows.map(({captureCommandId: _captureCommandId,...run})=>{
    const plan=run.summary?.demaeOrderPlan;
    if (!Array.isArray(plan)) return run;
    return {...run,summary:{...run.summary,demaeOrderPlan:(plan as OrderPlanRow[]).filter(row=>row&&demaeOrderKinds.includes(row.kind))
      .map(({kind,planned,blocked,partial})=>({kind,planned,blocked,partial}))}};
  });
  let demaeOrderCoverage=null;
  if (demaeOrderScope==='full_menu' && latestRun?.captureCommandId && Number(latestRun.revision)===Number(sourceRow.revision) && Array.isArray(plan)) {
    const plannedTargets=(plan as OrderPlanRow[]).flatMap(row=>row&&demaeOrderKinds.includes(row.kind)&&Array.isArray(row.targets)
      ? row.targets.filter(target=>typeof target?.id==='string'&&typeof target.sourceKey==='string'&&/^[a-f0-9]{64}$/.test(target.orderFingerprint))
        .map(({id,sourceKey,orderFingerprint})=>({kind:row.kind,id,sourceKey,orderFingerprint,
          partial:Array.isArray(row.blockedScopes)&&row.blockedScopes.some(scope=>scope?.sourceKey===sourceKey&&scope.partial===true)}))
      : []);
    // A later read of the same revision can reuse a target already waiting or running.
    // Keep unresolved saves visible while only counting verified work for the current plan.
    const rows=plannedTargets.length ? await sql`with latest as (
      select distinct on (expected.kind,expected.id) expected.kind,expected.partial,c.status,c.last_error,c.updated_at
      from jsonb_to_recordset(${JSON.stringify(plannedTargets)}::jsonb) expected(kind text,id text,"sourceKey" text,"orderFingerprint" text,partial boolean)
      join local_bridge_commands c on c.payload->'target'->>'kind'=expected.kind
        and c.payload->'target'->>'id'=expected.id
      where c.store_id=${sourceRow.store_id} and c.platform='demae_can' and c.command_type=${demaeMenuOrderCommand}
        and c.payload->>'sourceId'=${String(sourceRow.id)} and c.payload->>'deviceId'=${tokyoDemaeOrderDeviceId}
        and c.payload->'version'='2'::jsonb and c.payload->>'revision'=${String(latestRun.revision)}
        and ((c.status='failed' and c.last_error='demae_order_result_unknown') or (
          c.payload->'target'->>'sourceKey'=expected."sourceKey" and c.payload->>'orderFingerprint'=expected."orderFingerprint" and (
            c.payload->>'captureCommandId'=${String(latestRun.captureCommandId)}
            or c.status in ('pending','processing') or c.updated_at>=${latestRun.created_at}
          )))
      order by expected.kind,expected.id,coalesce(c.status='failed' and c.last_error='demae_order_result_unknown',false) desc,c.updated_at desc,c.id desc
    ) select kind,
      count(*) filter (where status='succeeded' and not partial)::int as verified,
      count(*) filter (where status='succeeded' and partial)::int as "partialVerified",
      count(*) filter (where status='pending')::int as pending,
      count(*) filter (where status='processing')::int as processing,
      count(*) filter (where status='failed' and last_error='demae_order_result_unknown')::int as "needsReadback",
      count(*) filter (where status='failed' and last_error is distinct from 'demae_order_result_unknown')::int as failed,
      max(max(updated_at)) over() as "updatedAt"
      from latest group by kind` : [];
    const updatedAt=Date.parse(String(rows[0]?.updatedAt))>Date.parse(String(latestRun.created_at))
      ? rows[0].updatedAt : latestRun.created_at;
    demaeOrderCoverage={revision:Number(latestRun.revision), updatedAt,
      kinds:demaeOrderKinds.flatMap(kind=>{
        const matching=(plan as OrderPlanRow[]).filter(row=>row?.kind===kind);
        if (matching.length!==1) return [];
        const [scope]=matching;
        if (!Number.isSafeInteger(scope.planned)||scope.planned<0||!Number.isSafeInteger(scope.blocked)||scope.blocked<0) return [];
        const job=rows.find(row=>row.kind===kind);
        const verified=Number(job?.verified??0),partialVerified=Number(job?.partialVerified??0);
        const pending=Number(job?.pending??0),processing=Number(job?.processing??0);
        const needsReadback=Number(job?.needsReadback??0),failed=Number(job?.failed??0);
        const unqueued=Math.max(0,scope.planned-verified-partialVerified-pending-processing-needsReadback-failed);
        const blockedScopes=Array.isArray(scope.blockedScopes) ? scope.blockedScopes.filter(row=>typeof row?.name==='string'&&typeof row?.sourceKey==='string')
          .slice(0,20).map(({name})=>({name:name?.slice(0,200)})) : [];
        return [{kind,total:scope.planned+scope.blocked,verified,partialVerified,pending,processing,needsReadback,failed,blocked:scope.blocked,unqueued,blockedScopes}];
      })};
  }
  const history = sources.length ? await sql`select id::text,platform,status,created_at,updated_at,last_error,attempts,available_at,payload->>'revision' as revision,result->'progress'->>'phase' as phase,result->'progress' as progress,payload->'manualRetryHistory' as retries,
    payload->'storePublication'->>'expectedCaptureId' as "storePublicationCaptureId",
    case when platform='demae_can' and status='failed'
      then ${demaeVpsFull ? scopedDemaeVpsRetryReasonSql(String(sourceRow.store_id)) : sql`null::text`}
      when platform='rocket_now' and status='failed' and
        ${storeMenuPublicationRequired(sourceRow) ? mayRetryScopedRocketGroupSql() : sql`false`}
      then 'rocket_group_timeout' end as "scopedRetry",
    case when platform='demae_can' and status='succeeded' then (
      select jsonb_agg(jsonb_build_object('sourceKey',held.key,'reason',held.reason,'name',target->>'name') order by target->>'name',held.key)
      from (
        select entry->>'sourceKey' as key, entry->>'reason' as reason from jsonb_array_elements(
          case when jsonb_typeof(result->'blocked')='array' then result->'blocked' else '[]'::jsonb end) entry
        union
        select entry->>'sourceKey',entry->>'reason' from jsonb_array_elements(
          case when jsonb_typeof(result->'demaeVpsPublicPriceEvidence'->'entries')='array'
            then result->'demaeVpsPublicPriceEvidence'->'entries' else '[]'::jsonb end) entry
          where entry->>'status'='held'
      ) held join lateral jsonb_array_elements(coalesce(payload->'targets','[]'::jsonb)) target
        on target->>'sourceKey'=held.key
    ) end as "heldTargets",
    case when last_error<>'' then (select jsonb_object_agg(target->>'sourceKey',coalesce(target->>'sourceName',target->>'name'))
      from jsonb_array_elements(coalesce(payload->'targets','[]'::jsonb)) target where target->>'sourceKey' is not null) else '{}'::jsonb end as "targetNames",
    coalesce((select jsonb_object_agg(target->>'sourceKey',jsonb_build_object(
      'targetName',target->>'name','targetKind',target->>'kind',
      'parentName',(select case when count(*)=1 then min(parent->>'name') end
        from jsonb_array_elements(coalesce(payload->'targets','[]'::jsonb)) parent
        where parent->>'targetId'=target->>'parentId'
          and ((target->>'kind'='option' and parent->>'kind'='option_group') or (target->>'kind'='item' and parent->>'kind'='category')))))
      from jsonb_array_elements(coalesce(payload->'targets','[]'::jsonb)) target
      where target->>'sourceKey' is not null and (
        target->>'sourceKey'=coalesce(nullif(result->'progress'->>'sourceKey',''),result->'progress'->'authorityOperation'->>'sourceKey')
        or target->>'sourceKey' in (select entry->>'sourceKey'
          from jsonb_array_elements(case when jsonb_typeof(result->'progress'->'recent')='array' then result->'progress'->'recent' else '[]'::jsonb end)
            with ordinality as recent(entry,ordinal) where ordinal<=10)
      )), '{}'::jsonb) as "progressTargets"
    from local_bridge_commands where store_id=${sources[0].store_id} and payload->>'sourceId'=${sources[0].id}::text
      and ((platform='uber_eats' and command_type='capture_menu_snapshot' and payload->'authoritativeSource'='true'::jsonb)
        or (platform in ('rocket_now','demae_can') and command_type='publish_menu_changes' and payload->'authoritativePublication'='true'::jsonb))
    order by created_at desc,id desc limit 80` : [];
  if (sources[0]?.store_id) annotateTraffic({storeId:String(sources[0].store_id)});
  const jobHistory=history.map(({targetNames,progressTargets,...job})=>Object.assign(job,{progress:projectMenuSyncProgress(job.progress,progressTargets)},menuSyncIssueContext(String(job.last_error??''),(targetNames??{}) as Record<string,string>)));
  const currentJobHistory=sources[0]?.demaeManualOnly===true
    ? jobHistory.filter(row=>row.platform!=='demae_can')
    : jobHistory;
  const jobs=currentJobHistory.filter((row,index)=>currentJobHistory.findIndex(other=>other.platform===row.platform)===index);
  const activeJobs=jobs.filter(job=>job.status==='pending'||job.status==='processing').length
    + Number(orderJob?.current===true&&orderJob.status==='processing')
    +(demaeOrderCoverage?.kinds.reduce((count,row)=>count+row.pending+row.processing,0)??0);
  annotateTraffic({jobs:activeJobs,result:activeJobs?'work':'empty'});
  // Inventory/audit commands also carry sourceId. Their successful read or
  // stock change is not a full menu publication, nor an authoritative capture.
  const successes=sources.length?await sql`select distinct on(platform) platform,payload->>'revision' as revision,completed_at
    from local_bridge_commands where store_id=${sources[0].store_id} and payload->>'sourceId'=${sources[0].id}::text
      and status='succeeded' and completed_at is not null
      and (platform<>'demae_can' or (
        result->>'outcome' is distinct from 'partial'
        and not exists(select 1 from jsonb_array_elements(
          case when jsonb_typeof(result->'demaeVpsPublicPriceEvidence'->'entries')='array'
            then result->'demaeVpsPublicPriceEvidence'->'entries' else '[]'::jsonb end) quote
          where quote->>'status'='held')
      ))
      and ((platform='uber_eats' and command_type='capture_menu_snapshot' and payload->'authoritativeSource'='true'::jsonb)
        or (platform in ('rocket_now','demae_can') and command_type='publish_menu_changes' and payload->'authoritativePublication'='true'::jsonb))
    order by platform,completed_at desc,created_at desc,id desc`:[];
  const devices=sources.length?await sql`select platform,max(last_seen_at) as last_seen_at from local_bridge_devices where store_id=${sources[0].store_id} and is_enabled=true group by platform`:[];
  const prices = sources.length ? await sql`select o.target_id::text as id,o.kind,o.price_mode as mode,o.last_uber_price::float as "uberPrice",coalesce(i.name,p.name) as name,case when o.kind='item' then i.base_price else p.price_delta end::float as price from menu_uber_objects o left join menu_catalog_items i on o.kind='item' and i.id=o.target_id left join menu_options p on o.kind='option' and p.id=o.target_id where o.source_id=${sources[0].id} and o.kind in ('item','option') and not o.archived order by o.kind,name` : [];
  const scopedReview=sourceRow?.removalReview?.storePublication;
  const scopedJobs=scopedReview?.queuedAt?history.filter(job=>job.storePublicationCaptureId===scopedReview.expectedCaptureId):[];
  const scopedPreflightFailed=scopedJobs.length===2&&scopedJobs.every(job=>job.status==='failed'&&(
    job.platform==='rocket_now'&&String(job.last_error).startsWith('uber_authority_preflight_blocked:')
    ||job.platform==='demae_can'&&job.last_error==='demae_vps_confirmed_failed'));
  const source=sourceRow?{
    ...Object.fromEntries(Object.entries(sourceRow).filter(([key])=>!['demaeOrderConfig','publish_config','reviewCaptureStatus'].includes(key))),
    removalReview:scopedReview && (sourceRow.reviewCaptureStatus==='failed'||scopedPreflightFailed)
      ? {...sourceRow.removalReview,storePublication:{...scopedReview,
        ...(sourceRow.reviewCaptureStatus==='failed'?{failed:true}:{}),...(scopedPreflightFailed?{preflightFailed:true}:{})}}
      : sourceRow.removalReview,
    storeOnlyRemovalEnabled:storeMenuPublicationEnabled(sourceRow)&&Boolean(demaeVpsFull),
    storeOnlyRemovalRequired:storeMenuPublicationRequired(sourceRow),
  }:null;
  const {loadUberOsReadReview}=await import('../../../../lib/uber-os-read-review-store');
  const osReadReview=sourceRow?.enabled
    ? await loadUberOsReadReview(String(sourceRow.id),String(sourceRow.store_id)).catch(()=>null)
    : null;
  return Response.json({source,osReadReview,runs,jobs,jobHistory,successes,devices,prices,demaeAutoOrder,demaeOrderScope,orderJob,demaeOrderCoverage,
    demaeVpsAvailable,demaeVpsFull:Boolean(demaeVpsFull),nextCheck:nextMenuCheck()},{headers:{'Cache-Control':'no-store'}});
});
export async function POST(request: Request) {
  const session=await requireMasterOsSession();
  if (!session) return Response.json({error:'権限がありません。'},{status:403});
  const value:unknown=await request.json().catch(()=>({}));
  const body=value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
  const sources = await sql`select id::text,brand_id::text,store_id::text,uber_store_uuid,revision,enabled,auto_publish,publish_config
    from menu_uber_sources where brand_id::text=${String(body.brandId??'')} and enabled=true`;
  if (!sources.length) return Response.json({error:'Uber メニュー連携はまだ有効になっていません。'},{status:409});
  if (body.action==='approve-removal-for-store') {
    const [source]=sources;
    if (body.storeId!==source.store_id || !storeMenuPublicationEnabled(source) ||
      !hasDemaeVpsFullPolicy(source.publish_config.demae_can) || typeof body.reviewToken!=='string')
      return Response.json({error:'この店舗の連携先に限定した更新を承認できません。'},{status:409});
    const captureId=randomUUID();
    const capture={brandId:source.brand_id,sourceId:source.id,trigger:'manual',authoritativeSource:true,
      expectedUberStoreUuid:source.uber_store_uuid,ruleVersion:'uber-authority-v1',targets:[],reviewToken:body.reviewToken};
    const [,queued]=await sql.transaction([
      sql`select lock_menu_uber_revision(${source.id},${source.revision})`,
      sql`with approved as (
        update menu_uber_sources s set publish_config=jsonb_set(publish_config,'{removalReview,storePublication}',
          jsonb_build_object('storeId',s.store_id,'approvedBy',${session.id}::text,'approvedAt',now(),'expectedCaptureId',${captureId}::text)),updated_at=now()
        where s.id::text=${source.id} and s.store_id::text=${source.store_id} and s.revision=${source.revision}
          and s.publish_config=${JSON.stringify(source.publish_config)}::jsonb and s.enabled and s.auto_publish
          and s.publish_config->'removalReview'->>'revision'=s.revision::text
          and s.publish_config->'removalReview'->>'token'=${body.reviewToken}
          and s.publish_config->'removalReview'->>'approvedAt' is null
          and (
            s.publish_config->'removalReview'->'storePublication' is null
            or (s.publish_config->'removalReview'->'storePublication'->>'queuedAt' is null and exists(
              select 1 from local_bridge_commands failed where failed.store_id=s.store_id
                and failed.id::text=s.publish_config->'removalReview'->'storePublication'->>'expectedCaptureId' and failed.status='failed'))
            or (select count(*)=2 and count(distinct job.platform)=2 and bool_and(job.status='failed' and (
              job.platform='rocket_now' and job.last_error like 'uber_authority_preflight_blocked:%'
              or job.platform='demae_can' and job.last_error='demae_vps_confirmed_failed'
                and job.result->'demaeVpsFailure'->>'state'='confirmed_failed'
                and not (job.result ? 'demaeVpsWriteGrantedAt')
            )) from local_bridge_commands job where job.store_id=s.store_id and job.command_type='publish_menu_changes'
              and job.payload->>'sourceId'=s.id::text and job.platform in ('rocket_now','demae_can')
              and job.payload->'storePublication'->>'expectedCaptureId'=s.publish_config->'removalReview'->'storePublication'->>'expectedCaptureId'
              and job.payload->'storePublication'->>'token'=s.publish_config->'removalReview'->>'token')
          )
          and not exists(select 1 from local_bridge_commands active where active.store_id=s.store_id
            and active.status in ('pending','processing') and (
              active.payload->>'sourceId'=s.id::text
              or active.platform in ('rocket_now','demae_can') and active.status='processing'))
        returning s.store_id,s.publish_config->'removalReview'->>'observedAt' as observed
      )
      insert into local_bridge_commands(id,store_id,platform,command_type,idempotency_key,payload,available_at)
      select ${captureId},store_id,'uber_eats','capture_menu_snapshot',${'uber-store-review:'+captureId},
        ${JSON.stringify(capture)}::jsonb,greatest(now(),observed::timestamptz+interval '1 minute') from approved returning id`
    ]).catch(error=>{
      if(error instanceof Error&&error.message.includes('uber_source_revision_conflict'))return [[],[]];
      throw error;
    });
    if (!queued.length) return Response.json({error:'確認対象が変更されたか、同期が実行中です。状態を更新してください。'},{status:409});
    await publishBridgeCommandAvailable(String(source.store_id)).catch(()=>undefined);
    return Response.json({approved:true,queued:1});
  }
  if(body.action==='approve-removal') {
    const source=sources[0];
    if (storeMenuPublicationRequired(source) || source.publish_config?.removalReview?.storePublication)
      return Response.json({error:'この店舗では連携先に限定した承認を使用してください。'},{status:409});
    const rows=await sql`update menu_uber_sources set publish_config=jsonb_set(publish_config,'{removalReview}',
        (publish_config->'removalReview')||jsonb_build_object('approvedBy',${session.id}::text,'approvedAt',now())),updated_at=now()
      where id::text=${source.id} and store_id=${source.store_id} and enabled and revision=${source.revision}
        and publish_config->'removalReview'->>'revision'=revision::text
        and publish_config->'removalReview'->>'token'=${String(body.reviewToken??'')}
        and publish_config->'removalReview'->>'approvedAt' is null
      returning id`;
    return rows.length?Response.json({approved:true}):Response.json({error:'確認対象が変わりました。状態を更新してください。'},{status:409});
  }
  if(body.action==='scan') return Response.json(await scheduleUberSourceScans(sources[0].store_id));
  if(body.action==='retry-demae-vps'||body.action==='retry-rocket-vps') {
    const source=sources[0];
    const demaeRetryReason=scopedDemaeVpsRetryReasonSql(String(source.store_id));
    const recovery=body.action==='retry-rocket-vps' ? mayRetryScopedRocketGroupSql()
      : sql`${demaeRetryReason} is not null`;
    const retryHistory=body.action==='retry-rocket-vps' ? sql`jsonb_build_object('scopedRocketGroupRetryAt',now())`
      : sql`case when ${demaeRetryReason}='demae_price_hold'
        then jsonb_build_object('scopedDemaePriceRetryAt',now()) else '{}'::jsonb end`;
    const declined=()=>Response.json({error:body.language==='zh'||body.language==='zh-Hans'
      ?'这笔任务目前无法交由东京 VPS 重试。请刷新同步状态。'
      :body.language==='zh-Hant'?'這筆任務目前無法交由東京 VPS 重試。請重新整理同步狀態。'
        :'この同期は現在東京 VPS で再試行できません。同期状態を更新してください。'},{status:409});
    if (source.id!==demaeVpsScope.sourceId || source.store_id!==demaeVpsScope.storeId ||
      body.storeId!==source.store_id || typeof body.jobId!=='string' ||
      !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(body.jobId)) return declined();
    const [,,rows]=await sql.transaction([
      lockBridgeExecutionRoute(String(source.store_id)),
      sql`select lock_menu_uber_revision(${source.id},${source.revision})`,
      sql`update local_bridge_commands set status='pending',available_at=now(),completed_at=null,claimed_at=null,
        attempts=0,claimed_by_device_id=null,claim_expires_at=null,last_error='',updated_at=now(),result='{}'::jsonb,
        payload=payload||jsonb_build_object('manualRetryAt',now())||${retryHistory}
        where id::text=${body.jobId} and ${recovery}
        returning id::text,platform`,
    ]).catch(error=>{
      if(error instanceof Error&&error.message.includes('uber_source_revision_conflict'))return [[],[],[]];
      throw error;
    });
    if(!rows.length)return declined();
    await publishBridgeCommandAvailable(String(source.store_id)).catch(()=>undefined);
    return Response.json({queued:1,blocked:[],jobs:rows});
  }
  if(body.action==='retry') {
    const source=sources[0],id=typeof body.jobId==='string'?body.jobId.trim():'';
    const language=typeof body.language==='string'?body.language:'ja';
    const humanIssue=(detail:string)=>{
      const issue=menuSyncIssue(detail,language);
      return {reason:`${issue?.title??''} ${issue?.action??''}`.trim()
        .replace(/[\u0000-\u001f\u007f\u2028\u2029]/gu,' ').slice(0,800),retry:issue?.retry===true};
    };
    if(!id||id.length>80) {
      const blocked=humanIssue('uber_publication_reconcile_conflict');
      return Response.json({error:blocked.reason,queued:0,blocked:[blocked],jobs:[]},{status:409});
    }
    // AI preparation is permitted only for the exact latest failed command.
    // The shared reconciler rechecks these guards atomically before requeueing.
    // Do not fetch a payload into this API response or infer native rejection
    // details from an older AI-only error string.
    const failures=await sql`select c.platform,c.last_error,c.payload ? 'storePublication' as "storePublication",
      coalesce(c.result ? 'nameAdaptationDiagnostic',false) as "hasNameDiagnostic"
      from local_bridge_commands c join menu_uber_sources s on s.id::text=c.payload->>'sourceId'
      where c.id::text=${id} and c.store_id::text=${source.store_id} and s.store_id=c.store_id
        and s.id::text=${source.id} and s.enabled=true and s.auto_publish=true
        and s.revision=${Number(source.revision)} and c.payload->>'revision'=s.revision::text
        and c.status='failed' and c.command_type='publish_menu_changes' and c.payload->>'authoritativePublication'='true'
        and c.platform in ('rocket_now','demae_can')
        and coalesce(c.payload->'pendingRemovals','[]'::jsonb)='[]'::jsonb
        and not exists(select 1 from local_bridge_commands newer where newer.store_id=c.store_id
          and newer.payload->>'sourceId'=c.payload->>'sourceId' and newer.id<>c.id
          and ((newer.platform=c.platform and newer.command_type='publish_menu_changes' and (newer.created_at>c.created_at
            or (newer.created_at=c.created_at and newer.id>c.id))) or newer.status in ('pending','processing')))`;
    const failure=failures[0];
    if (failure?.platform === 'demae_can' && await isDemaeManualOnly(String(source.store_id))) {
      return Response.json({error:demaeManualOnlyError},{status:409});
    }
    if(failure?.storePublication===true) {
      const [,retry]=await sql.transaction([
        sql`select lock_menu_uber_revision(${source.id},${source.revision})`,
        sql`update local_bridge_commands c set status='pending',available_at=now(),completed_at=null,claimed_at=null,
          attempts=0,claimed_by_device_id=null,claim_expires_at=null,last_error='',updated_at=now(),
          payload=c.payload||jsonb_build_object('manualRetryAt',now())
          from menu_uber_sources s where s.id::text=${source.id} and c.id::text=${id} and c.status='failed'
          and ${storeMenuPublicationScopeSql(sql,{source:sql`s`,command:sql`c`})}
          and not (c.result ? 'demaeVpsWriteGrantedAt')
          and c.result->'progress'->>'phase' in ('locating','preflight','blocked')
          and not exists(select 1 from local_bridge_commands active where active.id<>c.id and active.store_id=c.store_id
            and active.status in ('pending','processing') and (active.platform=c.platform or active.payload->>'sourceId'=s.id::text))
          returning c.id::text,c.platform`
      ]);
      if(!retry.length)return Response.json({error:'前回の書き込み結果を店舗の管理画面で確認してください。'},{status:409});
      await publishBridgeCommandAvailable(String(source.store_id)).catch(()=>undefined);
      return Response.json({queued:1,blocked:[],jobs:retry});
    }
    const nativeFailure=failure&&/^uber_authority_(?:content_failed|preflight_blocked):/.test(String(failure.last_error??''));
    if(failure&&(failure.hasNameDiagnostic===true||nativeFailure)) {
      const {adaptRejectedUberMenuName,MenuNameAdaptationConflict}=await import('../../../../lib/uber-menu-name-adaptation-store');
      try {await adaptRejectedUberMenuName({commandId:id,storeId:source.store_id,platform:String(failure.platform),error:String(failure.last_error),status:'failed'});}
      catch(error) {
        const message=error instanceof Error?error.message:'';
        const detail=error instanceof MenuNameAdaptationConflict?'uber_publication_reconcile_conflict'
          :/^menu_name_ai_(?:unavailable|timeout|invalid|unsafe|exhausted|recovery_unavailable)(?::|$)/.test(message)?message:'menu_name_ai_unavailable';
        const blocked={platform:String(failure.platform),...humanIssue(detail)};
        return Response.json({error:blocked.reason,queued:0,blocked:[blocked],jobs:[]},{status:409});
      }
    }
    let reconciled;
    try {reconciled=await reconcileUberPublications({sourceId:String(source.id),storeId:String(source.store_id),
      revision:Number(source.revision),mode:'manual',jobId:id});}
    catch {
      const blocked=humanIssue('uber_publication_reconcile_conflict');
      return Response.json({error:blocked.reason,queued:0,blocked:[blocked],jobs:[]},{status:409});
    }
    const blocked=reconciled.blocked.slice(0,2).map(row=>({
      ...(['rocket_now','demae_can'].includes(String(row.platform))?{platform:String(row.platform)}:{}),...humanIssue(row.code)
    }));
    const jobs=reconciled.jobs.slice(0,2).map(row=>({id:String(row.id).slice(0,80),platform:String(row.platform)}));
    if(!reconciled.queued&&!blocked.length)blocked.push(humanIssue('uber_publication_reconcile_conflict'));
    if(reconciled.queued)await publishBridgeCommandAvailable(String(source.store_id)).catch(()=>undefined);
    return Response.json({queued:reconciled.queued,blocked,jobs,
      ...(!reconciled.queued?{error:blocked[0].reason}:{})},{status:reconciled.queued?200:409});
  }
  if(body.action==='price') return Response.json({error:'価格は Uber で変更し、最新メニューを読み取ってください。'},{status:409});
  return Response.json({error:'操作が不正です。'},{status:400});
}

import { normalizeScaleProgress, type ScaleProgress } from "../../../../../lib/store-relay-scale-diagnostics-policy";
import { storeRelayRealtimeConfig } from '../../../../../lib/store-relay-realtime';
import { acceptScaleDiagnostics, recordScaleFault, type ScaleServerFault } from '../../../../../lib/store-relay-scale-diagnostics';
import { randomUUID } from 'node:crypto';
import { sql } from '../../../../../lib/db';
import { annotateTraffic, withTrafficDiagnostics } from '../../../../../lib/foundr1-traffic-diagnostics';
import { activeRelayDevice, relayDeviceTokenHash, relayError, relayResponse, relayRegisterOpenSql } from '../../../../../lib/store-relay';
import { evaluatePosScaleFilter, normalizePosScaleFilterSettings } from '../../../../../lib/pos-scale-filter';
import { parseAndScaleLine } from '../../../../../lib/store-relay-policy';
import { cancelRefundedRelayJobs, relayJobCanPrintSql, relayJobHasRefundSql, relayPrintLock, relayReceiptWithRefundNotice } from '../../../../../lib/store-relay-print-policy';
import { cancelIneligiblePosPrintRelayJobs, posPrintDocumentRelayEligibleSql, posPrintDocumentRelayOwnedSql } from '../../../../../lib/pos-print-document-ledger';
export const dynamic='force-dynamic';

// Stop consuming a misframed body before parsing any unverified JSON.
async function readFixedJson(request: Request, length: number) {
  const reader = request.body?.getReader();
  const bytes = new Uint8Array(length);
  let size = 0;
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.byteLength > length - size) {
          void reader.cancel().catch(() => undefined);
          relayError('リクエストの長さが一致しません。', 400);
        }
        bytes.set(value, size);
        size += value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
  }
  if (size !== length) relayError('リクエストの長さが一致しません。', 400);
  return new Response(bytes).json();
}

async function reportHeartbeat(hash: string, status: { printer: string; scale: string; version: number; scaleTareVersion: number; scaleProgress?: ScaleProgress }) {
  // Lock the credential and its station before taking the snapshot. A rotation or
  // revocation that wins the lock must reject every read and write in this batch.
  const [, rows] = await sql.transaction([
    sql`select 1 / case when count(*) = 1 then 1 else 0 end from (
      select d.id from store_relay_stations s join store_relay_devices d on d.station_id = s.id
      where d.token_hash = ${hash} and not d.revoked and s.enabled for update of s,d
    ) verified`,
    sql`with reported as (
      update store_relay_devices d set heartbeat_at = now(), status = ${JSON.stringify(status)}::jsonb
      from store_relay_stations s
      where s.id = d.station_id and d.token_hash = ${hash} and not d.revoked and s.enabled
      returning d.station_id
    ), duty as materialized (
      select s.id, s.store_id, s.print_enabled, s.scale_enabled, s.scale_sequence, s.scale_session,
        s.scale_tare_context, s.owner_until, s.epoch, (${sql.unsafe(relayRegisterOpenSql)}) as register_open
      from store_relay_stations s where s.id = (select station_id from reported)
    ), cleared as (
      update store_relay_stations s set scale_reading = null, scale_received_at = null, scale_filter_state = '{}'::jsonb,
        scale_session = case when duty.register_open then s.scale_session else null end,
        scale_tare_context = case when duty.register_open then s.scale_tare_context else '{}'::jsonb end
      from duty where duty.id = s.id
        and (${status.scale !== 'connected'} or not duty.scale_enabled or duty.owner_until <= now() or not duty.register_open)
        and (s.scale_reading is not null or s.scale_received_at is not null or s.scale_filter_state <> '{}'::jsonb
          or (not duty.register_open and (s.scale_session is not null or s.scale_tare_context <> '{}'::jsonb)))
    )
    select id, store_id, print_enabled, register_open and scale_enabled as scale_enabled, scale_sequence,
      register_open, case when not register_open then 15000
        when scale_enabled and owner_until > now() then case when scale_session is null then 1000 else 3000 end else 10000 end as heartbeat_interval_ms,
      case when exists(select 1 from store_relay_print_jobs j where j.station_id = duty.id and j.state in ('pending','sending'))
        then 3000 else 15000 end as print_interval_ms,
      case when register_open and owner_until > now() then scale_session else null end as scale_session,
      case when register_open and owner_until > now() and scale_session is not null then scale_tare_context else '{}'::jsonb end as scale_tare_context,
      epoch from duty`
  ]);
  if (!rows[0]) relayError('端末認証が無効です。', 401);
  return rows[0];
}

const postRelayAgent=withTrafficDiagnostics('agent_relay',async(request:Request)=>{
  try{
    const hash=relayDeviceTokenHash(request);
    // A short, unencoded body may be parsed within this fixed budget. Larger and
    // streamed bodies still authenticate before being consumed.
    const length=request.headers.get('content-length') ?? '';
    const bounded=/^\d{1,4}$/.test(length) && Number(length)<=4096 &&
      !request.headers.has('transfer-encoding') && !request.headers.has('content-encoding');
    let device=bounded ? null : await activeRelayDevice(request);
    const b=await (bounded ? readFixedJson(request,Number(length)) : request.json()).catch(async error=>{
      if(!device) await activeRelayDevice(request);
      throw error;
    });
    if(b?.action==='heartbeat'){
      const status={printer:String(b.status?.printer||'unknown').slice(0,120),scale:String(b.status?.scale||'not_configured').slice(0,120),version:1,scaleTareVersion:b.status?.scaleTareVersion===1?1:0};
      const scaleProgress = normalizeScaleProgress(b.status?.scaleProgress);
      const station=await reportHeartbeat(hash,{...status,...(scaleProgress ? {scaleProgress} : {})});
      annotateTraffic({action:'heartbeat',storeId:String(station.store_id),stationId:String(station.id),
        duty:station.register_open===false?'closed':station.heartbeat_interval_ms===3000?'weighing':'open_idle'});
      const realtime=b.status?.realtimeVersion===1?storeRelayRealtimeConfig(String(station.id)):undefined;
      const diagnosticAcceptedIds=await acceptScaleDiagnostics({source:'android',hash},b.diagnostics);
      // Time must be sampled within the authenticated heartbeat round trip. The
      // phone uses its monotonic receive time to derive a conservative Q timestamp.
      const scaleServerNowMs=b.status?.scaleClockVersion===1?Date.now():undefined;
      if(!realtime)return Response.json({ok:true,station:{...station,diagnosticAcceptedIds,scaleServerNowMs}});
      const heartbeatInterval=station.heartbeat_interval_ms===1000?10000:station.heartbeat_interval_ms;
      return Response.json({ok:true,station:{...station,heartbeat_interval_ms:heartbeatInterval,realtime,diagnosticAcceptedIds,scaleServerNowMs}});
    }
    device??=await activeRelayDevice(request);
    annotateTraffic({storeId:String(device.store_id),stationId:String(device.station_id)});
    annotateTraffic({action:typeof b?.action==='string'?b.action:undefined});
    const lock=sql`select s.id from store_relay_stations s join store_relay_devices d on d.station_id=s.id
      where d.id=${device.id}::uuid and not d.revoked and s.enabled for update of s,d`;
    // Recheck the credential inside every transaction: revocation must fence in-flight requests.
    const guard=sql`select 1 / case when exists(select 1 from store_relay_devices d join store_relay_stations s on s.id=d.station_id
      where d.id=${device.id}::uuid and d.token_hash=${hash} and not d.revoked and s.enabled) then 1 else 0 end`;
    if(b.action==='claim'){
      const claim=randomUUID();
      const results=await sql.transaction([lock,guard,relayPrintLock(String(device.store_id)),
        // Handoff and refunds lock the order. Lock only this station's pending
        // ledger orders, then obtain a fresh statement snapshot before dequeue.
        sql`select o.id from store_customer_orders o where o.store_id=${device.store_id}::uuid
          and exists(select 1 from store_relay_print_jobs j where j.order_id=o.id
            and j.station_id=${device.station_id}::uuid and j.state='pending'
            and ${sql.unsafe(posPrintDocumentRelayOwnedSql)}) order by o.id for update of o`,
        cancelRefundedRelayJobs(String(device.store_id)),
        cancelIneligiblePosPrintRelayJobs(String(device.store_id),String(device.station_id)),
        // Expire abandoned sends under the same store-wide lock as the claim.
        sql`update store_relay_print_jobs set state='uncertain',error='印刷結果を確認できません。実物を確認してください。',updated_at=now()
          where store_id=${device.store_id}::uuid and state='sending' and claimed_at<now()-interval '2 minutes'`,
        sql`with candidate as (select j.id from store_relay_print_jobs j
          join store_relay_stations s on s.id=j.station_id
          where j.station_id=${device.station_id}::uuid and s.enabled and s.print_enabled and j.state='pending'
            -- Uncertain jobs stay available for physical review without holding the send slot.
            and not exists(select 1 from store_relay_print_jobs x where x.store_id=j.store_id and x.state='sending')
            and ((not ${sql.unsafe(posPrintDocumentRelayOwnedSql)} and ${sql.unsafe(relayJobCanPrintSql)})
              or (${sql.unsafe(posPrintDocumentRelayOwnedSql)} and ${sql.unsafe(posPrintDocumentRelayEligibleSql)}))
          order by j.created_at,j.sequence,j.id limit 1 for update of j skip locked)
          update store_relay_print_jobs j set state='sending',claimed_by=${device.id}::uuid,claim_token=${claim}::uuid,claimed_at=now(),updated_at=now()
          from candidate where j.id=candidate.id returning j.id,j.claim_token,j.payload,
            (j.kind='receipt' and ${sql.unsafe(relayJobHasRefundSql)}) as receipt_has_refund`]);
      const job=results[7][0];
      annotateTraffic({result:job?'claimed':'empty'});
      // Only the delivered copy is labelled; its saved original amounts and payload stay intact.
      if(job?.receipt_has_refund)job.payload=relayReceiptWithRefundNotice(job.payload);
      return Response.json({ok:true,job:job||null});
    }
    if(b.action==='ack'){
      const state=b.result==='sent'?'sent':'uncertain';
      const results=await sql.transaction([lock,guard,sql`update store_relay_print_jobs set state=${state},error=${String(b.error||'').slice(0,500)},updated_at=now()
        where id::text=${String(b.jobId||'')} and station_id=${device.station_id}::uuid and claimed_by=${device.id}::uuid
          and claim_token::text=${String(b.claimToken||'')} and (state in ('sending','uncertain') or (state='sent' and ${state}='sent')) returning id`]);
      if(!results[2][0])relayError('印刷タスクの実行権が失効しました。');
      annotateTraffic({result:state});
      return Response.json({ok:true});
    }
    if(b.action==='reading'){
      const failReading:(reason:ScaleServerFault,message:string,status?:number)=>never=(reason,message,status=409)=>{
        recordScaleFault(String(device.station_id),b.scaleSession,reason);
        return relayError(message,status);
      };
      const reading=parseAndScaleLine(String(b.line||''));const sequence=Number(b.sequence),measuredAt=Number(b.measuredAt);
      if(!Number.isSafeInteger(sequence)||sequence<0)failReading('bad_frame','計量データが不正です。',400);
      // Preserve measurement time: a slow upload must not make an old reading fresh again.
      const invalidTime=!Number.isSafeInteger(measuredAt)||measuredAt<Date.now()-5000||measuredAt>Date.now()+1000;
      const snapshots=await sql`select (${sql.unsafe(relayRegisterOpenSql)}) as register_open,s.scale_sequence,s.scale_session,s.epoch,s.scale_filter_state,s.scale_tare_context,
        extract(epoch from s.scale_received_at)*1000 as scale_received_ms,d.heartbeat_at::text as device_heartbeat_at,
        coalesce(p.scale_filter_settings,'{}'::jsonb) as scale_filter_settings
        from store_relay_stations s left join pos_store_settings p on p.store_id=s.store_id
        join store_relay_devices d on d.station_id=s.id and d.id=${device.id}::uuid
        where s.id=${device.station_id}::uuid`;
      const snapshot=snapshots[0];
      if(!snapshot?.register_open)failReading('register_closed','開店確認後に計量を開始してください。');
      if(!snapshot||String(snapshot.scale_session||'')!==String(b.scaleSession||'')||Number(snapshot.epoch)!==Number(b.epoch))failReading('wrong_session','計量セッションが終了しました。');
      const filterSettings=normalizePosScaleFilterSettings(snapshot.scale_filter_settings);
      const previousSequence=Number(snapshot.scale_sequence);
      if(!Number.isSafeInteger(previousSequence)||sequence<=previousSequence)failReading('old_sequence','新しい計量データを取得してください。');
      const tareContext=snapshot.scale_tare_context||{};
      const filterLock=sql`select pg_advisory_xact_lock(hashtextextended(${`pos-scale-filter:${device.store_id}`},0))`;
      const backwards=filterSettings.enabled&&snapshot.scale_received_ms!=null&&measuredAt<=Number(snapshot.scale_received_ms);
      if(!reading||invalidTime||backwards){
        if(filterSettings.enabled){
          // A newly authenticated bad frame invalidates evidence; old/replayed requests cannot clear a newer window.
          const reset=await sql.transaction([lock,guard,filterLock,sql`update store_relay_stations s set scale_filter_state='{}'::jsonb,
            scale_reading=null,scale_received_at=null,scale_sequence=${sequence}
            where id=${device.station_id}::uuid and enabled and scale_enabled and owner_until>now() and (${sql.unsafe(relayRegisterOpenSql)})
              and scale_session::text=${String(b.scaleSession||'')} and epoch=${Number(b.epoch)||-1}
              and scale_sequence=${previousSequence} and scale_filter_state=${JSON.stringify(snapshot.scale_filter_state||{})}::jsonb
              and scale_tare_context=${JSON.stringify(tareContext)}::jsonb
              and coalesce((select scale_filter_settings->>'revision' from pos_store_settings p where p.store_id=s.store_id),'')=${filterSettings.revision}
              and exists(select 1 from store_relay_devices d where d.id=${device.id}::uuid and d.status->>'scale'='connected'
                and (${!filterSettings.enabled} or d.heartbeat_at::text is not distinct from ${snapshot.device_heartbeat_at}))
              and (coalesce(scale_tare_context->>'mode','device_net')<>'preset' or (scale_tare_context->>'token'=${String(b.tareToken||'')}
                and ${Boolean(b.tareToken)} and exists(select 1 from store_relay_devices d where d.id=${device.id}::uuid and d.status->'scaleTareVersion'='1'::jsonb))) returning id`]);
          if(!reset[3][0])failReading(!reading?'bad_frame':invalidTime?'bad_time':'out_of_order','計量セッションが終了しました。');
        }
        if(!reading)failReading('bad_frame','計量データが不正です。',400);
        failReading(invalidTime?'bad_time':'out_of_order','新しい計量データを取得してください。スマホの日時も確認してください。');
      }
      const filtered=evaluatePosScaleFilter({settings:filterSettings,state:snapshot.scale_filter_state||{},
        contextKey:JSON.stringify([device.id,snapshot.epoch,snapshot.scale_session,tareContext]),reading,measuredAt,
        tareGrams:tareContext.mode==='preset'?Number(tareContext.tareGrams):0,newWindowId:randomUUID()});
      const effectiveReading=filtered.reading;
      const results=await sql.transaction([lock,guard,filterLock,sql`with frame_time as materialized (select clock_timestamp() as checked_at), updated as (
        update store_relay_stations s set scale_reading=case
          when ${filterSettings.enabled} and to_timestamp(${measuredAt}/1000.0)<=frame_time.checked_at-interval '5 seconds' then null
          when scale_tare_context->>'mode'='preset'
          then ${effectiveReading?JSON.stringify(effectiveReading):null}::jsonb || jsonb_build_object('mode','preset','grossGrams',${effectiveReading?.grams??null}::numeric,
            'rawGrossGrams',${reading.grams}::numeric,
            'grams',round((${effectiveReading?.grams??null}::numeric-(scale_tare_context->>'tareGrams')::numeric)*1000)/1000,
            'tareGrams',(scale_tare_context->>'tareGrams')::numeric,'tarePresetId',scale_tare_context->>'presetId',
            'settingsRevision',scale_tare_context->>'settingsRevision','tareToken',scale_tare_context->>'token')
          else ${effectiveReading?JSON.stringify(effectiveReading):null}::jsonb end,
        scale_filter_state=case when ${filterSettings.enabled} and to_timestamp(${measuredAt}/1000.0)<=frame_time.checked_at-interval '5 seconds' then '{}'::jsonb else ${JSON.stringify(filtered.state)}::jsonb end,
        scale_sequence=${sequence},scale_received_at=case when ${filterSettings.enabled} and to_timestamp(${measuredAt}/1000.0)<=frame_time.checked_at-interval '5 seconds' then null else to_timestamp(${measuredAt}/1000.0) end
        from frame_time where id=${device.station_id}::uuid and enabled and scale_enabled and owner_until>now() and (${sql.unsafe(relayRegisterOpenSql)})
          and scale_session::text=${String(b.scaleSession||'')} and epoch=${Number(b.epoch)||-1}
          and scale_sequence=${previousSequence}
          and scale_filter_state=${JSON.stringify(snapshot.scale_filter_state||{})}::jsonb
          and scale_tare_context=${JSON.stringify(tareContext)}::jsonb
          and coalesce((select scale_filter_settings->>'revision' from pos_store_settings p where p.store_id=s.store_id),'')=${filterSettings.revision}
          and (${!filterSettings.enabled} or scale_received_at is null or to_timestamp(${measuredAt}/1000.0)>scale_received_at)
          and exists(select 1 from store_relay_devices d where d.id=${device.id}::uuid and d.status->>'scale'='connected'
                and (${!filterSettings.enabled} or d.heartbeat_at::text is not distinct from ${snapshot.device_heartbeat_at}))
          and (coalesce(scale_tare_context->>'mode','device_net')<>'preset' or (scale_tare_context->>'token'=${String(b.tareToken||'')}
            and ${Boolean(b.tareToken)} and exists(select 1 from store_relay_devices d where d.id=${device.id}::uuid and d.status->'scaleTareVersion'='1'::jsonb)))
          and (${filterSettings.enabled} or to_timestamp(${measuredAt}/1000.0)>frame_time.checked_at-interval '5 seconds')
          returning id,to_timestamp(${measuredAt}/1000.0)>frame_time.checked_at-interval '5 seconds' as fresh
        )
        select id,fresh,null::text as refusal from updated
        union all
        select null::uuid,false,case
          when not s.scale_enabled then 'disabled'
          when not (${sql.unsafe(relayRegisterOpenSql)}) then 'register_closed'
          when s.owner_until is null or s.owner_until<=now() then 'missing_lease'
          when s.scale_session::text is distinct from ${String(b.scaleSession||'')} or s.epoch<>${Number(b.epoch)||-1} then 'wrong_session'
          when s.scale_sequence<>${previousSequence} then 'old_sequence'
          when d.status->>'scale' is distinct from 'connected' then 'device_state'
          when s.scale_tare_context is distinct from ${JSON.stringify(tareContext)}::jsonb
            or (s.scale_tare_context->>'mode'='preset' and (
              not ${Boolean(b.tareToken)} or s.scale_tare_context->>'token' is distinct from ${String(b.tareToken||'')}
              or d.status->'scaleTareVersion' is distinct from '1'::jsonb)) then 'tare_context'
          when coalesce(p.scale_filter_settings->>'revision','')<>${filterSettings.revision} then 'filter_context'
          when ${filterSettings.enabled} and d.heartbeat_at::text is distinct from ${snapshot.device_heartbeat_at} then 'heartbeat_changed'
          when to_timestamp(${measuredAt}/1000.0)<=frame_time.checked_at-interval '5 seconds' then 'bad_time'
          when ${filterSettings.enabled} and s.scale_received_at>=to_timestamp(${measuredAt}/1000.0) then 'out_of_order'
          else 'changed' end
        from store_relay_stations s cross join frame_time
        left join store_relay_devices d on d.id=${device.id}::uuid and d.station_id=s.id
        left join pos_store_settings p on p.store_id=s.store_id
        where s.id=${device.station_id}::uuid and not exists(select 1 from updated)`]);
      const outcome=results[3][0];
      if(!outcome?.id)failReading((outcome?.refusal||'changed') as ScaleServerFault,'計量セッションが終了しました。');
      if(!outcome.fresh)failReading('bad_time','新しい計量データを取得してください。スマホの日時も確認してください。');
      return Response.json({ok:true});
    }
    relayError('操作が不正です。',400);
  }catch(e){if((e as {code?:string}).code==='22012')return Response.json({error:'端末認証が無効です。'},{status:401});return relayResponse(e);}
});
export async function POST(request:Request){return postRelayAgent(request);}

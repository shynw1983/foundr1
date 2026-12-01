import {createHash} from 'node:crypto';
import {after} from 'next/server';
import {sql} from './db';
import {normalizeScaleDiagnostics,scaleDiagnosticUuid,SCALE_DIAGNOSTICS_DAYS} from './store-relay-scale-diagnostics-policy';
import {relayHash} from './store-relay';
import type {EmployeeSession} from './auth';
import type {RelayOwner} from './store-relay-policy';

const failures = {
  missing_lease: 'server_owner_expired',
  disabled: 'server_scale_disabled',
  register_closed: 'server_register_closed',
  wrong_session: 'server_session_changed',
  old_sequence: 'server_old_sequence',
  bad_frame: 'server_reading_invalid',
  bad_time: 'server_reading_time_invalid',
  out_of_order: 'server_reading_out_of_order',
  device_state: 'server_device_not_connected',
  tare_context: 'server_tare_context_changed',
  filter_context: 'server_filter_context_changed',
  heartbeat_changed: 'server_heartbeat_changed',
  changed: 'server_reading_context_changed',
  adopt_rejected: 'server_adopt_rejected',
  start_rejected: 'server_start_rejected',
} as const;
export type ScaleServerFault = keyof typeof failures;

let serverFaultBucket=-1;
const recentServerFaults=new Set<string>();


type Origin = {source:'android';hash:string} | {source:'pos';owner:RelayOwner;session:EmployeeSession;storeId:string};

export async function acceptScaleDiagnostics(origin: Origin, value: unknown): Promise<string[]|undefined> {
  const {events,expiredIds}=normalizeScaleDiagnostics(value,origin.source);
  if (!events.length) return expiredIds.length ? expiredIds : undefined;
  // The authenticated request still has to match the current pairing or POS lease when diagnostics reach storage.
  const target = origin.source === 'android' ? sql`
    select s.id from store_relay_stations s join store_relay_devices d on d.station_id=s.id
    where d.token_hash=${origin.hash} and not d.revoked and s.enabled and s.scale_enabled
    for share of s,d` : sql`
    select s.id from store_relay_stations s
    where s.id::text=${origin.owner.stationId} and s.store_id::text=${origin.storeId} and s.enabled and s.scale_enabled
      and s.owner_hash=${relayHash(origin.owner.token)} and s.epoch=${origin.owner.epoch}
      and s.owner_employee_id::text=${origin.session.id} and s.owner_session_id=${origin.session.sessionId||''}
      and s.owner_until>clock_timestamp()
    for share of s`;
  try {
    const [,rows] = await sql.transaction([sql`set local statement_timeout = '500ms'`,sql`
      with target as materialized (${target}), incoming as materialized (
        select * from jsonb_to_recordset(${JSON.stringify(events)}::jsonb) as e(
          id uuid,"occurredAt" timestamptz,code text,"sessionId" uuid,"clientVersion" integer,detail integer)
      ), saved as (
        insert into store_relay_scale_diagnostics(station_id,source,id,occurred_at,code,session_id,client_version,detail)
        select target.id,${origin.source},incoming.id,"occurredAt",code,"sessionId","clientVersion",detail
        from target cross join incoming
        on conflict(station_id,source,id) do nothing
      )
      select incoming.id from target cross join incoming`]);
    if (rows.length === 0) return expiredIds.length ? expiredIds : undefined;
    return [...expiredIds,...rows.map(row => String(row.id))];
  } catch {
    // Failed diagnostics never change the response or the guarded business transaction.
    return expiredIds.length ? expiredIds : undefined;
  }
}

export function recordScaleFault(
  stationId: string,
  sourceSession: unknown,
  reason: ScaleServerFault,
) {
  const station=scaleDiagnosticUuid(stationId);
  if(!station)return;
  const sessionId=scaleDiagnosticUuid(sourceSession);
  const now=Date.now();
  const code=failures[reason];
  // Collapse repeated failures across instances into at most one event per station, reason and 30 seconds.
  const bucket=Math.floor(now/30_000);
  if(bucket!==serverFaultBucket){
    serverFaultBucket=bucket;
    recentServerFaults.clear();
  }
  const key=station+':'+code;
  if(recentServerFaults.has(key)||recentServerFaults.size>=512)return;
  recentServerFaults.add(key);
  const id=createHash('sha256').update([key,bucket].join(':')).digest('hex').slice(0,32);
  const save=async () => {
    try {
      await sql`insert into store_relay_scale_diagnostics(station_id,source,id,occurred_at,code,session_id)
        select s.id,'server',${id}::uuid,${new Date(now).toISOString()}::timestamptz,${code},${sessionId}::uuid
        from store_relay_stations s where s.id=${station}::uuid
        on conflict(station_id,source,id) do nothing`;
    } catch {
      // Optional telemetry must tolerate an unapplied migration or transient storage errors.
    }
  };
  try {
    after(save);
  } catch {
    // A missing lifecycle hook must not mask the original error.
  }
}

export async function purgeScaleDiagnostics() {
  try {
    const [result]=await sql`with expired as (
      delete from store_relay_scale_diagnostics where received_at < clock_timestamp()-make_interval(days => ${SCALE_DIAGNOSTICS_DAYS})
      returning 1
    ) select count(*)::int as deleted from expired`;
    return {deleted:Number(result.deleted)};
  } catch (error) {
    if ((error as {code?: string}).code === '42P01') return {deleted:0};
    throw error;
  }
}

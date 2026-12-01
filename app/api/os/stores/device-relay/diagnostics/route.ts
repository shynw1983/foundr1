import {requireOsSession} from '../../../../../../lib/api-auth';
import {sql} from '../../../../../../lib/db';
import {roleHasPermission} from '../../../../../../lib/role-permissions';
import {relayError,relayResponse,relayStoreAccess} from '../../../../../../lib/store-relay';
import {scaleDiagnosticUuid,scaleDiagnosticsRange,SCALE_DIAGNOSTICS_DAYS} from '../../../../../../lib/store-relay-scale-diagnostics-policy';

export const dynamic = 'force-dynamic';
const MAX_EVENTS=200;

export async function GET(request: Request) {
  try {
    const session=await requireOsSession();
    if(!session)relayError('ログインしてください。',401);
    if(!await roleHasPermission(session.role,'pos.manageSettings'))relayError('権限がありません。',403);
    const params=new URL(request.url).searchParams;
    const storeId=params.get('storeId')||'';
    await relayStoreAccess(session,storeId);
    const stationId=scaleDiagnosticUuid(params.get('stationId'));
    const range=scaleDiagnosticsRange(params.get('from'),params.get('until'));
    if(!stationId||!range)relayError('レジと14日以内の期間を確認してください。',400);

    const [row]=await sql`select s.id,coalesce((
      select jsonb_agg(jsonb_strip_nulls(to_jsonb(recent)) order by recent."occurredAt" desc, recent.id)
      from (
        select d.id,d.source,d.code,d.occurred_at as "occurredAt",d.received_at as "receivedAt",
          d.session_id as "sessionId",d.client_version as "clientVersion",d.detail
        from store_relay_scale_diagnostics d
        where d.station_id=s.id and d.received_at >= clock_timestamp()-make_interval(days => ${SCALE_DIAGNOSTICS_DAYS})
          and d.occurred_at >= ${range.from}::timestamptz and d.occurred_at <= ${range.until}::timestamptz
        order by d.occurred_at desc,d.id limit ${MAX_EVENTS+1}
      ) recent
    ),'[]'::jsonb) as events
    from store_relay_stations s where s.id=${stationId}::uuid and s.store_id::text=${storeId}`;
    if(!row)relayError('レジが見つかりません。',404);
    const events=row.events as unknown[];
    return Response.json({events:events.slice(0,MAX_EVENTS),truncated:events.length>MAX_EVENTS},{headers:{'Cache-Control':'no-store'}});
  } catch(error) {
    return relayResponse(error);
  }
}

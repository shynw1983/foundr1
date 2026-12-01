import { randomUUID } from "node:crypto";
import { canAccessStore, requireOwnerOsSession } from "../../../../lib/api-auth";
import { lockBridgeExecutionRoute } from "../../../../lib/bridge-execution-route";
import { demaeVpsScope, demaeVpsProbeEvidenceSql, enableShimizuDemaeVps, queueShimizuDemaeProbe,
  shimizuDemaeVpsDeviceId } from "../../../../lib/demae-vps-execution";
import { sql } from "../../../../lib/db";
import { publishBridgeCommandAvailable } from "../../../../lib/local-bridge-realtime";

export const dynamic = "force-dynamic";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const platforms = ["rocket_now", "uber_eats", "demae_can"] as const;
const actions = ["probe", "enable_vps", "select_mac"] as const;

export async function GET(request: Request) {
  const session = await requireOwnerOsSession();
  if (!session) return Response.json({ error: "forbidden" }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const storeId = params.get("storeId")?.toLowerCase() ?? "";
  const platform = params.get("platform") ?? "rocket_now";
  if (!uuid.test(storeId)) return Response.json({ error: "invalid_store" }, { status: 400 });
  if (!platforms.some(value => value === platform)) return Response.json({ error: "invalid_platform" }, { status: 400 });
  if (!await canAccessStore(session, storeId)) return Response.json({ error: "forbidden" }, { status: 403 });
  if(platform==='demae_can'&&storeId!==demaeVpsScope.storeId) return Response.json({error:'invalid_platform'},{status:400});
  const [devices, routes] = await Promise.all([
    sql`select id::text, platform, device_name, last_seen_at
      from local_bridge_devices where store_id = ${storeId}::uuid
      and platform in ('desktop', 'desktop_vps') and is_enabled
      and (${platform}<>'demae_can' or (id::text=${shimizuDemaeVpsDeviceId}
        and platform='desktop_vps' and health_status->'demaeFullVersion'='1'::jsonb))`,
    sql`select route.device_id::text, device.platform as device_platform, route.execution_enabled,
        probe.id::text as probe_id, probe.status, probe.claimed_by_device_id::text as claimed_by,
        probe.completed_at,
        case when probe.status = 'succeeded' then jsonb_build_object(
          'itemCount', probe.result->'itemCount', 'optionCount', probe.result->'optionCount'
        ) end as result,
        coalesce(probe.status = 'succeeded' and probe.claimed_by_device_id = route.device_id
          and probe.completed_at >= now() - interval '30 minutes'
          and jsonb_typeof(probe.result->'itemCount') = 'number'
          and probe.result->>'itemCount' ~ '^[1-9][0-9]*$'
          and jsonb_typeof(probe.result->'optionCount') = 'number'
          and probe.result->>'optionCount' ~ '^[0-9]+$'
          and (${platform}<>'demae_can' or (${demaeVpsProbeEvidenceSql()})), false) as probe_verified
      from local_bridge_execution_routes route
      join local_bridge_devices device on device.id = route.device_id
      left join local_bridge_commands probe on probe.id = route.probe_command_id
        and probe.store_id = route.store_id and probe.platform = route.platform
        and probe.command_type = 'bridge_read_probe' and probe.payload->>'deviceId' = route.device_id::text
      where route.store_id = ${storeId}::uuid and route.platform = ${platform}`
  ]);
  return Response.json({ devices, route: routes[0] ?? null }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const session = await requireOwnerOsSession();
  if (!session) return Response.json({ error: "forbidden" }, { status: 403 });
  const body = await request.json().catch(() => null);
  const storeId = String(body?.storeId ?? "").toLowerCase();
  const deviceId = String(body?.deviceId ?? "").toLowerCase();
  const platform = body?.platform ?? "rocket_now";
  const action = body?.action ?? "probe";
  const enabling = action === "enable_vps";
  const probeId = enabling ? String(body?.probeId ?? "").toLowerCase() : randomUUID();
  if (!uuid.test(storeId) || !uuid.test(deviceId) || !uuid.test(probeId)
    || !platforms.some(value => value === platform) || !actions.some(value => value === action)
    || (enabling && body?.confirmProduction !== true)) {
    return Response.json({ error: "invalid_target" }, { status: 400 });
  }
  if (!await canAccessStore(session, storeId)) return Response.json({ error: "forbidden" }, { status: 403 });
  if(platform==='demae_can') {
    if(storeId!==demaeVpsScope.storeId||deviceId!==shimizuDemaeVpsDeviceId||action==='select_mac')
      return Response.json({error:'invalid_target'},{status:400});
    const row=enabling?await enableShimizuDemaeVps(probeId):await queueShimizuDemaeProbe();
    if(!row) return Response.json({error:'bridge_busy_or_unavailable'},{status:409});
    await publishBridgeCommandAvailable(storeId).catch(() => undefined);
    return Response.json(row);
  }
  const [, rows] = await sql.transaction([
    lockBridgeExecutionRoute(storeId),
    sql`with current_route as (
      select route.*, current_device.platform as device_platform
      from local_bridge_execution_routes route
      join local_bridge_devices current_device on current_device.id = route.device_id
      where route.store_id = ${storeId}::uuid and route.platform = ${platform}
    ), eligible as (
      select device.id from local_bridge_devices device
      where device.store_id = ${storeId}::uuid and device.id = ${deviceId}::uuid
        and device.platform in ('desktop', 'desktop_vps') and device.is_enabled
        and device.last_seen_at >= now() - interval '6 minutes'
        and (
          (${action} = 'select_mac' and device.platform = 'desktop')
          or (${action} = 'probe' and not exists (
            select 1 from current_route where execution_enabled
          ) and (
            device.platform = 'desktop' or not exists (
              select 1 from current_route where device_platform = 'desktop'
              and exists (
                select 1 from local_bridge_devices other_mac
                where other_mac.store_id = ${storeId}::uuid and other_mac.platform = 'desktop'
                  and other_mac.is_enabled and other_mac.id <> current_route.device_id
              )
            )
          ))
          or (${action} = 'enable_vps' and device.platform = 'desktop_vps' and exists (
            select 1 from current_route route
            join local_bridge_commands command on command.id = route.probe_command_id
            where route.device_id = device.id and not route.execution_enabled and command.id = ${probeId}::uuid
              and command.store_id = route.store_id and command.platform = route.platform
              and command.command_type = 'bridge_read_probe' and command.payload->>'deviceId' = device.id::text
              and command.status = 'succeeded' and command.claimed_by_device_id = device.id
              and command.completed_at >= now() - interval '30 minutes'
              and jsonb_typeof(command.result->'itemCount') = 'number'
              and command.result->>'itemCount' ~ '^[1-9][0-9]*$'
              and jsonb_typeof(command.result->'optionCount') = 'number'
              and command.result->>'optionCount' ~ '^[0-9]+$'
          ))
        )
        and not exists (
          select 1 from local_bridge_commands
          where store_id = ${storeId}::uuid and platform = ${platform}
            and (status = 'processing' or (
              status = 'pending' and (
                (command_type = 'bridge_read_probe' and created_at >= now() - interval '5 minutes')
                or (attempts > 0 and command_type in ('set_inventory_availability', 'publish_menu_changes'))
              )
            ))
        )
    ), probe as (
      insert into local_bridge_commands (id, store_id, platform, command_type, idempotency_key, payload)
      select ${probeId}::uuid, ${storeId}::uuid, ${platform}, 'bridge_read_probe',
        ${"bridge-read-probe:" + probeId}, jsonb_build_object('deviceId', id::text)
      from eligible where ${action} = 'probe' returning id
    )
    insert into local_bridge_execution_routes (store_id, platform, device_id, probe_command_id, execution_enabled)
    select ${storeId}::uuid, ${platform}, eligible.id,
      case when ${enabling} then ${probeId}::uuid else (select id from probe) end, ${enabling}
    from eligible
    on conflict (store_id, platform) do update
    set device_id = excluded.device_id, probe_command_id = excluded.probe_command_id,
        execution_enabled = excluded.execution_enabled
    returning device_id::text, probe_command_id::text, execution_enabled`
  ]);
  if (!rows[0]) return Response.json({ error: "bridge_busy_or_unavailable" }, { status: 409 });
  await publishBridgeCommandAvailable(storeId).catch(() => undefined);
  return Response.json(rows[0]);
}

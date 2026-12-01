import { sql } from "./db.ts";

export const demaeManualOnlyError = "demae_android_manual_only";
export const demaeDesktopSyncCommands = [
  "set_inventory_availability", "audit_inventory", "publish_menu_changes", "capture_menu_snapshot",
  "inspect_menu_sync", "repair_menu_sync", "reset_platform_connection"
];

export function isDemaeManualOnlyConfig(config: { demae_can?: { manualOnly?: unknown } } | null | undefined) {
  return config?.demae_can?.manualOnly === true;
}

export function demaeManualOnlySql(storeId: string) {
  return sql`exists (
    select 1 from menu_uber_sources
    where store_id::text=${storeId} and enabled
      and publish_config->'demae_can'->'manualOnly'='true'::jsonb
  )`;
}

export async function isDemaeManualOnly(storeId: string) {
  const [row] = await sql`select ${demaeManualOnlySql(storeId)} as "manualOnly"`;
  return row?.manualOnly === true;
}

// Run in the same advisory-locked transaction as new claims.
export function retirePendingDemaeCommands(storeId: string) {
  return sql`with retired as (
    update local_bridge_commands
    set status='failed',last_error=${demaeManualOnlyError},completed_at=now(),updated_at=now()
    where store_id::text=${storeId} and platform='demae_can' and status='pending'
      and command_type=any(${demaeDesktopSyncCommands}::text[]) and ${demaeManualOnlySql(storeId)}
    returning id
  ), tasks as (
    update menu_change_sync_tasks
    set status='failed',phase='failed',error_code=${demaeManualOnlyError},error_detail=${demaeManualOnlyError},
      is_retryable=false,completed_at=now(),updated_at=now()
    where command_id in (select id from retired) and status in ('queued','pending','retrying','processing')
  )
  select id::text from retired`;
}

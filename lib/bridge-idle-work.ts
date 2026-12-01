import { sql } from "./db";

// Conservative store-wide test shared by authenticated VPS check-in and claim.
// A pending/processing command also covers other workers, future-due commands,
// expiry, supersession, manual Demae retirement and an existing claim.
// Failed commands can still leave a linked task, or a batch, to reconcile.
export function vpsBridgeWorkExists(storeId: string) {
  return sql`(
    exists (
      select 1 from local_bridge_commands
      where store_id = ${storeId}::uuid and status in ('pending', 'processing')
    ) or exists (
      select 1 from menu_publish_batches
      where store_id = ${storeId}::uuid and status in ('queued', 'processing')
    ) or exists (
      select 1 from menu_change_sync_tasks tasks
      join local_bridge_commands commands on commands.id = tasks.command_id
      where commands.store_id = ${storeId}::uuid and commands.status = 'failed'
        and tasks.status in ('queued', 'pending', 'processing', 'retrying')
        and (commands.command_type in ('publish_menu_changes', 'capture_menu_snapshot')
          or commands.last_error = 'Bridge command expired before execution.')
    )
  )`;
}

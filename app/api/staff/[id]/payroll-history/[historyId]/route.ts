import { requireStaffAdminSession, canManageTargetRole } from "../../../../../../lib/staff-admin-access";
import { writeAuditLog } from "../../../../../../lib/audit-log";
import { sql } from "../../../../../../lib/db";

export async function DELETE(request: Request, context: { params: Promise<{ id: string; historyId: string }> }) {
  const access = await requireStaffAdminSession();
  if (!access) return Response.json({ error: "権限がありません。" }, { status: 403 });

  const { id, historyId } = await context.params;
  const [target] = await sql`
    select h.store_id::text as "storeId", e.role, e.updated_at::text as "employeeVersion"
    from employee_work_store_payroll_history h
    join employees e on e.id = h.employee_id
    where h.id = ${historyId} and h.employee_id = ${id}
      and (${access.allStores} or h.store_id::text = any(${access.storeIds}::text[]))
  `;
  if (!target || !canManageTargetRole(access, String(target.role ?? ""))) {
    return Response.json({ error: "給与変更履歴が見つかりません。" }, { status: 404 });
  }

  const expectedVersion = request.headers.get("x-staff-updated-at");
  if (expectedVersion && expectedVersion !== target.employeeVersion) {
    return Response.json({ error: "取消できる給与変更予定がありません。最新の履歴を確認してください。" }, { status: 409 });
  }

  const [, result] = await sql.transaction([
    sql`select id from employees where id = ${id} for update`,
    sql`
      with target as (
        select h.*,
          h.wage_valid_from > (now() at time zone 'Asia/Tokyo')::date
            and h.wage_superseded_by is null and h.id = (
              select w.id from employee_work_store_payroll_history w
              where w.employee_id = h.employee_id and w.store_id = h.store_id
                and w.wage_valid_from = h.wage_valid_from and w.wage_superseded_by is null
              order by w.updated_at desc, w.created_at desc, w.id desc limit 1
            ) as cancel_wage,
          h.commute_valid_from > (now() at time zone 'Asia/Tokyo')::date
            and h.commute_superseded_by is null and h.id = (
              select c.id from employee_work_store_payroll_history c
              where c.employee_id = h.employee_id and c.store_id = h.store_id
                and c.commute_valid_from = h.commute_valid_from and c.commute_superseded_by is null
              order by c.updated_at desc, c.created_at desc, c.id desc limit 1
            ) as cancel_commute
        from employee_work_store_payroll_history h
        join employees e on e.id = h.employee_id
        where h.id = ${historyId} and h.employee_id = ${id} and h.store_id = ${target.storeId}
          and e.updated_at = ${target.employeeVersion}::timestamptz and e.role = ${target.role}
      ), cancelled as (
        update employee_work_store_payroll_history h
        set wage_superseded_by = case
              when t.cancel_wage and h.wage_valid_from = t.wage_valid_from and h.wage_superseded_by is null
              then h.id else h.wage_superseded_by end,
            commute_superseded_by = case
              when t.cancel_commute and h.commute_valid_from = t.commute_valid_from and h.commute_superseded_by is null
              then h.id else h.commute_superseded_by end
        from target t
        where h.employee_id = t.employee_id and h.store_id = t.store_id and (
          (t.cancel_wage and h.wage_valid_from = t.wage_valid_from and h.wage_superseded_by is null)
          or (t.cancel_commute and h.commute_valid_from = t.commute_valid_from and h.commute_superseded_by is null)
        )
        returning h.id
      )
      update employees set updated_at = clock_timestamp()
      where id = ${id} and exists (select 1 from cancelled)
      returning (select wage_valid_from::text from target where cancel_wage) as "wageValidFrom",
        (select commute_valid_from::text from target where cancel_commute) as "commuteValidFrom"
    `
  ]);
  if (!result.length) {
    return Response.json({ error: "取消できる給与変更予定がありません。最新の履歴を確認してください。" }, { status: 409 });
  }

  await writeAuditLog({
    actorEmployeeId: access.session.id,
    action: "staff.payroll_history.future_change.cancelled",
    targetType: "employee",
    targetId: id,
    metadata: { historyId, storeId: target.storeId, ...result[0] },
    request
  });
  return Response.json({ ok: true });
}

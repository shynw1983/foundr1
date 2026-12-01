alter table employee_work_stores add column if not exists payroll_baseline jsonb;
alter table employee_work_store_payroll_history add column if not exists wage_superseded_by uuid;
alter table employee_work_store_payroll_history add column if not exists commute_superseded_by uuid;

create or replace function lock_employee_payroll_revision(target_employee uuid, expected_updated_at timestamptz)
returns void language plpgsql as $$
begin
  perform 1 from employees
    where id = target_employee and updated_at = expected_updated_at
    for update;
  if not found then
    raise exception 'employee payroll revision changed' using errcode = '40001';
  end if;
end;
$$;

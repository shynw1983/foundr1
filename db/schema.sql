create extension if not exists pgcrypto;
create extension if not exists pg_stat_statements;

create table if not exists stores (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  external_id text,
  company_id uuid,
  address text,
  owner_name text,
  customer_display_names jsonb not null default '{}'::jsonb,
  business_hours jsonb not null default '{}'::jsonb,
  reservation_note text not null default '',
  payroll_cycle_type text not null default 'month_end',
  payroll_closing_day integer not null default 31,
  prescribed_monthly_work_minutes integer,
  social_insurance_prefecture text not null default '福岡県',
  social_insurance_deduction_timing text not null default 'next_month',
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table stores add column if not exists external_id text;
alter table stores add column if not exists company_id uuid;
alter table stores add column if not exists customer_display_names jsonb not null default '{}'::jsonb;
alter table stores add column if not exists business_hours jsonb not null default '{}'::jsonb;
alter table stores add column if not exists reservation_note text not null default '';
alter table stores add column if not exists payroll_cycle_type text not null default 'month_end';
alter table stores add column if not exists payroll_closing_day integer not null default 31;
alter table stores add column if not exists prescribed_monthly_work_minutes integer;
alter table stores add column if not exists social_insurance_prefecture text not null default '福岡県';
alter table stores add column if not exists social_insurance_deduction_timing text not null default 'next_month';
alter table stores add column if not exists weather_location_name text;
alter table stores add column if not exists weather_latitude numeric(10, 6);
alter table stores add column if not exists weather_longitude numeric(10, 6);
alter table stores add column if not exists attendance_location_enabled boolean not null default false;
alter table stores add column if not exists attendance_latitude numeric(10, 6);
alter table stores add column if not exists attendance_longitude numeric(10, 6);
alter table stores add column if not exists attendance_radius_meters integer not null default 100;
alter table stores add column if not exists attendance_accuracy_threshold_meters integer not null default 100;
alter table stores add column if not exists shift_first_half_submission_deadline_day integer not null default 25;
alter table stores add column if not exists shift_second_half_submission_deadline_day integer not null default 10;
alter table stores add column if not exists shift_submission_deadline_time time not null default '23:59';
alter table stores add column if not exists shift_request_start_offset_minutes integer not null default 0 check (shift_request_start_offset_minutes between -720 and 720);
alter table stores add column if not exists shift_request_end_offset_minutes integer not null default 0 check (shift_request_end_offset_minutes between -720 and 720);


create table if not exists business_calendar_events (
  id uuid primary key default gen_random_uuid(),
  store_id uuid references stores(id) on delete cascade,
  source_type text not null default 'manual',
  source_key text not null,
  title text not null,
  start_date date not null,
  end_date date not null,
  start_time time,
  end_time time,
  category text not null default 'local_event',
  impact_level text not null default 'reference',
  flow_direction text not null default 'mixed',
  impact_start_time time,
  impact_end_time time,
  venue text not null default '',
  prefecture text not null default '',
  locality text not null default '',
  audience_prefecture text not null default '',
  source_url text not null default '',
  note text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  is_active boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_type, source_key)
);

alter table business_calendar_events add column if not exists flow_direction text not null default 'mixed';
alter table business_calendar_events add column if not exists impact_start_time time;
alter table business_calendar_events add column if not exists impact_end_time time;
alter table business_calendar_events add column if not exists audience_prefecture text not null default '';

create index if not exists idx_business_calendar_events_dates
  on business_calendar_events(start_date, end_date) where is_active = true;
create index if not exists idx_business_calendar_events_store_dates
  on business_calendar_events(store_id, start_date, end_date) where is_active = true;

create table if not exists companies (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  legal_name text,
  representative_name text,
  invoice_registration_number text,
  receipt_purpose_text text not null default 'テイクアウト飲食代',
  receipt_tax_rate numeric(5, 2) not null default 8,
  address text,
  phone text,
  privacy_contact_name text,
  privacy_contact_email text,
  privacy_contact_phone text,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table companies add column if not exists representative_name text;
alter table companies add column if not exists receipt_purpose_text text not null default 'テイクアウト飲食代';
alter table companies add column if not exists receipt_tax_rate numeric(5, 2) not null default 8;
alter table companies add column if not exists privacy_contact_name text;
alter table companies add column if not exists privacy_contact_email text;
alter table companies add column if not exists privacy_contact_phone text;

alter table stores drop constraint if exists stores_company_id_fkey;
alter table stores
  add constraint stores_company_id_fkey
  foreign key (company_id) references companies(id) on delete set null;

create table if not exists brands (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  brand_type text not null,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists brand_site_sections (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  page_key text not null,
  section_key text not null,
  section_type text not null default 'content',
  title text not null default '',
  subtitle text not null default '',
  body text not null default '',
  image_url text not null default '',
  image_alt text not null default '',
  action_label text not null default '',
  action_url text not null default '',
  tags jsonb not null default '[]'::jsonb,
  fields jsonb not null default '{}'::jsonb,
  title_display_names jsonb not null default '{}'::jsonb,
  subtitle_display_names jsonb not null default '{}'::jsonb,
  body_display_names jsonb not null default '{}'::jsonb,
  action_label_display_names jsonb not null default '{}'::jsonb,
  tag_display_names jsonb not null default '{}'::jsonb,
  sort_order integer not null default 100,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (brand_id, page_key, section_key)
);

alter table brand_site_sections add column if not exists image_alt text not null default '';
alter table brand_site_sections add column if not exists title_display_names jsonb not null default '{}'::jsonb;
alter table brand_site_sections add column if not exists subtitle_display_names jsonb not null default '{}'::jsonb;
alter table brand_site_sections add column if not exists body_display_names jsonb not null default '{}'::jsonb;
alter table brand_site_sections add column if not exists action_label_display_names jsonb not null default '{}'::jsonb;
alter table brand_site_sections add column if not exists tag_display_names jsonb not null default '{}'::jsonb;

create table if not exists brand_site_section_revisions (
  id uuid primary key default gen_random_uuid(),
  section_id uuid references brand_site_sections(id) on delete set null,
  brand_id uuid not null references brands(id) on delete cascade,
  page_key text not null,
  section_key text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending',
  submitted_by uuid references employees(id) on delete set null,
  reviewed_by uuid references employees(id) on delete set null,
  review_note text not null default '',
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table brand_site_section_revisions add column if not exists review_note text not null default '';

create table if not exists store_brands (
  store_id uuid not null references stores(id) on delete cascade,
  brand_id uuid not null references brands(id) on delete cascade,
  pos_pricing_mode text not null default 'fixed',
  pos_weight_unit text not null default 'g',
  pos_weight_unit_price numeric(12, 2),
  primary key (store_id, brand_id)
);

alter table store_brands add column if not exists pos_pricing_mode text not null default 'fixed';
alter table store_brands add column if not exists pos_weight_unit text not null default 'g';
alter table store_brands add column if not exists pos_weight_unit_price numeric(12, 2);

update store_brands
set
  pos_pricing_mode = 'weight',
  pos_weight_unit = 'g',
  pos_weight_unit_price = coalesce(pos_weight_unit_price, 4)
from brands
where brands.id = store_brands.brand_id
  and brands.name = 'まぁ麻'
  and store_brands.pos_pricing_mode = 'fixed';

create table if not exists store_payment_accounts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  provider text not null default 'komoju',
  account_name text not null default '',
  secret_key text not null default '',
  secret_key_env_name text not null default '',
  webhook_secret text not null default '',
  webhook_secret_env_name text not null default '',
  payment_types text[] not null default '{}',
  payment_types_env_name text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_store_payment_accounts_store_provider
  on store_payment_accounts(store_id, provider, is_active);

alter table store_payment_accounts add column if not exists payment_types_env_name text not null default '';

create table if not exists employees (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  login_id text unique,
  email text unique,
  gender text not null default 'unspecified',
  name_kana text,
  address text,
  birth_date date,
  my_number text,
  employee_number text,
  hire_date date,
  resignation_date date,
  resignation_reason text,
  business_type text,
  is_foreign_national boolean not null default false,
  employee_type text not null default 'part_time',
  lark_open_id text,
  lark_user_id text,
  password_hash text,
  password_must_change boolean not null default false,
  privacy_consent_reset_required boolean not null default false,
  password_changed_at timestamptz,
  role text not null,
  status text not null default 'active',
  session_version integer not null default 1,
  last_seen_at timestamptz,
  ui_preferences jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table employees add column if not exists last_seen_at timestamptz;
alter table employees add column if not exists ui_preferences jsonb not null default '{}'::jsonb;
alter table employees add column if not exists lark_open_id text;
alter table employees add column if not exists lark_user_id text;
alter table employees add column if not exists password_must_change boolean not null default false;
alter table employees add column if not exists privacy_consent_reset_required boolean not null default false;
alter table employees add column if not exists password_changed_at timestamptz;
update employees
set password_must_change = true
where role in ('store_manager', 'staff')
  and password_hash is not null
  and password_changed_at is null
  and password_must_change = false;
alter table employees add column if not exists session_version integer not null default 1;
alter table employees add column if not exists staff_category text not null default 'working';
alter table employees add column if not exists payroll_subject text not null default 'none';
alter table employees add column if not exists gender text not null default 'unspecified';
alter table employees add column if not exists name_kana text;
alter table employees add column if not exists address text;

alter table business_calendar_events drop constraint if exists business_calendar_events_created_by_fkey;
alter table business_calendar_events
  add constraint business_calendar_events_created_by_fkey
  foreign key (created_by) references employees(id) on delete set null;
alter table employees add column if not exists birth_date date;
alter table employees add column if not exists my_number text;
alter table employees add column if not exists employee_number text;
alter table employees add column if not exists hire_date date;
alter table employees add column if not exists resignation_date date;
alter table employees add column if not exists resignation_reason text;
alter table employees add column if not exists business_type text;
alter table employees add column if not exists is_foreign_national boolean not null default false;
alter table employees add column if not exists employee_type text not null default 'part_time';
alter table employees add column if not exists payroll_bank_code text;
alter table employees add column if not exists payroll_bank_name text;
alter table employees add column if not exists payroll_branch_code text;
alter table employees add column if not exists payroll_branch_name text;
alter table employees add column if not exists payroll_account_type text not null default 'ordinary';
alter table employees add column if not exists payroll_account_number text;
alter table employees add column if not exists payroll_account_holder_kana text;
update employees
set staff_category = 'device',
    payroll_subject = 'none'
where role = 'store_terminal'
  and staff_category <> 'device';

create table if not exists employee_sessions (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  session_version integer not null,
  surface text not null default 'os',
  user_agent text not null default '',
  ip_address text not null default '',
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '14 days'),
  revoked_at timestamptz,
  revoked_reason text
);

create index if not exists employee_sessions_employee_active_idx
  on employee_sessions(employee_id, session_version, expires_at, last_seen_at)
  where revoked_at is null;

create table if not exists store_terminal_login_requests (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  status text not null default 'pending',
  terminal_employee_id uuid references employees(id) on delete set null,
  store_id uuid references stores(id) on delete set null,
  requested_user_agent text not null default '',
  requested_ip_address text not null default '',
  approved_by uuid references employees(id) on delete set null,
  approved_at timestamptz,
  consumed_at timestamptz,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists store_terminal_login_requests_status_idx
  on store_terminal_login_requests(status, expires_at);

alter table stores add column if not exists default_procurement_staff_id uuid;
alter table stores drop constraint if exists stores_default_procurement_staff_id_fkey;
alter table stores
  add constraint stores_default_procurement_staff_id_fkey
  foreign key (default_procurement_staff_id) references employees(id) on delete set null;

create table if not exists os_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_employee_id uuid references employees(id) on delete set null,
  action text not null,
  target_type text,
  target_id text,
  metadata jsonb not null default '{}'::jsonb,
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now()
);

create index if not exists os_audit_logs_created_at_idx on os_audit_logs (created_at desc);
create index if not exists os_audit_logs_actor_idx on os_audit_logs (actor_employee_id, created_at desc);

create table if not exists role_permissions (
  role text not null,
  permission_key text not null,
  is_enabled boolean not null default true,
  updated_by uuid references employees(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (role, permission_key)
);

create index if not exists role_permissions_permission_idx on role_permissions (permission_key);

create table if not exists feedback_reports (
  id uuid primary key default gen_random_uuid(),
  source text not null default 'os',
  module text not null default '',
  category text not null default 'bug',
  severity text not null default 'normal',
  status text not null default 'open',
  title text not null default '',
  description text not null default '',
  expected_result text not null default '',
  page_url text not null default '',
  screenshot_url text not null default '',
  reported_by uuid references employees(id) on delete set null,
  store_id uuid references stores(id) on delete set null,
  brand_id uuid references brands(id) on delete set null,
  user_agent text not null default '',
  viewport_width integer,
  viewport_height integer,
  language text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  admin_note text not null default '',
  handled_by uuid references employees(id) on delete set null,
  handled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table feedback_reports add column if not exists source text not null default 'os';
alter table feedback_reports add column if not exists module text not null default '';
alter table feedback_reports add column if not exists category text not null default 'bug';
alter table feedback_reports add column if not exists severity text not null default 'normal';
alter table feedback_reports add column if not exists status text not null default 'open';
alter table feedback_reports add column if not exists title text not null default '';
alter table feedback_reports add column if not exists description text not null default '';
alter table feedback_reports add column if not exists expected_result text not null default '';
alter table feedback_reports add column if not exists page_url text not null default '';
alter table feedback_reports add column if not exists screenshot_url text not null default '';
alter table feedback_reports add column if not exists reported_by uuid references employees(id) on delete set null;
alter table feedback_reports add column if not exists store_id uuid references stores(id) on delete set null;
alter table feedback_reports add column if not exists brand_id uuid references brands(id) on delete set null;
alter table feedback_reports add column if not exists user_agent text not null default '';
alter table feedback_reports add column if not exists viewport_width integer;
alter table feedback_reports add column if not exists viewport_height integer;
alter table feedback_reports add column if not exists language text not null default '';
alter table feedback_reports add column if not exists metadata jsonb not null default '{}'::jsonb;
alter table feedback_reports add column if not exists admin_note text not null default '';
alter table feedback_reports add column if not exists handled_by uuid references employees(id) on delete set null;
alter table feedback_reports add column if not exists handled_at timestamptz;
alter table feedback_reports add column if not exists updated_at timestamptz not null default now();

create index if not exists idx_feedback_reports_source_status_created
  on feedback_reports(source, status, created_at desc);
create index if not exists idx_feedback_reports_store_status_created
  on feedback_reports(store_id, status, created_at desc);
create index if not exists idx_feedback_reports_reported_by_created
  on feedback_reports(reported_by, created_at desc);

create table if not exists module_settings (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'global',
  module_key text not null,
  settings jsonb not null default '{}'::jsonb,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (scope_key, module_key)
);

create table if not exists employee_scopes (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  scope_type text not null,
  store_id uuid references stores(id) on delete cascade,
  brand_id uuid references brands(id) on delete cascade,
  supplier_id uuid,
  created_at timestamptz not null default now()
);

create table if not exists employee_work_stores (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  employee_number text,
  hire_date date,
  resignation_date date,
  resignation_reason text,
  business_type text,
  employee_type text not null default 'part_time',
  payroll_enabled boolean not null default true,
  employment_type text not null default 'hourly',
  hourly_wage numeric,
  monthly_salary numeric,
  prescribed_monthly_work_minutes integer,
  commute_allowance_per_workday numeric not null default 0,
  commute_allowance_monthly_cap numeric,
  apply_social_insurance boolean not null default false,
  social_insurance_standard_monthly_amount numeric(12, 2),
  social_insurance_deduction_from date,
  apply_employment_insurance boolean not null default false,
  employment_insurance_deduction_from date,
  apply_labor_insurance boolean not null default false,
  apply_income_tax boolean not null default false,
  apply_resident_tax boolean not null default false,
  resident_tax_year integer,
  resident_tax_june_amount numeric(12, 2),
  resident_tax_monthly_amount numeric(12, 2),
  created_at timestamptz not null default now(),
  unique (employee_id, store_id)
);

alter table employee_work_stores add column if not exists payroll_enabled boolean not null default true;
alter table employee_work_stores add column if not exists employee_number text;
alter table employee_work_stores add column if not exists hire_date date;
alter table employee_work_stores add column if not exists resignation_date date;
alter table employee_work_stores add column if not exists resignation_reason text;
alter table employee_work_stores add column if not exists business_type text;
alter table employee_work_stores add column if not exists employee_type text not null default 'part_time';
alter table employee_work_stores add column if not exists employment_type text not null default 'hourly';
alter table employee_work_stores add column if not exists hourly_wage numeric;
alter table employee_work_stores add column if not exists monthly_salary numeric;
alter table employee_work_stores add column if not exists prescribed_monthly_work_minutes integer;
alter table employee_work_stores add column if not exists commute_allowance_per_workday numeric not null default 0;
alter table employee_work_stores add column if not exists commute_allowance_monthly_cap numeric;
alter table employee_work_stores add column if not exists apply_social_insurance boolean not null default false;
alter table employee_work_stores add column if not exists social_insurance_standard_monthly_amount numeric(12, 2);
alter table employee_work_stores add column if not exists social_insurance_deduction_from date;
alter table employee_work_stores add column if not exists apply_employment_insurance boolean not null default false;
alter table employee_work_stores add column if not exists employment_insurance_deduction_from date;
alter table employee_work_stores add column if not exists apply_labor_insurance boolean not null default false;
alter table employee_work_stores add column if not exists apply_income_tax boolean not null default false;
alter table employee_work_stores add column if not exists income_tax_category text not null default 'none';
alter table employee_work_stores add column if not exists dependent_count integer not null default 0;
alter table employee_work_stores add column if not exists apply_resident_tax boolean not null default false;
alter table employee_work_stores add column if not exists resident_tax_year integer;
alter table employee_work_stores add column if not exists resident_tax_june_amount numeric(12, 2);
alter table employee_work_stores add column if not exists resident_tax_monthly_amount numeric(12, 2);

create table if not exists payroll_statutory_alert_dismissals (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  alert_key text not null,
  target_year integer not null,
  dismissed_by uuid references employees(id) on delete set null,
  dismissed_at timestamptz not null default now(),
  unique (store_id, alert_key, target_year)
);

create index if not exists payroll_statutory_alert_dismissals_lookup_idx
  on payroll_statutory_alert_dismissals(alert_key, target_year, store_id);

create table if not exists privacy_documents (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  version text not null,
  title text not null default '個人情報および個人番号の取扱いに関する通知書・同意書',
  body text not null default '',
  effective_date date not null default current_date,
  is_active boolean not null default true,
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, version)
);

create unique index if not exists privacy_documents_one_active_per_company_idx
  on privacy_documents(company_id)
  where is_active;

create table if not exists privacy_consents (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  company_id uuid not null references companies(id) on delete cascade,
  document_id uuid not null references privacy_documents(id) on delete restrict,
  document_version text not null,
  document_title text not null default '',
  document_body text not null default '',
  company_legal_name_snapshot text not null default '',
  employee_name_snapshot text not null default '',
  agreed_at timestamptz not null default now(),
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now(),
  unique (employee_id, company_id, document_id)
);

create index if not exists privacy_consents_employee_company_idx
  on privacy_consents(employee_id, company_id, agreed_at desc);

alter table privacy_consents add column if not exists document_title text not null default '';
alter table privacy_consents add column if not exists document_body text not null default '';
alter table privacy_consents add column if not exists company_legal_name_snapshot text not null default '';

insert into privacy_documents (company_id, version, body)
select companies.id, 'v1.0', ''
from companies
where companies.status = 'active'
on conflict do nothing;

insert into employee_work_stores (employee_id, store_id)
select distinct employee_id, store_id
from employee_scopes
where scope_type = 'store'
  and store_id is not null
on conflict do nothing;

update employee_work_stores
set
  employee_number = coalesce(employee_work_stores.employee_number, employees.employee_number),
  hire_date = coalesce(employee_work_stores.hire_date, employees.hire_date),
  resignation_date = coalesce(employee_work_stores.resignation_date, employees.resignation_date),
  resignation_reason = coalesce(employee_work_stores.resignation_reason, employees.resignation_reason),
  business_type = coalesce(employee_work_stores.business_type, employees.business_type)
from employees
where employees.id = employee_work_stores.employee_id;

create table if not exists timecard_store_settings (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  workday_change_time time not null default '05:00',
  rounding_minutes integer not null default 15,
  clock_in_rounding text not null default 'ceil',
  clock_out_rounding text not null default 'floor',
  break_start_rounding text not null default 'floor',
  break_end_rounding text not null default 'ceil',
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id)
);

create table if not exists timecard_employee_settings (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  employment_type text not null default 'hourly',
  hourly_wage numeric(12, 2),
  monthly_salary numeric(12, 2),
  prescribed_monthly_work_minutes integer,
  commute_allowance_per_workday numeric(12, 2) not null default 0,
  commute_allowance_monthly_cap numeric(12, 2),
  apply_social_insurance boolean not null default false,
  apply_employment_insurance boolean not null default false,
  apply_labor_insurance boolean not null default false,
  apply_income_tax boolean not null default false,
  apply_resident_tax boolean not null default false,
  payroll_enabled boolean not null default true,
  valid_from date not null default '1970-01-01',
  valid_to date,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table timecard_employee_settings add column if not exists commute_allowance_monthly_cap numeric(12, 2);
alter table timecard_employee_settings add column if not exists prescribed_monthly_work_minutes integer;
alter table timecard_employee_settings add column if not exists apply_social_insurance boolean not null default false;
alter table timecard_employee_settings add column if not exists social_insurance_standard_monthly_amount numeric(12, 2);
alter table timecard_employee_settings add column if not exists social_insurance_deduction_from date;
alter table timecard_employee_settings add column if not exists apply_employment_insurance boolean not null default false;
alter table timecard_employee_settings add column if not exists employment_insurance_deduction_from date;
alter table timecard_employee_settings add column if not exists apply_labor_insurance boolean not null default false;
alter table timecard_employee_settings add column if not exists apply_income_tax boolean not null default false;
alter table timecard_employee_settings add column if not exists income_tax_category text not null default 'none';
alter table timecard_employee_settings add column if not exists dependent_count integer not null default 0;
alter table timecard_employee_settings add column if not exists apply_resident_tax boolean not null default false;

create table if not exists employee_work_store_payroll_history (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  payroll_enabled boolean not null default true,
  employment_type text not null default 'hourly',
  hourly_wage numeric(12, 2),
  monthly_salary numeric(12, 2),
  prescribed_monthly_work_minutes integer,
  commute_allowance_per_workday numeric(12, 2) not null default 0,
  commute_allowance_monthly_cap numeric(12, 2),
  apply_social_insurance boolean not null default false,
  social_insurance_standard_monthly_amount numeric(12, 2),
  social_insurance_deduction_from date,
  apply_employment_insurance boolean not null default false,
  employment_insurance_deduction_from date,
  apply_labor_insurance boolean not null default false,
  apply_income_tax boolean not null default false,
  apply_resident_tax boolean not null default false,
  resident_tax_year integer,
  resident_tax_june_amount numeric(12, 2),
  resident_tax_monthly_amount numeric(12, 2),
  wage_valid_from date not null default '1970-01-01',
  commute_valid_from date not null default '1970-01-01',
  valid_from date not null default current_date,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table employee_work_store_payroll_history add column if not exists commute_allowance_monthly_cap numeric(12, 2);
alter table employee_work_store_payroll_history add column if not exists prescribed_monthly_work_minutes integer;
alter table employee_work_store_payroll_history add column if not exists apply_social_insurance boolean not null default false;
alter table employee_work_store_payroll_history add column if not exists social_insurance_standard_monthly_amount numeric(12, 2);
alter table employee_work_store_payroll_history add column if not exists social_insurance_deduction_from date;
alter table employee_work_store_payroll_history add column if not exists apply_employment_insurance boolean not null default false;
alter table employee_work_store_payroll_history add column if not exists employment_insurance_deduction_from date;
alter table employee_work_store_payroll_history add column if not exists apply_labor_insurance boolean not null default false;
alter table employee_work_store_payroll_history add column if not exists apply_income_tax boolean not null default false;
alter table employee_work_store_payroll_history add column if not exists income_tax_category text not null default 'none';
alter table employee_work_store_payroll_history add column if not exists dependent_count integer not null default 0;
alter table employee_work_store_payroll_history add column if not exists apply_resident_tax boolean not null default false;
alter table employee_work_store_payroll_history add column if not exists resident_tax_year integer;
alter table employee_work_store_payroll_history add column if not exists resident_tax_june_amount numeric(12, 2);
alter table employee_work_store_payroll_history add column if not exists resident_tax_monthly_amount numeric(12, 2);
alter table employee_work_store_payroll_history add column if not exists wage_valid_from date not null default '1970-01-01';
alter table employee_work_store_payroll_history add column if not exists commute_valid_from date not null default '1970-01-01';
update employee_work_store_payroll_history
set
  wage_valid_from = valid_from,
  commute_valid_from = valid_from
where wage_valid_from = '1970-01-01'
  and commute_valid_from = '1970-01-01'
  and valid_from <> '1970-01-01';
create index if not exists idx_employee_work_store_payroll_history_lookup
  on employee_work_store_payroll_history(employee_id, store_id, valid_from desc);
create index if not exists idx_employee_work_store_payroll_history_wage_lookup
  on employee_work_store_payroll_history(employee_id, store_id, wage_valid_from desc);
create index if not exists idx_employee_work_store_payroll_history_commute_lookup
  on employee_work_store_payroll_history(employee_id, store_id, commute_valid_from desc);
alter table employee_work_store_payroll_history
  drop constraint if exists employee_work_store_payroll_history_employee_id_store_id_valid_from_key;
alter table employee_work_store_payroll_history
  drop constraint if exists employee_work_store_payroll_h_employee_id_store_id_valid_fr_key;
drop index if exists employee_work_store_payroll_history_effective_idx;
create index if not exists employee_work_store_payroll_history_effective_revision_idx
  on employee_work_store_payroll_history(employee_id, store_id, wage_valid_from, commute_valid_from, updated_at desc);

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

create table if not exists employee_lifecycle_cases (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  case_type text not null,
  title text not null,
  status text not null default 'open',
  store_id uuid references stores(id) on delete set null,
  started_at date,
  completed_at timestamptz,
  created_by uuid references employees(id) on delete set null,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table employee_lifecycle_cases add column if not exists case_type text not null default 'onboarding';
alter table employee_lifecycle_cases add column if not exists title text not null default '';
alter table employee_lifecycle_cases add column if not exists status text not null default 'open';
alter table employee_lifecycle_cases add column if not exists store_id uuid references stores(id) on delete set null;
alter table employee_lifecycle_cases add column if not exists started_at date;
alter table employee_lifecycle_cases add column if not exists completed_at timestamptz;
alter table employee_lifecycle_cases add column if not exists created_by uuid references employees(id) on delete set null;
alter table employee_lifecycle_cases add column if not exists updated_by uuid references employees(id) on delete set null;

drop index if exists employee_lifecycle_cases_open_type_idx;
create unique index if not exists employee_lifecycle_cases_open_type_store_idx
  on employee_lifecycle_cases(employee_id, case_type, store_id)
  where status <> 'archived' and store_id is not null;
create unique index if not exists employee_lifecycle_cases_open_type_no_store_idx
  on employee_lifecycle_cases(employee_id, case_type)
  where status <> 'archived' and store_id is null;

create table if not exists employee_lifecycle_tasks (
  id uuid primary key default gen_random_uuid(),
  lifecycle_case_id uuid not null references employee_lifecycle_cases(id) on delete cascade,
  task_key text not null,
  title text not null,
  description text not null default '',
  status text not null default 'todo',
  assignee_employee_id uuid references employees(id) on delete set null,
  due_date date,
  completed_at timestamptz,
  completed_by uuid references employees(id) on delete set null,
  note text not null default '',
  required_document_types jsonb not null default '[]'::jsonb,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(lifecycle_case_id, task_key)
);

alter table employee_lifecycle_tasks add column if not exists task_key text not null default '';
alter table employee_lifecycle_tasks add column if not exists description text not null default '';
alter table employee_lifecycle_tasks add column if not exists status text not null default 'todo';
alter table employee_lifecycle_tasks add column if not exists assignee_employee_id uuid references employees(id) on delete set null;
alter table employee_lifecycle_tasks add column if not exists due_date date;
alter table employee_lifecycle_tasks add column if not exists completed_at timestamptz;
alter table employee_lifecycle_tasks add column if not exists completed_by uuid references employees(id) on delete set null;
alter table employee_lifecycle_tasks add column if not exists note text not null default '';
alter table employee_lifecycle_tasks add column if not exists required_document_types jsonb not null default '[]'::jsonb;
alter table employee_lifecycle_tasks add column if not exists sort_order integer not null default 0;

create index if not exists employee_lifecycle_tasks_case_order_idx
  on employee_lifecycle_tasks(lifecycle_case_id, sort_order);

create table if not exists employee_lifecycle_documents (
  id uuid primary key default gen_random_uuid(),
  lifecycle_case_id uuid not null references employee_lifecycle_cases(id) on delete cascade,
  lifecycle_task_id uuid references employee_lifecycle_tasks(id) on delete set null,
  document_type text not null default 'other',
  file_name text not null default '',
  file_url text not null,
  file_size_bytes integer,
  content_type text,
  uploaded_by uuid references employees(id) on delete set null,
  uploaded_at timestamptz not null default now(),
  note text not null default ''
);

alter table employee_lifecycle_documents add column if not exists lifecycle_task_id uuid references employee_lifecycle_tasks(id) on delete set null;
alter table employee_lifecycle_documents add column if not exists document_type text not null default 'other';
alter table employee_lifecycle_documents add column if not exists file_name text not null default '';
alter table employee_lifecycle_documents add column if not exists file_size_bytes integer;
alter table employee_lifecycle_documents add column if not exists content_type text;
alter table employee_lifecycle_documents add column if not exists uploaded_by uuid references employees(id) on delete set null;
alter table employee_lifecycle_documents add column if not exists note text not null default '';

create index if not exists employee_lifecycle_documents_case_idx
  on employee_lifecycle_documents(lifecycle_case_id, uploaded_at desc);

update employee_work_stores
set
  payroll_enabled = coalesce(latest_settings.payroll_enabled, employee_work_stores.payroll_enabled),
  employment_type = coalesce(latest_settings.employment_type, employee_work_stores.employment_type),
  hourly_wage = coalesce(employee_work_stores.hourly_wage, latest_settings.hourly_wage),
  monthly_salary = coalesce(employee_work_stores.monthly_salary, latest_settings.monthly_salary),
  prescribed_monthly_work_minutes = coalesce(employee_work_stores.prescribed_monthly_work_minutes, latest_settings.prescribed_monthly_work_minutes),
  commute_allowance_per_workday = coalesce(nullif(employee_work_stores.commute_allowance_per_workday, 0), latest_settings.commute_allowance_per_workday, 0),
  commute_allowance_monthly_cap = coalesce(employee_work_stores.commute_allowance_monthly_cap, latest_settings.commute_allowance_monthly_cap),
  apply_social_insurance = coalesce(latest_settings.apply_social_insurance, employee_work_stores.apply_social_insurance),
  social_insurance_standard_monthly_amount = coalesce(latest_settings.social_insurance_standard_monthly_amount, employee_work_stores.social_insurance_standard_monthly_amount),
  social_insurance_deduction_from = coalesce(latest_settings.social_insurance_deduction_from, employee_work_stores.social_insurance_deduction_from),
  apply_employment_insurance = coalesce(latest_settings.apply_employment_insurance, employee_work_stores.apply_employment_insurance),
  employment_insurance_deduction_from = coalesce(latest_settings.employment_insurance_deduction_from, employee_work_stores.employment_insurance_deduction_from),
  apply_labor_insurance = coalesce(latest_settings.apply_labor_insurance, employee_work_stores.apply_labor_insurance),
  apply_income_tax = coalesce(latest_settings.apply_income_tax, employee_work_stores.apply_income_tax),
  income_tax_category = coalesce(latest_settings.income_tax_category, employee_work_stores.income_tax_category),
  dependent_count = coalesce(latest_settings.dependent_count, employee_work_stores.dependent_count),
  apply_resident_tax = coalesce(latest_settings.apply_resident_tax, employee_work_stores.apply_resident_tax)
from (
  select distinct on (employee_id)
    employee_id,
    employment_type,
    hourly_wage,
    monthly_salary,
    prescribed_monthly_work_minutes,
    commute_allowance_per_workday,
    commute_allowance_monthly_cap,
    apply_social_insurance,
    social_insurance_standard_monthly_amount,
    social_insurance_deduction_from,
    apply_employment_insurance,
    employment_insurance_deduction_from,
    apply_labor_insurance,
    apply_income_tax,
    income_tax_category,
    dependent_count,
    apply_resident_tax,
    payroll_enabled
  from timecard_employee_settings
  order by employee_id, valid_from desc, created_at desc
) latest_settings
where latest_settings.employee_id = employee_work_stores.employee_id;

create table if not exists withholding_tax_tables (
  id uuid primary key default gen_random_uuid(),
  tax_year integer not null,
  table_type text not null default 'monthly',
  title text not null,
  source_file_name text,
  effective_from date not null,
  is_active boolean not null default true,
  uploaded_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (tax_year, table_type)
);

create table if not exists withholding_tax_table_rows (
  id uuid primary key default gen_random_uuid(),
  table_id uuid not null references withholding_tax_tables(id) on delete cascade,
  salary_min integer not null,
  salary_max integer,
  kou_tax_0 integer,
  kou_tax_1 integer,
  kou_tax_2 integer,
  kou_tax_3 integer,
  kou_tax_4 integer,
  kou_tax_5 integer,
  kou_tax_6 integer,
  kou_tax_7 integer,
  otsu_tax integer,
  otsu_rate numeric(8, 5),
  formula_note text,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists withholding_tax_table_rows_lookup_idx
  on withholding_tax_table_rows(table_id, salary_min, salary_max);

create table if not exists social_insurance_tables (
  id uuid primary key default gen_random_uuid(),
  fiscal_year integer not null,
  title text not null,
  source_file_name text,
  effective_from date not null,
  child_support_effective_from date,
  is_active boolean not null default true,
  uploaded_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table employment_insurance_rate_tables drop constraint if exists employment_insurance_rate_tables_fiscal_year_key;
create index if not exists employment_insurance_rate_tables_year_idx
  on employment_insurance_rate_tables(fiscal_year, created_at desc);

create table if not exists social_insurance_table_rows (
  id uuid primary key default gen_random_uuid(),
  table_id uuid not null references social_insurance_tables(id) on delete cascade,
  prefecture text not null,
  grade text not null,
  standard_monthly_amount integer not null,
  reward_min integer,
  reward_max integer,
  health_rate_without_care numeric(8, 5),
  health_rate_with_care numeric(8, 5),
  child_support_rate numeric(8, 5),
  pension_rate numeric(8, 5),
  health_half_without_care numeric(12, 2),
  health_half_with_care numeric(12, 2),
  child_support_half numeric(12, 2),
  pension_half numeric(12, 2),
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists social_insurance_rows_lookup_idx
  on social_insurance_table_rows(table_id, prefecture, standard_monthly_amount);

create table if not exists employment_insurance_rate_tables (
  id uuid primary key default gen_random_uuid(),
  fiscal_year integer not null,
  title text not null,
  source_file_name text,
  effective_from date not null,
  effective_to date not null,
  is_active boolean not null default true,
  uploaded_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (fiscal_year)
);

create table if not exists employment_insurance_rate_rows (
  id uuid primary key default gen_random_uuid(),
  table_id uuid not null references employment_insurance_rate_tables(id) on delete cascade,
  business_type text not null,
  employee_rate numeric(8, 5) not null,
  employer_rate numeric(8, 5),
  benefit_rate numeric(8, 5),
  two_projects_rate numeric(8, 5),
  total_rate numeric(8, 5),
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists employment_insurance_rate_rows_lookup_idx
  on employment_insurance_rate_rows(table_id, business_type);

create table if not exists timecard_punches (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  punch_type text not null,
  punched_at timestamptz not null default now(),
  source text not null default 'store',
  note text,
  mobile_latitude numeric(10, 6),
  mobile_longitude numeric(10, 6),
  mobile_accuracy_meters numeric(10, 2),
  store_latitude numeric(10, 6),
  store_longitude numeric(10, 6),
  distance_from_store_meters numeric(10, 2),
  location_verdict text,
  user_agent text,
  ip_address text,
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table timecard_punches add column if not exists mobile_latitude numeric(10, 6);
alter table timecard_punches add column if not exists mobile_longitude numeric(10, 6);
alter table timecard_punches add column if not exists mobile_accuracy_meters numeric(10, 2);
alter table timecard_punches add column if not exists store_latitude numeric(10, 6);
alter table timecard_punches add column if not exists store_longitude numeric(10, 6);
alter table timecard_punches add column if not exists distance_from_store_meters numeric(10, 2);
alter table timecard_punches add column if not exists location_verdict text;
alter table timecard_punches add column if not exists user_agent text;
alter table timecard_punches add column if not exists ip_address text;

create table if not exists timecard_shifts (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  work_date date not null,
  scheduled_start time,
  scheduled_end time,
  break_minutes integer not null default 0,
  note text,
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists timecard_shift_requests (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  employee_id uuid not null references employees(id) on delete cascade,
  request_type text not null,
  status text not null default 'open',
  target_shift_id uuid references timecard_shifts(id) on delete set null,
  work_date date,
  title text not null default '',
  note text,
  reviewed_by uuid references employees(id) on delete set null,
  reviewed_at timestamptz,
  review_note text,
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table timecard_shift_requests add column if not exists target_shift_id uuid references timecard_shifts(id) on delete set null;
alter table timecard_shift_requests add column if not exists review_note text;

create table if not exists timecard_shift_request_windows (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references timecard_shift_requests(id) on delete cascade,
  work_date date not null,
  available_start time,
  available_end time,
  preference text not null default 'available',
  note text,
  created_at timestamptz not null default now()
);

create table if not exists timecard_shift_request_candidates (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references timecard_shift_requests(id) on delete cascade,
  employee_id uuid not null references employees(id) on delete cascade,
  status text not null default 'applied',
  note text,
  approved_by uuid references employees(id) on delete set null,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (request_id, employee_id)
);

create table if not exists timecard_shift_request_messages (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references timecard_shift_requests(id) on delete cascade,
  employee_id uuid references employees(id) on delete set null,
  message text not null,
  created_at timestamptz not null default now()
);

create table if not exists timecard_shift_publications (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  schedule_month text not null,
  note text,
  published_by uuid references employees(id) on delete set null,
  published_at timestamptz not null default now()
);

create table if not exists timecard_payroll_confirmations (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  payroll_month text not null,
  period_start date not null,
  period_end date not null,
  payroll_rows jsonb not null default '[]'::jsonb,
  payroll_totals jsonb not null default '{}'::jsonb,
  confirmed_by uuid references employees(id) on delete set null,
  confirmed_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, payroll_month)
);

create index if not exists idx_timecard_payroll_confirmations_store_month
  on timecard_payroll_confirmations(store_id, payroll_month);

create table if not exists payroll_payment_batches (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  payroll_confirmation_id uuid references timecard_payroll_confirmations(id) on delete set null,
  payroll_month text not null,
  payment_date date not null,
  bank_provider text not null default 'zengin',
  transfer_type text not null default 'salary',
  company_name text not null default '',
  debit_bank_code text not null default '',
  debit_bank_name text not null default '',
  debit_branch_code text not null default '',
  debit_branch_name text not null default '',
  debit_account_type text not null default 'ordinary',
  debit_account_number text not null default '',
  debit_account_holder_kana text not null default '',
  total_amount numeric(12, 0) not null default 0,
  transfer_count integer not null default 0,
  file_format text not null default 'zengin',
  file_name text not null default '',
  file_sha256 text not null default '',
  status text not null default 'exported',
  bank_receipt_number text,
  bank_result_note text not null default '',
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table payroll_payment_batches add column if not exists payroll_confirmation_id uuid references timecard_payroll_confirmations(id) on delete set null;
alter table payroll_payment_batches add column if not exists transfer_type text not null default 'salary';
alter table payroll_payment_batches add column if not exists debit_bank_code text not null default '';
alter table payroll_payment_batches add column if not exists debit_bank_name text not null default '';
alter table payroll_payment_batches add column if not exists debit_branch_code text not null default '';
alter table payroll_payment_batches add column if not exists debit_branch_name text not null default '';
alter table payroll_payment_batches add column if not exists debit_account_type text not null default 'ordinary';
alter table payroll_payment_batches add column if not exists debit_account_number text not null default '';
alter table payroll_payment_batches add column if not exists debit_account_holder_kana text not null default '';
alter table payroll_payment_batches add column if not exists file_sha256 text not null default '';
alter table payroll_payment_batches add column if not exists bank_receipt_number text;
alter table payroll_payment_batches add column if not exists bank_result_note text not null default '';

create index if not exists payroll_payment_batches_store_month_idx
  on payroll_payment_batches(store_id, payroll_month, created_at desc);

create table if not exists payroll_payment_batch_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references payroll_payment_batches(id) on delete cascade,
  employee_id uuid references employees(id) on delete set null,
  employee_name text not null default '',
  employee_name_kana text,
  bank_code text not null default '',
  bank_name text not null default '',
  branch_code text not null default '',
  branch_name text not null default '',
  account_type text not null default 'ordinary',
  account_number text not null default '',
  account_holder_kana text not null default '',
  transfer_amount numeric(12, 0) not null default 0,
  row_alerts jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

alter table payroll_payment_batch_items add column if not exists employee_name_kana text;
alter table payroll_payment_batch_items add column if not exists bank_name text not null default '';
alter table payroll_payment_batch_items add column if not exists branch_name text not null default '';
alter table payroll_payment_batch_items add column if not exists row_alerts jsonb not null default '[]'::jsonb;

create index if not exists payroll_payment_batch_items_batch_idx
  on payroll_payment_batch_items(batch_id);

create table if not exists payroll_allowance_rules (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  rule_type text not null check (rule_type in ('fixed_monthly', 'one_person_busy_hourly', 'time_performance_multiplier', 'performance_tier_per_shift')),
  store_id uuid references stores(id) on delete cascade,
  employee_id uuid references employees(id) on delete cascade,
  amount numeric(12, 2) not null default 0,
  base_multiplier numeric(6, 3),
  trigger_multiplier numeric(6, 3),
  sales_threshold integer,
  order_threshold integer,
  source_platform text not null default 'uber_eats',
  tier_config jsonb not null default '[]'::jsonb,
  include_in_premium_base boolean not null default true,
  valid_from date not null default '1970-01-01',
  valid_to date,
  is_enabled boolean not null default true,
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table payroll_allowance_rules add column if not exists include_in_premium_base boolean not null default true;
alter table payroll_allowance_rules add column if not exists valid_to date;
alter table payroll_allowance_rules add column if not exists is_enabled boolean not null default true;
alter table payroll_allowance_rules add column if not exists base_multiplier numeric(6, 3);
alter table payroll_allowance_rules add column if not exists trigger_multiplier numeric(6, 3);
alter table payroll_allowance_rules add column if not exists sales_threshold integer;
alter table payroll_allowance_rules add column if not exists order_threshold integer;
alter table payroll_allowance_rules add column if not exists source_platform text not null default 'uber_eats';
alter table payroll_allowance_rules add column if not exists tier_config jsonb not null default '[]'::jsonb;
alter table payroll_allowance_rules drop constraint if exists payroll_allowance_rules_rule_type_check;
alter table payroll_allowance_rules
  add constraint payroll_allowance_rules_rule_type_check
  check (rule_type in ('fixed_monthly', 'one_person_busy_hourly', 'time_performance_multiplier', 'performance_tier_per_shift'));

create table if not exists payroll_allowance_rule_windows (
  id uuid primary key default gen_random_uuid(),
  rule_id uuid not null references payroll_allowance_rules(id) on delete cascade,
  weekday integer not null check (weekday between 0 and 6),
  start_time time not null,
  end_time time not null,
  created_at timestamptz not null default now()
);

create index if not exists payroll_allowance_rules_lookup_idx
  on payroll_allowance_rules(store_id, employee_id, rule_type, valid_from, valid_to, is_enabled);

create index if not exists payroll_allowance_rule_windows_rule_idx
  on payroll_allowance_rule_windows(rule_id, weekday);

create table if not exists timecard_workload_settings (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  include_management boolean not null default true,
  min_order_load_score numeric(8, 2) not null default 1,
  amount_score_multiplier numeric(8, 2) not null default 1,
  high_load_order_threshold integer not null default 8,
  high_load_score_threshold numeric(8, 2) not null default 8,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id)
);

alter table timecard_workload_settings add column if not exists min_order_load_score numeric(8, 2) not null default 1;
alter table timecard_workload_settings add column if not exists amount_score_multiplier numeric(8, 2) not null default 1;
alter table timecard_workload_settings add column if not exists high_load_order_threshold integer not null default 8;
alter table timecard_workload_settings add column if not exists high_load_score_threshold numeric(8, 2) not null default 8;
alter table timecard_workload_settings add column if not exists order_very_idle_max integer not null default 4;
alter table timecard_workload_settings add column if not exists order_normal_max integer not null default 8;
alter table timecard_workload_settings add column if not exists order_busy_max integer not null default 12;
alter table timecard_workload_settings add column if not exists order_high_max integer not null default 15;
alter table timecard_workload_settings add column if not exists sales_very_idle_max integer not null default 4999;
alter table timecard_workload_settings add column if not exists sales_normal_max integer not null default 9999;
alter table timecard_workload_settings add column if not exists sales_busy_max integer not null default 14999;
alter table timecard_workload_settings add column if not exists sales_high_max integer not null default 19999;
alter table timecard_workload_settings add column if not exists score_very_idle numeric(8, 2) not null default 20;
alter table timecard_workload_settings add column if not exists score_normal numeric(8, 2) not null default 60;
alter table timecard_workload_settings add column if not exists score_busy numeric(8, 2) not null default 90;
alter table timecard_workload_settings add column if not exists score_high numeric(8, 2) not null default 120;
alter table timecard_workload_settings add column if not exists score_extreme numeric(8, 2) not null default 150;
alter table timecard_workload_settings add column if not exists peak_weight numeric(8, 2) not null default 60;
alter table timecard_workload_settings add column if not exists average_weight numeric(8, 2) not null default 30;
alter table timecard_workload_settings add column if not exists one_person_weight numeric(8, 2) not null default 10;
alter table timecard_workload_settings add column if not exists one_person_rate_score_cap numeric(8, 2) not null default 30;

create table if not exists sales_analysis_settings (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  very_idle_rate_max numeric(8, 2) not null default 0.6,
  normal_rate_max numeric(8, 2) not null default 1.1,
  busy_rate_max numeric(8, 2) not null default 1.5,
  high_rate_max numeric(8, 2) not null default 2,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id)
);

alter table sales_analysis_settings add column if not exists very_idle_rate_max numeric(8, 2) not null default 0.6;
alter table sales_analysis_settings add column if not exists normal_rate_max numeric(8, 2) not null default 1.1;
alter table sales_analysis_settings add column if not exists busy_rate_max numeric(8, 2) not null default 1.5;
alter table sales_analysis_settings add column if not exists high_rate_max numeric(8, 2) not null default 2;

create table if not exists analytics_expenses (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  category text not null default 'misc',
  account_title text not null default '',
  sub_account_title text not null default '',
  name text not null default '',
  amount numeric(12, 2) not null default 0,
  tax_rate text not null default '',
  tax_mode text not null default '',
  tax_amount numeric(12, 2) not null default 0,
  vendor_name text not null default '',
  transaction_date date,
  transaction_time time,
  expense_receipt_id uuid,
  start_month text not null default '2026-01',
  end_month text,
  note text not null default '',
  created_by uuid references employees(id) on delete set null,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table analytics_expenses add column if not exists category text not null default 'misc';
alter table analytics_expenses add column if not exists account_title text not null default '';
alter table analytics_expenses add column if not exists sub_account_title text not null default '';
alter table analytics_expenses add column if not exists name text not null default '';
alter table analytics_expenses add column if not exists amount numeric(12, 2) not null default 0;
alter table analytics_expenses add column if not exists tax_rate text not null default '';
alter table analytics_expenses add column if not exists tax_mode text not null default '';
alter table analytics_expenses add column if not exists tax_amount numeric(12, 2) not null default 0;
alter table analytics_expenses add column if not exists vendor_name text not null default '';
alter table analytics_expenses add column if not exists transaction_date date;
alter table analytics_expenses add column if not exists transaction_time time;
alter table analytics_expenses add column if not exists expense_receipt_id uuid;
alter table analytics_expenses add column if not exists start_month text not null default '2026-01';
alter table analytics_expenses add column if not exists end_month text;
alter table analytics_expenses add column if not exists note text not null default '';
alter table analytics_expenses add column if not exists created_by uuid references employees(id) on delete set null;
alter table analytics_expenses add column if not exists updated_by uuid references employees(id) on delete set null;
create index if not exists analytics_expenses_store_month_idx on analytics_expenses (store_id, start_month, end_month);

create table if not exists expense_receipts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  receipt_photo_url text not null default '',
  receipt_ocr_result_id uuid,
  vendor_name text not null default '',
  company_name text not null default '',
  brand_name text not null default '',
  location_name text not null default '',
  purchase_date date,
  purchase_time time,
  category text not null default 'misc',
  account_title text not null default '',
  subtotal numeric(12, 2),
  tax numeric(12, 2),
  total numeric(12, 2) not null default 0,
  note text not null default '',
  status text not null default 'draft',
  confirmed_at timestamptz,
  confirmed_by uuid references employees(id) on delete set null,
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table expense_receipts add column if not exists receipt_photo_url text not null default '';
alter table expense_receipts add column if not exists receipt_ocr_result_id uuid;
alter table expense_receipts add column if not exists vendor_name text not null default '';
alter table expense_receipts add column if not exists company_name text not null default '';
alter table expense_receipts add column if not exists brand_name text not null default '';
alter table expense_receipts add column if not exists location_name text not null default '';
alter table expense_receipts add column if not exists purchase_date date;
alter table expense_receipts add column if not exists purchase_time time;
alter table expense_receipts add column if not exists category text not null default 'misc';
alter table expense_receipts add column if not exists account_title text not null default '';
alter table expense_receipts add column if not exists subtotal numeric(12, 2);
alter table expense_receipts add column if not exists tax numeric(12, 2);
alter table expense_receipts add column if not exists total numeric(12, 2) not null default 0;
alter table expense_receipts add column if not exists note text not null default '';
alter table expense_receipts add column if not exists status text not null default 'draft';
alter table expense_receipts add column if not exists confirmed_at timestamptz;
alter table expense_receipts add column if not exists confirmed_by uuid references employees(id) on delete set null;
alter table expense_receipts add column if not exists created_by uuid references employees(id) on delete set null;
create index if not exists expense_receipts_store_date_idx on expense_receipts (store_id, purchase_date desc);

create table if not exists product_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists product_subcategories (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references product_categories(id) on delete cascade,
  name text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (category_id, name)
);

create table if not exists products (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  product_brand_name text,
  manufacturer text,
  category text not null,
  subcategory text,
  unit text not null,
  reference_price numeric(12, 2),
  origin_countries text[] not null default '{}',
  package_quantity numeric(12, 3),
  package_quantity_unit text,
  inventory_unit_conversions jsonb not null default '[]'::jsonb,
  product_family_name text,
  variant_name text,
  is_default_variant boolean not null default false,
  variant_sort_order integer not null default 0,
  spec_note text,
  japanese_note text,
  photo_url text,
  brand_scope text not null default 'unset',
  is_key_item boolean not null default false,
  is_price_sensitive boolean not null default false,
  is_imported boolean not null default false,
  import_origin_country text,
  import_currency text not null default 'CNY',
  import_original_price numeric(12, 2),
  import_exchange_rate numeric(12, 6) not null default 1,
  import_price_jpy numeric(12, 2),
  import_freight_rate_original_per_kg numeric(12, 2) not null default 20,
  import_freight_rate_jpy_per_kg numeric(12, 2) not null default 0,
  import_weight_strategy text not null default 'standard_1kg',
  import_weight_kg numeric(12, 3) not null default 1,
  import_freight_cost_jpy numeric(12, 2) not null default 0,
  import_tax_cost_jpy numeric(12, 2) not null default 0,
  import_other_cost_jpy numeric(12, 2) not null default 0,
  storage_type text,
  usage_type text not null default 'ingredient',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table products add column if not exists spec_note text;
alter table products add column if not exists photo_url text;
alter table products add column if not exists storage_type text;
alter table products add column if not exists subcategory text;
alter table products add column if not exists origin_countries text[] not null default '{}';
alter table products add column if not exists package_quantity numeric(12, 3);
alter table products add column if not exists package_quantity_unit text;
alter table products add column if not exists inventory_unit_conversions jsonb not null default '[]'::jsonb;
do $$ begin
  if not exists(select 1 from pg_constraint where conrelid = 'products'::regclass and conname = 'products_inventory_unit_conversions_array') then
    alter table products add constraint products_inventory_unit_conversions_array check (jsonb_typeof(inventory_unit_conversions) = 'array');
  end if;
end $$;
alter table products add column if not exists product_family_name text;
alter table products add column if not exists variant_name text;
alter table products add column if not exists is_default_variant boolean not null default false;
alter table products add column if not exists variant_sort_order integer not null default 0;
alter table products add column if not exists product_brand_name text;
alter table products add column if not exists manufacturer text;
alter table products add column if not exists japanese_note text;
alter table products add column if not exists brand_scope text not null default 'unset';
alter table products add column if not exists usage_type text not null default 'ingredient';
alter table products add column if not exists is_imported boolean not null default false;
alter table products add column if not exists import_origin_country text;
alter table products add column if not exists import_currency text not null default 'CNY';
alter table products add column if not exists import_original_price numeric(12, 2);
alter table products add column if not exists import_exchange_rate numeric(12, 6) not null default 1;
alter table products add column if not exists import_price_jpy numeric(12, 2);
alter table products add column if not exists import_freight_rate_original_per_kg numeric(12, 2) not null default 20;
alter table products add column if not exists import_freight_rate_jpy_per_kg numeric(12, 2) not null default 0;
alter table products add column if not exists import_weight_strategy text not null default 'standard_1kg';
alter table products add column if not exists import_weight_kg numeric(12, 3) not null default 1;
alter table products add column if not exists import_freight_cost_jpy numeric(12, 2) not null default 0;
alter table products add column if not exists import_tax_cost_jpy numeric(12, 2) not null default 0;
alter table products add column if not exists import_other_cost_jpy numeric(12, 2) not null default 0;
alter table products drop constraint if exists products_name_key;

create table if not exists inventory_locations (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  name text not null,
  equipment_brand text not null default '',
  equipment_name text not null default '',
  position_name text not null default '',
  location_type text not null default 'freezer',
  sort_order integer not null default 0,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, name)
);

alter table inventory_locations add column if not exists equipment_brand text not null default '';
alter table inventory_locations add column if not exists equipment_name text not null default '';
alter table inventory_locations add column if not exists position_name text not null default '';

create table if not exists inventory_items (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  location_id uuid not null references inventory_locations(id) on delete cascade,
  count_unit text not null default '袋',
  safety_stock numeric(18, 6) not null default 1,
  current_quantity numeric(18, 6),
  count_conversion_snapshot jsonb,
  stock_quantity numeric(18, 6),
  stock_conversion_snapshot jsonb,
  stock_revision integer not null default 0,
  last_received_at timestamptz,
  exception_code text not null default '',
  exception_note text not null default '',
  last_counted_at timestamptz,
  last_counted_by uuid references employees(id) on delete set null,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, product_id, location_id)
);

create table if not exists inventory_checks (
  id uuid primary key default gen_random_uuid(),
  inventory_item_id uuid not null references inventory_items(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  quantity numeric(18, 6),
  unit_conversion_snapshot jsonb,
  record_type text not null default 'count',
  exception_code text not null default '',
  note text not null default '',
  recorded_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table inventory_items add column if not exists count_conversion_snapshot jsonb;
alter table inventory_checks add column if not exists unit_conversion_snapshot jsonb;
alter table inventory_items alter column current_quantity type numeric(18, 6), alter column safety_stock type numeric(18, 6);
alter table inventory_checks alter column quantity type numeric(18, 6);
do $$ declare initialize_stock boolean; begin
  initialize_stock := not exists(select 1 from pg_attribute where attrelid = 'inventory_items'::regclass and attname = 'stock_quantity' and not attisdropped);
  alter table inventory_items add column if not exists stock_quantity numeric(18, 6);
  alter table inventory_items add column if not exists stock_conversion_snapshot jsonb;
  alter table inventory_items add column if not exists stock_revision integer not null default 0;
  alter table inventory_items add column if not exists last_received_at timestamptz;
  if initialize_stock then
    update inventory_items set stock_quantity = current_quantity, stock_conversion_snapshot = count_conversion_snapshot where current_quantity is not null;
  end if;
end $$;

create index if not exists idx_inventory_locations_store
  on inventory_locations(store_id, status, sort_order, name);
create index if not exists idx_inventory_items_store_location
  on inventory_items(store_id, location_id, status);
create index if not exists idx_inventory_items_last_counted
  on inventory_items(store_id, last_counted_at);
create index if not exists idx_inventory_checks_item_created
  on inventory_checks(inventory_item_id, created_at desc);

create table if not exists product_brand_usages (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  brand_id uuid not null references brands(id) on delete cascade,
  usage_note text,
  default_order_quantity text,
  spec_note text,
  priority text not null default 'medium',
  is_orderable boolean not null default true,
  sort_order integer not null default 0,
  unique (product_id, brand_id)
);

create table if not exists suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  category text,
  channel_type text not null,
  reliability text,
  address text,
  phone text,
  contact_person text,
  business_hours text,
  order_url text,
  contact_note text,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists supplier_locations (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references suppliers(id) on delete cascade,
  name text not null,
  location_type text not null,
  area text,
  address text,
  opening_hours text,
  purchase_method text,
  supports_delivery boolean not null default false,
  supports_urgent_purchase boolean not null default false,
  note text,
  unique (supplier_id, name)
);

create table if not exists product_supplier_options (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  supplier_id uuid not null references suppliers(id) on delete cascade,
  preferred_location_id uuid references supplier_locations(id) on delete set null,
  role text not null,
  reference_price numeric(12, 2),
  min_order_quantity text,
  lead_time text,
  purchase_url text,
  note text,
  is_active boolean not null default true,
  unique (product_id, supplier_id, role)
);

alter table product_supplier_options add column if not exists purchase_url text;

create table if not exists field_notes (
  id uuid primary key default gen_random_uuid(),
  note_type text not null default 'idea',
  title text not null,
  supplier_id uuid references suppliers(id) on delete set null,
  supplier_name text,
  supplier_location text,
  product_name text,
  observed_price numeric(12, 2),
  photo_url text,
  note text,
  status text not null default 'open',
  recorded_by uuid references employees(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table field_notes add column if not exists note_type text not null default 'idea';
alter table field_notes add column if not exists title text not null default '';
alter table field_notes add column if not exists supplier_id uuid references suppliers(id) on delete set null;
alter table field_notes add column if not exists supplier_name text;
alter table field_notes add column if not exists supplier_location text;
alter table field_notes add column if not exists product_name text;
alter table field_notes add column if not exists observed_price numeric(12, 2);
alter table field_notes add column if not exists photo_url text;
alter table field_notes add column if not exists note text;
alter table field_notes add column if not exists status text not null default 'open';
alter table field_notes add column if not exists recorded_by uuid references employees(id);

create table if not exists field_note_comments (
  id uuid primary key default gen_random_uuid(),
  field_note_id uuid not null references field_notes(id) on delete cascade,
  comment text not null,
  created_by uuid references employees(id),
  created_at timestamptz not null default now()
);

create table if not exists product_comparisons (
  id uuid primary key default gen_random_uuid(),
  base_product_id uuid references products(id) on delete set null,
  candidate_product_name text not null,
  candidate_supplier_id uuid references suppliers(id) on delete set null,
  candidate_supplier_name text,
  candidate_origin text,
  candidate_purchase_url text,
  candidate_price numeric(12, 2) not null default 0,
  candidate_original_price numeric(12, 2) not null default 0,
  candidate_currency text not null default 'JPY',
  exchange_rate numeric(12, 6) not null default 1,
  candidate_quantity numeric(12, 3) not null default 1,
  candidate_unit text not null default 'g',
  candidate_weight_kg numeric(12, 3) not null default 0,
  import_quantity numeric(12, 3) not null default 1,
  freight_rate_per_kg numeric(12, 2) not null default 0,
  freight_rate_original_per_kg numeric(12, 2) not null default 0,
  base_price numeric(12, 2) not null default 0,
  base_quantity numeric(12, 3) not null default 1,
  base_unit text not null default 'g',
  is_imported boolean not null default false,
  freight_cost numeric(12, 2) not null default 0,
  tax_cost numeric(12, 2) not null default 0,
  other_cost numeric(12, 2) not null default 0,
  photo_url text,
  note text,
  created_by uuid references employees(id),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table product_comparisons add column if not exists base_product_id uuid references products(id) on delete set null;
alter table product_comparisons add column if not exists candidate_product_name text not null default '';
alter table product_comparisons add column if not exists candidate_supplier_id uuid references suppliers(id) on delete set null;
alter table product_comparisons add column if not exists candidate_supplier_name text;
alter table product_comparisons add column if not exists candidate_origin text;
alter table product_comparisons add column if not exists candidate_purchase_url text;
alter table product_comparisons add column if not exists candidate_price numeric(12, 2) not null default 0;
alter table product_comparisons add column if not exists candidate_original_price numeric(12, 2) not null default 0;
alter table product_comparisons add column if not exists candidate_currency text not null default 'JPY';
alter table product_comparisons add column if not exists exchange_rate numeric(12, 6) not null default 1;
alter table product_comparisons add column if not exists candidate_quantity numeric(12, 3) not null default 1;
alter table product_comparisons add column if not exists candidate_unit text not null default 'g';
alter table product_comparisons add column if not exists candidate_weight_kg numeric(12, 3) not null default 0;
alter table product_comparisons add column if not exists import_quantity numeric(12, 3) not null default 1;
alter table product_comparisons add column if not exists freight_rate_per_kg numeric(12, 2) not null default 0;
alter table product_comparisons add column if not exists freight_rate_original_per_kg numeric(12, 2) not null default 0;
alter table product_comparisons add column if not exists base_price numeric(12, 2) not null default 0;
alter table product_comparisons add column if not exists base_quantity numeric(12, 3) not null default 1;
alter table product_comparisons add column if not exists base_unit text not null default 'g';
alter table product_comparisons add column if not exists is_imported boolean not null default false;
alter table product_comparisons add column if not exists freight_cost numeric(12, 2) not null default 0;
alter table product_comparisons add column if not exists tax_cost numeric(12, 2) not null default 0;
alter table product_comparisons add column if not exists other_cost numeric(12, 2) not null default 0;
alter table product_comparisons add column if not exists photo_url text;
alter table product_comparisons add column if not exists note text;
alter table product_comparisons add column if not exists created_by uuid references employees(id);
alter table product_comparisons add column if not exists archived_at timestamptz;

create table if not exists purchase_orders (
  id uuid primary key default gen_random_uuid(),
  order_no text not null unique,
  store_id uuid not null references stores(id),
  brand_id uuid references brands(id),
  requested_by uuid references employees(id),
  assigned_to uuid references employees(id),
  deadline_label text,
  deadline_at timestamptz,
  requested_item_count integer not null default 0,
  priority text not null default 'medium',
  status text not null default 'submitted',
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists purchase_order_items (
  id uuid primary key default gen_random_uuid(),
  purchase_order_id uuid not null references purchase_orders(id) on delete cascade,
  product_id uuid references products(id),
  brand_id uuid references brands(id),
  temporary_product_name text not null default '',
  temporary_product_unit text not null default '個',
  requested_quantity numeric(12, 2) not null,
  requested_unit text not null,
  note text,
  status text not null default 'requested'
);

alter table purchase_order_items alter column product_id drop not null;
alter table purchase_order_items add column if not exists brand_id uuid references brands(id);
alter table purchase_order_items add column if not exists temporary_product_name text not null default '';
alter table purchase_order_items add column if not exists temporary_product_unit text not null default '個';
alter table purchase_order_items add column if not exists actual_quantity numeric(12, 2);
alter table purchase_order_items add column if not exists actual_price numeric(12, 2);
alter table purchase_order_items add column if not exists procurement_note text;
alter table purchase_order_items add column if not exists price_exception_note text;
alter table purchase_order_items add column if not exists selected_supplier_id uuid references suppliers(id);
alter table purchase_order_items add column if not exists store_feedback_confirmed_at timestamptz;
alter table purchase_order_items add column if not exists store_feedback_confirmed_by uuid references employees(id);
alter table purchase_order_items drop column if exists receipt_photo_url;

alter table purchase_orders add column if not exists requested_by uuid references employees(id);
alter table purchase_orders add column if not exists assigned_to uuid references employees(id);
alter table purchase_orders drop column if exists expected_arrival_date;
alter table purchase_orders drop column if exists online_order_status;
alter table suppliers add column if not exists address text;
alter table suppliers add column if not exists phone text;
alter table suppliers add column if not exists contact_person text;
alter table suppliers add column if not exists business_hours text;
alter table suppliers add column if not exists business_hours_settings jsonb not null default '{}'::jsonb;
alter table suppliers add column if not exists order_url text;
alter table supplier_locations add column if not exists phone text;
alter table supplier_locations add column if not exists opening_hours_settings jsonb not null default '{}'::jsonb;

create table if not exists procurement_staff_unavailable_slots (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  unavailable_date date not null,
  slot text not null check (slot in ('morning', 'afternoon', 'evening')),
  note text not null default '',
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (employee_id, unavailable_date, slot)
);

create table if not exists purchase_order_supplier_fulfillments (
  id uuid primary key default gen_random_uuid(),
  purchase_order_id uuid not null references purchase_orders(id) on delete cascade,
  supplier_id uuid references suppliers(id) on delete set null,
  supplier_name text not null,
  expected_arrival_date date,
  online_order_status text not null default 'not_started',
  receipt_photo_url text,
  supplier_location_id uuid references supplier_locations(id) on delete set null,
  receipt_confirmed_at timestamptz,
  receipt_confirmed_by uuid references employees(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (purchase_order_id, supplier_name)
);

alter table purchase_order_supplier_fulfillments add column if not exists supplier_id uuid references suppliers(id) on delete set null;
alter table purchase_order_supplier_fulfillments add column if not exists supplier_name text not null default '';
alter table purchase_order_supplier_fulfillments add column if not exists expected_arrival_date date;
alter table purchase_order_supplier_fulfillments add column if not exists online_order_status text not null default 'not_started';
alter table purchase_order_supplier_fulfillments add column if not exists receipt_photo_url text;
alter table purchase_order_supplier_fulfillments add column if not exists supplier_location_id uuid references supplier_locations(id) on delete set null;
alter table purchase_order_supplier_fulfillments add column if not exists receipt_confirmed_at timestamptz;
alter table purchase_order_supplier_fulfillments add column if not exists receipt_confirmed_by uuid references employees(id);

create table if not exists os_notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_employee_id uuid not null references employees(id) on delete cascade,
  notification_type text not null,
  title text not null,
  message text not null,
  href text,
  lark_sent_at timestamptz,
  lark_error text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

alter table os_notifications add column if not exists lark_sent_at timestamptz;
alter table os_notifications add column if not exists lark_error text;

create table if not exists external_service_usage_events (
  id uuid primary key default gen_random_uuid(),
  service_key text not null,
  metric_key text not null,
  quantity numeric(14, 3) not null default 1,
  unit text not null default 'count',
  source text not null default 'app',
  metadata jsonb not null default '{}'::jsonb,
  recorded_at timestamptz not null default now()
);

create table if not exists external_service_alert_rules (
  id uuid primary key default gen_random_uuid(),
  service_key text not null,
  metric_key text not null,
  limit_value numeric(14, 3) not null,
  warn_ratio numeric(5, 3) not null default 0.7,
  critical_ratio numeric(5, 3) not null default 0.85,
  is_enabled boolean not null default true,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(service_key, metric_key)
);

create table if not exists external_service_alert_events (
  id uuid primary key default gen_random_uuid(),
  service_key text not null,
  metric_key text not null,
  period_key text not null,
  alert_level text not null,
  usage_value numeric(14, 3) not null,
  limit_value numeric(14, 3) not null,
  notification_count integer not null default 0,
  created_at timestamptz not null default now(),
  unique(service_key, metric_key, period_key, alert_level)
);

create table if not exists web_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  last_success_at timestamptz,
  last_error text,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists purchase_actuals (
  id uuid primary key default gen_random_uuid(),
  purchase_order_item_id uuid not null references purchase_order_items(id) on delete cascade,
  supplier_id uuid references suppliers(id),
  supplier_location_id uuid references supplier_locations(id),
  actual_quantity numeric(12, 2),
  actual_unit text,
  actual_price numeric(12, 2),
  price_is_exception boolean not null default false,
  note text,
  recorded_by uuid references employees(id),
  recorded_at timestamptz not null default now()
);

alter table purchase_actuals add column if not exists actual_price numeric(12, 2);
alter table purchase_actuals add column if not exists supplier_location_id uuid references supplier_locations(id);
alter table purchase_actuals drop column if exists receipt_photo_url;

create table if not exists delivery_batches (
  id uuid primary key default gen_random_uuid(),
  purchase_order_id uuid not null references purchase_orders(id) on delete cascade,
  batch_no integer not null,
  status text not null default 'in_delivery',
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  store_confirmed_at timestamptz,
  store_confirmed_by uuid references employees(id),
  unique (purchase_order_id, batch_no)
);

alter table delivery_batches add column if not exists store_confirmed_at timestamptz;
alter table delivery_batches add column if not exists store_confirmed_by uuid references employees(id);
alter table delivery_batches add column if not exists delivered_at timestamptz;

create table if not exists delivery_batch_items (
  delivery_batch_id uuid not null references delivery_batches(id) on delete cascade,
  purchase_order_item_id uuid not null references purchase_order_items(id) on delete cascade,
  primary key (delivery_batch_id, purchase_order_item_id),
  unique (purchase_order_item_id)
);

create table if not exists purchase_exceptions (
  id uuid primary key default gen_random_uuid(),
  purchase_order_id uuid references purchase_orders(id) on delete cascade,
  purchase_order_item_id uuid references purchase_order_items(id) on delete cascade,
  exception_type text not null,
  message text not null,
  resolution_note text,
  needs_store_confirmation boolean not null default false,
  affects_operation boolean not null default false,
  follow_up_at timestamptz,
  status text not null default 'open',
  resolved_by uuid references employees(id),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table purchase_exceptions add column if not exists resolved_by uuid references employees(id);
alter table purchase_exceptions add column if not exists resolved_at timestamptz;

create table if not exists price_records (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  supplier_id uuid references suppliers(id),
  supplier_location_id uuid references supplier_locations(id),
  price numeric(12, 2) not null,
  unit text not null,
  source text not null default 'manual',
  receipt_note text,
  recorded_at timestamptz not null default now(),
  recorded_by uuid references employees(id)
);

create table if not exists receipt_ocr_results (
  id uuid primary key default gen_random_uuid(),
  source_type text not null,
  source_id uuid,
  store_id uuid references stores(id) on delete set null,
  supplier_name text not null default '',
  receipt_photo_url text not null default '',
  uploaded_file_name text not null default '',
  usage_type text not null default 'unclassified',
  payment_type text not null default 'company',
  reimbursement_status text not null default 'none',
  status text not null default 'draft',
  model text not null default '',
  raw_result jsonb not null default '{}'::jsonb,
  vendor_name text not null default '',
  company_name text not null default '',
  brand_name text not null default '',
  location_name text not null default '',
  purchase_date date,
  purchase_time time,
  subtotal numeric(12, 2),
  tax numeric(12, 2),
  total numeric(12, 2),
  error_message text not null default '',
  confirmed_at timestamptz,
  confirmed_by uuid references employees(id) on delete set null,
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table receipt_ocr_results add column if not exists source_type text not null default 'unknown';
alter table receipt_ocr_results add column if not exists source_id uuid;
alter table receipt_ocr_results add column if not exists store_id uuid references stores(id) on delete set null;
alter table receipt_ocr_results add column if not exists supplier_name text not null default '';
alter table receipt_ocr_results add column if not exists receipt_photo_url text not null default '';
alter table receipt_ocr_results add column if not exists uploaded_file_name text not null default '';
alter table receipt_ocr_results add column if not exists usage_type text not null default 'unclassified';
alter table receipt_ocr_results add column if not exists payment_type text not null default 'company';
alter table receipt_ocr_results add column if not exists reimbursement_status text not null default 'none';
alter table receipt_ocr_results add column if not exists status text not null default 'draft';
alter table receipt_ocr_results add column if not exists model text not null default '';
alter table receipt_ocr_results add column if not exists raw_result jsonb not null default '{}'::jsonb;
alter table receipt_ocr_results add column if not exists vendor_name text not null default '';
alter table receipt_ocr_results add column if not exists company_name text not null default '';
alter table receipt_ocr_results add column if not exists brand_name text not null default '';
alter table receipt_ocr_results add column if not exists location_name text not null default '';
alter table receipt_ocr_results add column if not exists supplier_id uuid references suppliers(id) on delete set null;
alter table receipt_ocr_results add column if not exists supplier_location_id uuid references supplier_locations(id) on delete set null;
alter table receipt_ocr_results add column if not exists supplier_match_status text not null default 'unmatched';
alter table receipt_ocr_results add column if not exists purchase_date date;
alter table receipt_ocr_results add column if not exists purchase_time time;
alter table receipt_ocr_results add column if not exists subtotal numeric(12, 2);
alter table receipt_ocr_results add column if not exists tax numeric(12, 2);
alter table receipt_ocr_results add column if not exists total numeric(12, 2);
alter table receipt_ocr_results add column if not exists error_message text not null default '';
alter table receipt_ocr_results add column if not exists confirmed_at timestamptz;
alter table receipt_ocr_results add column if not exists confirmed_by uuid references employees(id) on delete set null;
alter table receipt_ocr_results add column if not exists created_by uuid references employees(id) on delete set null;
create index if not exists receipt_ocr_results_source_idx on receipt_ocr_results (source_type, source_id);
create index if not exists receipt_ocr_results_store_date_idx on receipt_ocr_results (store_id, purchase_date desc);
create index if not exists receipt_ocr_results_usage_idx on receipt_ocr_results (usage_type, payment_type, status, created_at desc);
create index if not exists receipt_ocr_results_supplier_idx on receipt_ocr_results (supplier_id, supplier_location_id, supplier_match_status);

create table if not exists receipt_ocr_items (
  id uuid primary key default gen_random_uuid(),
  receipt_ocr_result_id uuid not null references receipt_ocr_results(id) on delete cascade,
  line_index integer not null default 0,
  raw_name text not null default '',
  normalized_name text not null default '',
  quantity numeric(12, 3),
  unit text not null default '',
  unit_price numeric(12, 2),
  tax_rate text not null default '',
  tax_mode text not null default '',
  category text not null default '',
  account_title text not null default '',
  amount numeric(12, 2),
  matched_product_id uuid references products(id) on delete set null,
  match_status text not null default 'unmatched',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table receipt_ocr_items add column if not exists normalized_name text not null default '';
alter table receipt_ocr_items add column if not exists quantity numeric(12, 3);
alter table receipt_ocr_items add column if not exists unit text not null default '';
alter table receipt_ocr_items add column if not exists unit_price numeric(12, 2);
alter table receipt_ocr_items add column if not exists tax_rate text not null default '';
alter table receipt_ocr_items add column if not exists tax_mode text not null default '';
alter table receipt_ocr_items add column if not exists category text not null default '';
alter table receipt_ocr_items add column if not exists account_title text not null default '';
alter table receipt_ocr_items add column if not exists amount numeric(12, 2);
alter table receipt_ocr_items add column if not exists matched_product_id uuid references products(id) on delete set null;
alter table receipt_ocr_items add column if not exists match_status text not null default 'unmatched';
alter table receipt_ocr_items add column if not exists purchase_actual_id uuid references purchase_actuals(id) on delete set null;
alter table receipt_ocr_items add column if not exists reconciliation_status text not null default 'unmatched';
alter table receipt_ocr_items add column if not exists reconciliation_note text not null default '';
create index if not exists receipt_ocr_items_result_idx on receipt_ocr_items (receipt_ocr_result_id);
create index if not exists receipt_ocr_items_match_idx on receipt_ocr_items (match_status, normalized_name);
create index if not exists receipt_ocr_items_purchase_actual_idx on receipt_ocr_items (purchase_actual_id, reconciliation_status);

create table if not exists product_match_dictionary (
  id uuid primary key default gen_random_uuid(),
  supplier_name text not null default '',
  raw_name text not null,
  normalized_name text not null,
  product_id uuid not null references products(id) on delete cascade,
  category text not null default '',
  unit text not null default '',
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (supplier_name, normalized_name)
);

create table if not exists product_candidates (
  id uuid primary key default gen_random_uuid(),
  receipt_ocr_item_id uuid references receipt_ocr_items(id) on delete set null,
  raw_name text not null,
  normalized_name text not null,
  suggested_name text not null,
  category text not null default '未分類',
  subcategory text not null default '未分類',
  unit text not null default '個',
  reference_price numeric(12, 2),
  supplier_name text not null default '',
  status text not null default 'pending',
  product_id uuid references products(id) on delete set null,
  reviewed_by uuid references employees(id) on delete set null,
  reviewed_at timestamptz,
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (normalized_name, supplier_name, status)
);

create index if not exists product_candidates_status_idx on product_candidates (status, created_at desc);

create table if not exists procedure_books (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  category text not null default '未分類',
  summary text,
  status text not null default 'draft',
  brand_id uuid references brands(id) on delete set null,
  version_number integer not null default 1,
  published_at timestamptz,
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table procedure_books add column if not exists category text not null default '未分類';
alter table procedure_books add column if not exists summary text;
alter table procedure_books add column if not exists status text not null default 'draft';
alter table procedure_books add column if not exists brand_id uuid references brands(id) on delete set null;
alter table procedure_books add column if not exists version_number integer not null default 1;
alter table procedure_books add column if not exists published_at timestamptz;
alter table procedure_books add column if not exists created_by uuid references employees(id) on delete set null;

-- Uber is the menu authority for explicitly configured brands only.
create table if not exists menu_uber_sources (
 id uuid primary key default gen_random_uuid(),
 brand_id uuid not null unique references brands(id) on delete cascade,
 store_id uuid not null references stores(id) on delete cascade,
 uber_store_uuid text not null,
 enabled boolean not null default false,
 auto_publish boolean not null default false,
 publish_config jsonb not null default '{}',
 revision integer not null default 0,
 last_catalog jsonb,
 last_content_hash text not null default '',
 missing_keys text[] not null default '{}',
 last_checked_at timestamptz,
 last_error text not null default '',
 updated_at timestamptz not null default now()
);
alter table menu_uber_sources add column if not exists publish_config jsonb not null default '{}';
create table if not exists menu_uber_objects (
 source_id uuid not null references menu_uber_sources(id) on delete cascade,
 source_key text not null,
 kind text not null check (kind in ('item','option','category','option_group')),
 uber_id text not null,
 parent_uber_id text not null default '',
 target_id uuid not null,
 price_mode text not null default 'manual' check (price_mode in ('manual','automatic')),
 last_uber_price numeric,
 source_payload jsonb not null default '{}',
 archived boolean not null default false,
 updated_at timestamptz not null default now(),
 primary key (source_id, source_key),
 unique (source_id, kind, target_id)
);
create table if not exists menu_uber_creation_attempts (
 source_id uuid not null references menu_uber_sources(id) on delete cascade,
 platform text not null check (platform in ('rocket_now','demae_can')),
 source_key text not null,
 status text not null check (status in ('creating','identified','rejected')),
 external_id text not null default '',
 external_parent_id text not null default '',
 command_id uuid not null,
 updated_at timestamptz not null default now(),
 primary key (source_id,platform,source_key)
);
alter table menu_uber_creation_attempts drop constraint if exists menu_uber_creation_attempts_status_check;
alter table menu_uber_creation_attempts add constraint menu_uber_creation_attempts_status_check check(status in ('creating','identified','rejected'));
create table if not exists menu_uber_option_migrations (
 source_id uuid not null references menu_uber_sources(id) on delete cascade,
 platform text not null check (platform='rocket_now'),
 migration_key text not null,
 state jsonb not null,
 updated_at timestamptz not null default now(),
 primary key(source_id,platform,migration_key),
 check(state->>'phase' in ('reserved','received','prepared','complete'))
);
create table if not exists menu_uber_sync_runs (
 id uuid primary key default gen_random_uuid(),
 source_id uuid not null references menu_uber_sources(id) on delete cascade,
 command_id uuid unique,
 revision integer not null,
 content_hash text not null,
 summary jsonb not null default '{}',
 created_at timestamptz not null default now()
);
create or replace function lock_menu_uber_revision(source_uuid uuid, expected_revision integer)
returns void language plpgsql as $$
declare actual_revision integer;
begin
 select revision into actual_revision from menu_uber_sources where id=source_uuid and enabled=true for update;
 if actual_revision is null or actual_revision <> expected_revision then
  raise exception 'uber_source_revision_conflict';
 end if;
end;
$$;

create table if not exists menu_sources (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  store_id uuid references stores(id) on delete cascade,
  name text not null,
  source_type text not null default 'manual',
  source_url text,
  status text not null default 'active',
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists menu_categories (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  store_id uuid references stores(id) on delete cascade,
  external_id text,
  name text not null,
  display_names jsonb not null default '{}'::jsonb,
  note_display_names jsonb not null default '{}'::jsonb,
  product_type text not null default 'other' check (product_type in ('drink', 'food', 'other')),
  note text not null default '',
  is_tapioca_free boolean not null default false,
  has_whip_by_default boolean not null default false,
  sort_order integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (brand_id, store_id, name)
);

create table if not exists menu_catalog_items (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  store_id uuid references stores(id) on delete cascade,
  menu_source_id uuid references menu_sources(id) on delete set null,
  external_id text,
  item_kind text not null default 'fixed_product',
  promotion_prefix text not null default '',
  promotion_prefix_display_names jsonb not null default '{}'::jsonb,
  name text not null,
  display_names jsonb not null default '{}'::jsonb,
  category text,
  description text,
  description_display_names jsonb not null default '{}'::jsonb,
  image_url text,
  base_price numeric(12, 2),
  variable_schema jsonb not null default '{}'::jsonb,
  sort_order integer not null default 100,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (brand_id, store_id, item_kind, name)
);

create table if not exists menu_option_groups (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  menu_catalog_item_id uuid references menu_catalog_items(id) on delete cascade,
  applicable_categories text[] not null default '{}',
  external_id text,
  group_key text not null,
  name text not null,
  display_names jsonb not null default '{}'::jsonb,
  selection_type text not null default 'single',
  affects_procedure boolean not null default true,
  rule_json jsonb not null default '{}'::jsonb,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (brand_id, menu_catalog_item_id, group_key)
);

create table if not exists menu_options (
  id uuid primary key default gen_random_uuid(),
  option_group_id uuid not null references menu_option_groups(id) on delete cascade,
  applicable_categories text[] not null default '{}',
  external_id text,
  option_key text not null,
  name text not null,
  display_names jsonb not null default '{}'::jsonb,
  price_delta numeric(12, 2),
  affects_procedure boolean not null default true,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (option_group_id, option_key)
);

create table if not exists menu_catalog_item_option_groups (
  menu_catalog_item_id uuid not null references menu_catalog_items(id) on delete cascade,
  option_group_id uuid not null references menu_option_groups(id) on delete cascade,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (menu_catalog_item_id, option_group_id)
);

alter table menu_catalog_items add column if not exists display_names jsonb not null default '{}'::jsonb;
alter table menu_catalog_items add column if not exists promotion_prefix text not null default '';
alter table menu_catalog_items add column if not exists promotion_prefix_display_names jsonb not null default '{}'::jsonb;
alter table menu_catalog_items add column if not exists description_display_names jsonb not null default '{}'::jsonb;
alter table menu_option_groups add column if not exists display_names jsonb not null default '{}'::jsonb;
alter table menu_option_groups add column if not exists applicable_categories text[] not null default '{}';
alter table menu_options add column if not exists display_names jsonb not null default '{}'::jsonb;
alter table menu_options add column if not exists applicable_categories text[] not null default '{}';
alter table menu_options add column if not exists image_url text;

create table if not exists store_operations (
  store_id uuid primary key references stores(id) on delete cascade,
  reservations_enabled boolean not null default true,
  reservation_acceptance_mode text not null default 'auto',
  acceptance_mode_changed_at timestamptz,
  acceptance_mode_changed_by uuid references employees(id) on delete set null,
  acceptance_mode_reason text not null default '',
  acceptance_mode_last_reminded_at timestamptz,
  minimum_pickup_minutes integer,
  minimum_pickup_reset_at timestamptz,
  status_note text not null default '',
  temporary_status_until timestamptz,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table store_operations add column if not exists temporary_status_until timestamptz;
alter table store_operations add column if not exists minimum_pickup_minutes integer;
alter table store_operations add column if not exists minimum_pickup_reset_at timestamptz;
alter table store_operations add column if not exists reservation_acceptance_mode text not null default 'auto';
alter table store_operations add column if not exists acceptance_mode_changed_at timestamptz;
alter table store_operations add column if not exists acceptance_mode_changed_by uuid references employees(id) on delete set null;
alter table store_operations add column if not exists acceptance_mode_reason text not null default '';
alter table store_operations add column if not exists acceptance_mode_last_reminded_at timestamptz;
alter table store_operations drop constraint if exists store_operations_reservation_acceptance_mode_check;
alter table store_operations add constraint store_operations_reservation_acceptance_mode_check
  check (reservation_acceptance_mode in ('auto', 'force_open', 'force_closed'));

create table if not exists store_temporary_closures (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text not null default '',
  public_message text not null default '',
  status text not null default 'active',
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_store_temporary_closures_store_time
  on store_temporary_closures(store_id, status, starts_at, ends_at);

create table if not exists pos_store_settings (
  store_id uuid primary key references stores(id) on delete cascade,
  dine_in_enabled boolean not null default true,
  takeout_enabled boolean not null default true,
  dine_in_tax_rate numeric(5, 2) not null default 10,
  takeout_tax_rate numeric(5, 2) not null default 8,
  external_payment_terminal_brand text not null default 'PayCAS',
  price_tax_mode text not null default 'tax_included',
  counter_menu_policy jsonb not null default '{}'::jsonb,
  discount_presets jsonb not null default '[]'::jsonb,
  customer_display_media_settings jsonb not null default '{}'::jsonb,
  printer_settings jsonb not null default '{}'::jsonb,
  scale_tare_settings jsonb not null default '{}'::jsonb,
  scale_filter_settings jsonb not null default '{"enabled":false,"revision":"","toleranceGrams":2,"settleMs":2000}'::jsonb,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table pos_store_settings add column if not exists payment_rounding jsonb not null default '{}'::jsonb;

alter table pos_store_settings add column if not exists dine_in_enabled boolean not null default true;
alter table pos_store_settings add column if not exists takeout_enabled boolean not null default true;
alter table pos_store_settings add column if not exists external_payment_terminal_brand text not null default 'PayCAS';
alter table pos_store_settings add column if not exists counter_menu_policy jsonb not null default '{}'::jsonb;
alter table pos_store_settings add column if not exists discount_presets jsonb not null default '[]'::jsonb;
alter table pos_store_settings add column if not exists customer_display_media_settings jsonb not null default '{}'::jsonb;
alter table pos_store_settings add column if not exists printer_settings jsonb not null default '{}'::jsonb;
alter table pos_store_settings add column if not exists scale_tare_settings jsonb not null default '{}'::jsonb;
alter table pos_store_settings add column if not exists scale_filter_settings jsonb not null default '{"enabled":false,"revision":"","toleranceGrams":2,"settleMs":2000}'::jsonb;

create table if not exists pos_customer_display_states (
  store_id uuid primary key references stores(id) on delete cascade,
  display_state jsonb not null default '{}'::jsonb,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists store_tables (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  brand_id uuid references brands(id) on delete set null,
  label text not null,
  display_name text not null default '',
  area_name text not null default '',
  seat_count integer not null default 0,
  qr_token text not null unique default encode(gen_random_bytes(24), 'hex'),
  status text not null default 'active',
  table_ordering_enabled boolean not null default true,
  checkout_exit_policy text not null default 'show_staff_screen_required',
  sort_order integer not null default 100,
  metadata jsonb not null default '{}'::jsonb,
  created_by uuid references employees(id) on delete set null,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, label)
);

alter table store_tables add column if not exists brand_id uuid references brands(id) on delete set null;
alter table store_tables add column if not exists display_name text not null default '';
alter table store_tables add column if not exists area_name text not null default '';
alter table store_tables add column if not exists seat_count integer not null default 0;
alter table store_tables add column if not exists table_ordering_enabled boolean not null default true;
alter table store_tables add column if not exists checkout_exit_policy text not null default 'show_staff_screen_required';
alter table store_tables add column if not exists sort_order integer not null default 100;
alter table store_tables add column if not exists metadata jsonb not null default '{}'::jsonb;
alter table store_tables add column if not exists created_by uuid references employees(id) on delete set null;
alter table store_tables add column if not exists updated_by uuid references employees(id) on delete set null;

create table if not exists menu_store_settings (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  menu_catalog_item_id uuid not null references menu_catalog_items(id) on delete cascade,
  website_enabled boolean not null default true,
  pos_enabled boolean not null default true,
  table_order_enabled boolean not null default true,
  delivery_enabled boolean not null default false,
  is_available boolean not null default true,
  stock_status text not null default 'available',
  price_override numeric(12, 2),
  status_note text not null default '',
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, menu_catalog_item_id)
);

alter table menu_store_settings add column if not exists table_order_enabled boolean not null default true;
alter table menu_store_settings add column if not exists stock_status text not null default 'available';
update menu_store_settings set stock_status = 'unavailable' where is_available = false and stock_status = 'available';
update menu_store_settings set is_available = false where stock_status = 'unavailable' and is_available = true;
alter table menu_store_settings drop constraint if exists menu_store_settings_availability_consistent;
alter table menu_store_settings add constraint menu_store_settings_availability_consistent check (
  stock_status in ('available', 'low_stock', 'unavailable')
  and is_available = (stock_status <> 'unavailable')
);

create table if not exists menu_option_store_settings (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  menu_option_id uuid not null references menu_options(id) on delete cascade,
  is_available boolean not null default true,
  stock_status text not null default 'available',
  status_note text not null default '',
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, menu_option_id)
);

alter table menu_option_store_settings add column if not exists stock_status text not null default 'available';
update menu_option_store_settings set stock_status = 'unavailable' where is_available = false and stock_status = 'available';
update menu_option_store_settings set is_available = false where stock_status = 'unavailable' and is_available = true;
alter table menu_option_store_settings drop constraint if exists menu_option_store_settings_availability_consistent;
alter table menu_option_store_settings add constraint menu_option_store_settings_availability_consistent check (
  stock_status in ('available', 'low_stock', 'unavailable')
  and is_available = (stock_status <> 'unavailable')
);

create table if not exists menu_platform_availability_settings (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  target_kind text not null,
  target_id uuid not null,
  platform text not null,
  availability text not null,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, target_kind, target_id, platform)
);

-- Availability links are authored explicitly between menu items/options.
-- This table stores the current blockers, so restoring one menu target
-- cannot accidentally restore a menu target that is still blocked by another.
create table if not exists menu_availability_links (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  source_kind text not null,
  source_id uuid not null,
  dependent_kind text not null,
  dependent_id uuid not null,
  is_bidirectional boolean not null default false,
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_kind, source_id, dependent_kind, dependent_id),
  check (source_kind in ('item', 'option')),
  check (dependent_kind in ('item', 'option')),
  check (source_kind <> dependent_kind or source_id <> dependent_id)
);

create table if not exists menu_inventory_availability_blocks (
  store_id uuid not null references stores(id) on delete cascade,
  brand_id uuid not null references brands(id) on delete cascade,
  target_kind text not null,
  target_id uuid not null,
  inventory_key text not null,
  source_label text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (store_id, target_kind, target_id, inventory_key),
  check (target_kind in ('item', 'option'))
);

create table if not exists menu_inventory_operation_locks (
  store_id uuid primary key references stores(id) on delete cascade,
  token uuid not null,
  expires_at timestamptz not null
);

create table if not exists menu_inventory_sync_runs (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  run_type text not null default 'availability_change',
  action text not null,
  item_label text not null default '',
  inventory_key text not null default '',
  source text not null default 'store',
  requested_by uuid references employees(id) on delete set null,
  scheduled_for date,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  check (run_type in ('availability_change', 'full_sync')),
  check (action in ('available', 'low_stock', 'unavailable', 'platform_override', 'full_sync')),
  check (source in ('store', 'siri', 'scheduled', 'system'))
);

create index if not exists menu_inventory_sync_runs_store_created_idx
  on menu_inventory_sync_runs(store_id, created_at desc);
create unique index if not exists menu_inventory_sync_runs_scheduled_day_idx
  on menu_inventory_sync_runs(store_id, scheduled_for)
  where source = 'scheduled' and scheduled_for is not null;

create table if not exists menu_external_platforms (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  store_id uuid references stores(id) on delete cascade,
  platform_key text not null,
  name text not null,
  management_url text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (brand_id, store_id, platform_key)
);

alter table menu_external_platforms add column if not exists rule_version text not null default '';
alter table menu_external_platforms add column if not exists rule_config jsonb not null default '{}'::jsonb;

create table if not exists maamaa_web_pricing (
  store_id uuid not null references stores(id) on delete cascade,
  brand_id uuid not null references brands(id) on delete cascade,
  revision integer not null default 1 check (revision > 0),
  discount_percent integer not null check (discount_percent between 0 and 99),
  prices jsonb not null check (jsonb_typeof(prices) = 'object'),
  updated_by uuid references employees(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (store_id, brand_id)
);

alter table maamaa_web_pricing add column if not exists catalog jsonb check (jsonb_typeof(catalog) = 'object');

create table if not exists maamaa_web_settlements (
  store_id uuid not null references stores(id) on delete cascade,
  brand_id uuid not null references brands(id) on delete cascade,
  order_month date not null,
  fingerprint text not null,
  fees integer not null check (fees >= 0),
  net integer not null,
  updated_by uuid references employees(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (store_id, brand_id, order_month)
);

create table if not exists menu_platform_target_settings (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  store_id uuid references stores(id) on delete cascade,
  external_platform_id uuid not null references menu_external_platforms(id) on delete cascade,
  target_type text not null,
  target_id uuid not null,
  is_enabled boolean not null default true,
  name_override text not null default '',
  description_override text not null default '',
  price_override numeric(12, 2),
  emoji_mode text not null default 'follow',
  placement_config jsonb not null default '{}'::jsonb,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (external_platform_id, target_type, target_id),
  check (target_type in ('item', 'option', 'category', 'option_group')),
  check (emoji_mode in ('follow', 'show', 'hide'))
);

create table if not exists menu_platform_object_mappings (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  store_id uuid references stores(id) on delete cascade,
  external_platform_id uuid not null references menu_external_platforms(id) on delete cascade,
  target_type text not null,
  target_id uuid not null,
  external_id text not null,
  external_parent_id text not null default '',
  external_name text not null default '',
  last_observed_state jsonb not null default '{}'::jsonb,
  last_verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (external_platform_id, target_type, external_id),
  check (target_type in ('item', 'option', 'category', 'option_group'))
);

-- A logical product can occur several times on a merchant menu. Keep every
-- verified physical ID; never let the last observation replace the others.
alter table menu_platform_object_mappings
  drop constraint if exists menu_platform_object_mappings_external_platform_id_target_t_key;

create table if not exists menu_platform_snapshots (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  store_id uuid references stores(id) on delete cascade,
  external_platform_id uuid not null references menu_external_platforms(id) on delete cascade,
  snapshot_type text not null,
  rule_version text not null default '',
  content_hash text not null default '',
  payload jsonb not null default '{}'::jsonb,
  captured_by_device_id uuid,
  captured_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check (snapshot_type in ('baseline', 'pre_publish', 'target', 'verification', 'drift'))
);

create table if not exists menu_platform_import_candidates (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  store_id uuid references stores(id) on delete cascade,
  external_platform_id uuid not null references menu_external_platforms(id) on delete cascade,
  target_type text not null,
  external_id text not null,
  external_parent_id text not null default '',
  observed_name text not null default '',
  observed_payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending',
  adopted_target_id uuid,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  resolved_by uuid references employees(id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (external_platform_id, target_type, external_id),
  check (target_type in ('item', 'option')),
  check (status in ('pending', 'ignored', 'adopted', 'not_seen'))
);

create table if not exists menu_publish_batches (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  store_id uuid references stores(id) on delete cascade,
  status text not null default 'draft',
  requested_platforms text[] not null default '{}',
  rule_versions jsonb not null default '{}'::jsonb,
  preview_payload jsonb not null default '{}'::jsonb,
  target_payload jsonb not null default '{}'::jsonb,
  created_by uuid references employees(id) on delete set null,
  confirmed_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  check (status in ('draft', 'blocked', 'queued', 'processing', 'partially_succeeded', 'succeeded', 'failed', 'cancelled'))
);

create table if not exists menu_change_sync_tasks (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands(id) on delete cascade,
  store_id uuid references stores(id) on delete cascade,
  external_platform_id uuid not null references menu_external_platforms(id) on delete cascade,
  target_type text not null,
  target_id uuid,
  target_label text not null,
  change_kind text not null,
  change_summary text not null,
  status text not null default 'pending',
  created_by uuid references employees(id) on delete set null,
  completed_by uuid references employees(id) on delete set null,
  completion_note text not null default '',
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table menu_change_sync_tasks add column if not exists publish_batch_id uuid references menu_publish_batches(id) on delete cascade;
alter table menu_change_sync_tasks add column if not exists rule_version text not null default '';
alter table menu_change_sync_tasks add column if not exists current_value jsonb not null default '{}'::jsonb;
alter table menu_change_sync_tasks add column if not exists projected_value jsonb not null default '{}'::jsonb;
alter table menu_change_sync_tasks add column if not exists command_id uuid;
alter table menu_change_sync_tasks add column if not exists phase text not null default 'queued';
alter table menu_change_sync_tasks add column if not exists attempts integer not null default 0;
alter table menu_change_sync_tasks add column if not exists max_attempts integer not null default 3;
alter table menu_change_sync_tasks add column if not exists error_code text not null default '';
alter table menu_change_sync_tasks add column if not exists error_detail text not null default '';
alter table menu_change_sync_tasks add column if not exists is_retryable boolean not null default true;
alter table menu_change_sync_tasks add column if not exists verified_at timestamptz;

create table if not exists store_customer_orders (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid references brands(id) on delete set null,
  store_id uuid references stores(id) on delete set null,
  order_source text not null default 'nanacha_web',
  source_external_id text,
  offline_client_order_id text,
  offline_created_at timestamptz,
  pickup_code text not null,
  status text not null default 'pending_payment',
  payment_status text not null default 'pending',
  payment_provider text not null default 'square',
  payment_account_id uuid references store_payment_accounts(id) on delete set null,
  payment_session_id text,
  payment_id text,
  payment_receipt_url text,
  payment_updated_at timestamptz,
  payment_refund_id text,
  payment_refund_status text not null default '',
  payment_refund_error text not null default '',
  payment_refunded_at timestamptz,
  shortage_preference text not null default 'refund',
  receipt_download_count integer not null default 0,
  receipt_last_downloaded_at timestamptz,
  square_order_id text,
  square_payment_id text,
  square_receipt_url text,
  square_payment_updated_at timestamptz,
  pickup_date date not null,
  pickup_time text not null,
  amount integer not null default 0,
  currency text not null default 'JPY',
  customer_summary jsonb not null default '{}'::jsonb,
  drink text not null default '',
  size text not null default '',
  temperature text not null default '',
  sweetness text not null default '',
  ice text not null default '',
  option_text text not null default '',
  toppings text not null default '',
  paid_at timestamptz,
  preparing_at timestamptz,
  estimated_prep_minutes integer,
  estimated_ready_at timestamptz,
  ready_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table store_customer_orders add column if not exists preparing_at timestamptz;
alter table store_customer_orders add column if not exists estimated_prep_minutes integer;
alter table store_customer_orders add column if not exists estimated_ready_at timestamptz;
alter table store_customer_orders add column if not exists ready_at timestamptz;
alter table store_customer_orders add column if not exists completed_at timestamptz;
alter table store_customer_orders add column if not exists cancelled_at timestamptz;
alter table store_customer_orders add column if not exists source_external_id text;
alter table store_customer_orders add column if not exists offline_client_order_id text;
alter table store_customer_orders add column if not exists offline_created_at timestamptz;
alter table store_customer_orders add column if not exists payment_provider text not null default 'square';
alter table store_customer_orders add column if not exists payment_account_id uuid references store_payment_accounts(id) on delete set null;
alter table store_customer_orders add column if not exists payment_session_id text;
alter table store_customer_orders add column if not exists payment_id text;
alter table store_customer_orders add column if not exists payment_receipt_url text;
alter table store_customer_orders add column if not exists payment_updated_at timestamptz;
alter table store_customer_orders add column if not exists payment_refund_id text;
alter table store_customer_orders add column if not exists payment_refund_status text not null default '';
alter table store_customer_orders add column if not exists payment_refund_error text not null default '';
alter table store_customer_orders add column if not exists payment_refunded_at timestamptz;
alter table store_customer_orders add column if not exists shortage_preference text not null default 'refund';
alter table store_customer_orders add column if not exists receipt_download_count integer not null default 0;
alter table store_customer_orders add column if not exists receipt_last_downloaded_at timestamptz;
alter table store_customer_orders add column if not exists store_table_id uuid references store_tables(id) on delete set null;
alter table store_customer_orders add column if not exists table_session_key text not null default '';

create table if not exists store_order_alert_events (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references store_customer_orders(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  alert_phase text not null,
  due_at timestamptz not null,
  status text not null default 'pending',
  workflow_run_id text not null default '',
  attempt_count integer not null default 0,
  first_sent_at timestamptz,
  last_sent_at timestamptz,
  acknowledged_at timestamptz,
  acknowledged_by uuid references employees(id) on delete set null,
  last_error text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (order_id, alert_phase)
);

alter table os_notifications add column if not exists source_key text not null default '';

create table if not exists members (
  id uuid primary key default gen_random_uuid(),
  member_number text not null unique default ('M' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10))),
  public_token text not null unique default encode(gen_random_bytes(24), 'hex'),
  display_name text not null default '',
  name_kana text not null default '',
  phone text not null default '',
  email text not null default '',
  birthday date,
  preferred_language text not null default 'ja',
  status text not null default 'active',
  note text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_members_phone_unique
  on members(phone)
  where phone <> '';

create unique index if not exists idx_members_email_unique
  on members(lower(email))
  where email <> '';

create index if not exists idx_members_status_created_at
  on members(status, created_at desc);

create table if not exists member_identity_links (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references members(id) on delete cascade,
  identity_provider text not null,
  identity_subject text not null,
  identity_label text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(identity_provider, identity_subject)
);

create index if not exists idx_member_identity_links_member
  on member_identity_links(member_id);

create table if not exists member_credentials (
  member_id uuid primary key references members(id) on delete cascade,
  email text not null,
  password_hash text not null,
  password_updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_member_credentials_email_unique
  on member_credentials(lower(email));

create table if not exists member_verification_challenges (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  code_hash text not null,
  purpose text not null default 'set_password',
  attempt_count integer not null default 0,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  request_ip text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_member_verification_challenges_email_created
  on member_verification_challenges(lower(email), created_at desc);

create table if not exists member_sessions (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references members(id) on delete cascade,
  token_hash text not null unique,
  user_agent text not null default '',
  ip_address text not null default '',
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoke_reason text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_member_sessions_member_active
  on member_sessions(member_id, expires_at desc)
  where revoked_at is null;

create table if not exists member_auth_attempts (
  id bigserial primary key,
  email text not null default '',
  action text not null,
  success boolean not null default false,
  ip_address text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_member_auth_attempts_lookup
  on member_auth_attempts(lower(email), ip_address, action, created_at desc);

create table if not exists member_brand_links (
  member_id uuid not null references members(id) on delete cascade,
  brand_id uuid not null references brands(id) on delete cascade,
  first_store_id uuid references stores(id) on delete set null,
  status text not null default 'active',
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  primary key (member_id, brand_id)
);

create table if not exists member_accounts (
  member_id uuid primary key references members(id) on delete cascade,
  point_balance integer not null default 0,
  lifetime_points_earned integer not null default 0,
  lifetime_points_redeemed integer not null default 0,
  lifetime_spend_amount integer not null default 0,
  lifetime_visit_count integer not null default 0,
  last_purchase_at timestamptz,
  current_tier_key text not null default 'regular',
  updated_at timestamptz not null default now()
);

create table if not exists loyalty_tiers (
  id uuid primary key default gen_random_uuid(),
  tier_key text not null unique,
  name text not null,
  rank integer not null default 0,
  evaluation_window_days integer not null default 180,
  required_spend_amount integer not null default 0,
  required_visit_count integer not null default 0,
  point_multiplier numeric(6, 3) not null default 1,
  benefits jsonb not null default '{}'::jsonb,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into loyalty_tiers (tier_key, name, rank, evaluation_window_days, required_spend_amount, required_visit_count, point_multiplier, benefits)
values
  ('regular', 'Regular', 10, 180, 0, 0, 1, '{"description":"100円で1ポイント"}'::jsonb),
  ('gold', 'Gold', 20, 180, 20000, 20, 1, '{"description":"誕生日券・会員限定キャンペーン対象"}'::jsonb),
  ('vip', 'VIP', 30, 180, 50000, 45, 1, '{"description":"特定日のポイント倍率・専用クーポン対象"}'::jsonb)
on conflict (tier_key) do nothing;

create table if not exists loyalty_reward_settings (
  scope_key text primary key default 'global',
  base_point_rate_basis integer not null default 100,
  birthday_coupon_enabled boolean not null default true,
  birthday_coupon_name text not null default '誕生日特典 500円OFF',
  birthday_coupon_discount_type text not null default 'amount',
  birthday_coupon_discount_value integer not null default 500,
  birthday_coupon_max_discount_amount integer,
  birthday_coupon_expires_in_days integer not null default 45,
  dormant_coupon_enabled boolean not null default true,
  dormant_days integer not null default 45,
  dormant_coupon_name text not null default 'お久しぶり 300円OFF',
  dormant_coupon_discount_type text not null default 'amount',
  dormant_coupon_discount_value integer not null default 300,
  dormant_coupon_max_discount_amount integer,
  dormant_coupon_expires_in_days integer not null default 30,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table loyalty_reward_settings add column if not exists base_point_rate_basis integer not null default 100;
alter table loyalty_reward_settings add column if not exists birthday_coupon_enabled boolean not null default true;
alter table loyalty_reward_settings add column if not exists birthday_coupon_name text not null default '誕生日特典 500円OFF';
alter table loyalty_reward_settings add column if not exists birthday_coupon_discount_type text not null default 'amount';
alter table loyalty_reward_settings add column if not exists birthday_coupon_discount_value integer not null default 500;
alter table loyalty_reward_settings add column if not exists birthday_coupon_max_discount_amount integer;
alter table loyalty_reward_settings add column if not exists birthday_coupon_expires_in_days integer not null default 45;
alter table loyalty_reward_settings add column if not exists dormant_coupon_enabled boolean not null default true;
alter table loyalty_reward_settings add column if not exists dormant_days integer not null default 45;
alter table loyalty_reward_settings add column if not exists dormant_coupon_name text not null default 'お久しぶり 300円OFF';
alter table loyalty_reward_settings add column if not exists dormant_coupon_discount_type text not null default 'amount';
alter table loyalty_reward_settings add column if not exists dormant_coupon_discount_value integer not null default 300;
alter table loyalty_reward_settings add column if not exists dormant_coupon_max_discount_amount integer;
alter table loyalty_reward_settings add column if not exists dormant_coupon_expires_in_days integer not null default 30;
alter table loyalty_reward_settings add column if not exists updated_by uuid references employees(id) on delete set null;

insert into loyalty_reward_settings (scope_key)
values ('global')
on conflict (scope_key) do nothing;

create table if not exists email_notification_templates (
  template_key text primary key,
  category text not null default 'member',
  name text not null,
  description text not null default '',
  subject text not null,
  body text not null,
  is_enabled boolean not null default true,
  require_opt_in boolean not null default true,
  send_rule jsonb not null default '{}'::jsonb,
  variables jsonb not null default '[]'::jsonb,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into email_notification_templates (
  template_key,
  category,
  name,
  description,
  subject,
  body,
  is_enabled,
  require_opt_in,
  send_rule,
  variables
) values
  (
    'order_confirmed',
    'order',
    '注文受付通知',
    '顧客がオンライン注文または予約注文を完了した後に送信します。',
    '【{{brandName}}】ご注文を受け付けました',
    '{{memberName}} 様\n\nご注文ありがとうございます。以下の内容でご注文を受け付けました。\n\n注文番号: {{orderNumber}}\n店舗: {{storeName}}\n受取予定: {{pickupTime}}\n合計金額: {{orderTotal}}\n\nご来店をお待ちしております。\n\n注文状況はこちら:\n{{orderUrl}}',
    true,
    false,
    '{"trigger":"order_paid"}'::jsonb,
    '["brandName","memberName","orderNumber","storeName","pickupTime","orderTotal","orderUrl"]'::jsonb
  ),
  (
    'order_refunded',
    'order',
    '返金完了通知',
    '注文をキャンセルし、返金が完了した後に送信します。',
    '【{{brandName}}】ご注文の返金が完了しました',
    '{{memberName}} 様\n\nご注文 {{orderNumber}} の返金が完了しました。\n\n返金金額: {{refundAmount}}\n返金日時: {{refundTime}}\n\nカード会社・決済サービス側の処理状況により、明細への反映まで数日かかる場合があります。\n\nご不明点がありましたら店舗までお問い合わせください。',
    true,
    false,
    '{"trigger":"payment_refunded"}'::jsonb,
    '["brandName","memberName","orderNumber","refundAmount","refundTime"]'::jsonb
  ),
  (
    'reservation_reminder',
    'reservation',
    '予約リマインダー',
    '予約時間または受け取り時間の前にリマインダーを送信します。',
    '【{{brandName}}】ご予約時間が近づいています',
    '{{memberName}} 様\n\nご予約時間が近づいています。\n\n店舗: {{storeName}}\n予約日時: {{reservationTime}}\n注文番号: {{orderNumber}}\n\n変更やキャンセルが必要な場合は、お早めに店舗までご連絡ください。\n\n詳細はこちら:\n{{orderUrl}}',
    true,
    false,
    '{"trigger":"reservation_reminder","minutesBefore":60}'::jsonb,
    '["brandName","memberName","storeName","reservationTime","orderNumber","orderUrl"]'::jsonb
  ),
  (
    'coupon_general',
    'member',
    'クーポン通知',
    '手動発行や再送時のクーポン通知に使用します。',
    '【{{brandName}}】クーポンをお届けしました',
    '{{memberName}} 様\n\nFoundr1 Members にクーポンをお届けしました。\n\nクーポン: {{couponName}}\nクーポンコード: {{couponCode}}\n有効期限: {{expiresAt}}\n\n会員ページはこちら:\n{{memberUrl}}',
    true,
    true,
    '{"trigger":"coupon_issued"}'::jsonb,
    '["brandName","memberName","couponName","couponCode","expiresAt","memberUrl"]'::jsonb
  ),
  (
    'coupon_birthday',
    'member',
    '誕生日クーポン通知',
    '毎月、誕生日月の会員へクーポンを一括発行した後に送信します。',
    '【{{brandName}}】お誕生日特典クーポンをお届けしました',
    '{{memberName}} 様\n\nお誕生日月おめでとうございます。Foundr1 Members に誕生日特典クーポンをお届けしました。\n\nクーポン: {{couponName}}\nクーポンコード: {{couponCode}}\n有効期限: {{expiresAt}}\n\n会員ページはこちら:\n{{memberUrl}}',
    true,
    true,
    '{"trigger":"monthly_birthday_coupon","dayOfMonth":1,"hour":10,"timezone":"Asia/Tokyo"}'::jsonb,
    '["brandName","memberName","couponName","couponCode","expiresAt","memberUrl"]'::jsonb
  ),
  (
    'member_signup',
    'member',
    '会員登録完了通知',
    '会員が初回登録またはアカウント連携を完了した後に送信します。',
    '【{{brandName}}】会員登録ありがとうございます',
    '{{memberName}} 様\n\nFoundr1 Members へのご登録ありがとうございます。\n\n会員番号: {{memberNumber}}\n現在のポイント: {{pointBalance}} pt\n\n会員ページはこちら:\n{{memberUrl}}',
    true,
    true,
    '{"trigger":"member_signup"}'::jsonb,
    '["brandName","memberName","memberNumber","pointBalance","memberUrl"]'::jsonb
  ),
  (
    'dormant_reactivation_coupon',
    'member',
    '再来店促進クーポン通知',
    '長期間購入がない会員へ再来店促進クーポンを発行した後に送信します。',
    '【{{brandName}}】お久しぶり特典をお届けしました',
    '{{memberName}} 様\n\nまたのご利用をお待ちして、特典クーポンをお届けしました。\n\nクーポン: {{couponName}}\nクーポンコード: {{couponCode}}\n有効期限: {{expiresAt}}\n\n会員ページはこちら:\n{{memberUrl}}',
    true,
    true,
    '{"trigger":"dormant_coupon_issued"}'::jsonb,
    '["brandName","memberName","couponName","couponCode","expiresAt","memberUrl"]'::jsonb
  ),
  (
    'coupon_expiring_soon',
    'member',
    'クーポン期限前通知',
    'クーポンの有効期限前に利用を促す通知を送信します。',
    '【{{brandName}}】クーポンの有効期限が近づいています',
    '{{memberName}} 様\n\nお持ちのクーポンの有効期限が近づいています。\n\nクーポン: {{couponName}}\nクーポンコード: {{couponCode}}\n有効期限: {{expiresAt}}\n\n会員ページはこちら:\n{{memberUrl}}',
    false,
    true,
    '{"trigger":"coupon_expiring_soon","daysBefore":3,"hour":10,"timezone":"Asia/Tokyo"}'::jsonb,
    '["brandName","memberName","couponName","couponCode","expiresAt","memberUrl"]'::jsonb
  ),
  (
    'pickup_ready',
    'order',
    '受け取り準備完了通知',
    'キッチンまたは作業画面で商品準備完了にした後に送信します。',
    '【{{brandName}}】ご注文商品の準備ができました',
    '{{memberName}} 様\n\nご注文商品の準備ができました。\n\n注文番号: {{orderNumber}}\n店舗: {{storeName}}\n\nご来店の際は注文番号をスタッフにお伝えください。',
    false,
    false,
    '{"trigger":"pickup_ready"}'::jsonb,
    '["brandName","memberName","orderNumber","storeName"]'::jsonb
  ),
  (
    'payment_failed',
    'order',
    '決済失敗通知',
    'オンライン決済に失敗した、または注文が成立しなかった場合に送信します。',
    '【{{brandName}}】お支払いを完了できませんでした',
    '{{memberName}} 様\n\nお支払いを完了できなかったため、ご注文は確定していません。\n\n再度ご注文いただくか、店舗までお問い合わせください。\n\n注文番号: {{orderNumber}}',
    false,
    false,
    '{"trigger":"payment_failed"}'::jsonb,
    '["brandName","memberName","orderNumber"]'::jsonb
  )
on conflict (template_key) do nothing;

update email_notification_templates
set body = replace(body, chr(92) || 'n', chr(10))
where body like '%' || chr(92) || 'n' || '%';

update email_notification_templates
set
  subject = case template_key
    when 'order_confirmed' then '【{{brandName}}】ご注文を受け付けました'
    when 'order_refunded' then '【{{brandName}}】ご注文の返金が完了しました'
    when 'reservation_reminder' then '【{{brandName}}】ご予約時間が近づいています'
    when 'coupon_general' then '【{{brandName}}】クーポンをお届けしました'
    when 'coupon_birthday' then '【{{brandName}}】お誕生日特典クーポンをお届けしました'
    when 'member_signup' then '【{{brandName}}】会員登録ありがとうございます'
    when 'dormant_reactivation_coupon' then '【{{brandName}}】お久しぶり特典をお届けしました'
    when 'coupon_expiring_soon' then '【{{brandName}}】クーポンの有効期限が近づいています'
    when 'pickup_ready' then '【{{brandName}}】ご注文商品の準備ができました'
    when 'payment_failed' then '【{{brandName}}】お支払いを完了できませんでした'
    else subject
  end,
  variables = case template_key
    when 'order_confirmed' then '["brandName","memberName","orderNumber","storeName","pickupTime","orderTotal","orderUrl"]'::jsonb
    when 'order_refunded' then '["brandName","memberName","orderNumber","refundAmount","refundTime"]'::jsonb
    when 'reservation_reminder' then '["brandName","memberName","storeName","reservationTime","orderNumber","orderUrl"]'::jsonb
    when 'coupon_general' then '["brandName","memberName","couponName","couponCode","expiresAt","memberUrl"]'::jsonb
    when 'coupon_birthday' then '["brandName","memberName","couponName","couponCode","expiresAt","memberUrl"]'::jsonb
    when 'member_signup' then '["brandName","memberName","memberNumber","pointBalance","memberUrl"]'::jsonb
    when 'dormant_reactivation_coupon' then '["brandName","memberName","couponName","couponCode","expiresAt","memberUrl"]'::jsonb
    when 'coupon_expiring_soon' then '["brandName","memberName","couponName","couponCode","expiresAt","memberUrl"]'::jsonb
    when 'pickup_ready' then '["brandName","memberName","orderNumber","storeName"]'::jsonb
    when 'payment_failed' then '["brandName","memberName","orderNumber"]'::jsonb
    else variables
  end,
  name = case template_key
    when 'order_confirmed' then '注文受付通知'
    when 'order_refunded' then '返金完了通知'
    when 'reservation_reminder' then '予約リマインダー'
    when 'coupon_general' then 'クーポン通知'
    when 'coupon_birthday' then '誕生日クーポン通知'
    when 'member_signup' then '会員登録完了通知'
    when 'dormant_reactivation_coupon' then '再来店促進クーポン通知'
    when 'coupon_expiring_soon' then 'クーポン期限前通知'
    when 'pickup_ready' then '受け取り準備完了通知'
    when 'payment_failed' then '決済失敗通知'
    else name
  end,
  description = case template_key
    when 'order_confirmed' then '顧客がオンライン注文または予約注文を完了した後に送信します。'
    when 'order_refunded' then '注文をキャンセルし、返金が完了した後に送信します。'
    when 'reservation_reminder' then '予約時間または受け取り時間の前にリマインダーを送信します。'
    when 'coupon_general' then '手動発行や再送時のクーポン通知に使用します。'
    when 'coupon_birthday' then '毎月、誕生日月の会員へクーポンを一括発行した後に送信します。'
    when 'member_signup' then '会員が初回登録またはアカウント連携を完了した後に送信します。'
    when 'dormant_reactivation_coupon' then '長期間購入がない会員へ再来店促進クーポンを発行した後に送信します。'
    when 'coupon_expiring_soon' then 'クーポンの有効期限前に利用を促す通知を送信します。'
    when 'pickup_ready' then 'キッチンまたは作業画面で商品準備完了にした後に送信します。'
    when 'payment_failed' then 'オンライン決済に失敗した、または注文が成立しなかった場合に送信します。'
    else description
  end,
  updated_at = now()
where template_key in (
  'order_confirmed',
  'order_refunded',
  'reservation_reminder',
  'coupon_general',
  'coupon_birthday',
  'member_signup',
  'dormant_reactivation_coupon',
  'coupon_expiring_soon',
  'pickup_ready',
  'payment_failed'
);

create table if not exists loyalty_point_ledger (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references members(id) on delete cascade,
  order_id uuid references store_customer_orders(id) on delete set null,
  brand_id uuid references brands(id) on delete set null,
  store_id uuid references stores(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  movement_type text not null,
  points integer not null,
  eligible_amount integer not null default 0,
  point_rate_basis integer not null default 100,
  source text not null default 'system',
  note text not null default '',
  expires_at timestamptz,
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now()
);

create unique index if not exists idx_loyalty_point_ledger_order_movement
  on loyalty_point_ledger(order_id, movement_type)
  where order_id is not null and movement_type in ('earn', 'refund_reversal');

create index if not exists idx_loyalty_point_ledger_member_created
  on loyalty_point_ledger(member_id, created_at desc);

create table if not exists loyalty_stamp_campaigns (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid references brands(id) on delete cascade,
  campaign_key text not null unique,
  name text not null,
  display_names jsonb not null default '{}'::jsonb,
  earn_rule text not null default 'per_item',
  stamps_required integer not null default 5,
  reward_coupon_name text not null default '',
  reward_coupon_display_names jsonb not null default '{}'::jsonb,
  reward_value_amount integer not null default 0,
  valid_from date,
  valid_until date,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table loyalty_stamp_campaigns add column if not exists display_names jsonb not null default '{}'::jsonb;
alter table loyalty_stamp_campaigns add column if not exists reward_coupon_display_names jsonb not null default '{}'::jsonb;

create table if not exists loyalty_stamp_ledger (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references loyalty_stamp_campaigns(id) on delete cascade,
  member_id uuid not null references members(id) on delete cascade,
  order_id uuid references store_customer_orders(id) on delete set null,
  brand_id uuid references brands(id) on delete set null,
  store_id uuid references stores(id) on delete set null,
  stamps integer not null,
  note text not null default '',
  created_at timestamptz not null default now()
);

create unique index if not exists idx_loyalty_stamp_ledger_order_campaign
  on loyalty_stamp_ledger(order_id, campaign_id)
  where order_id is not null;

create index if not exists idx_loyalty_stamp_ledger_member_created
  on loyalty_stamp_ledger(member_id, created_at desc);

create table if not exists member_coupons (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references members(id) on delete cascade,
  brand_id uuid references brands(id) on delete set null,
  coupon_code text not null unique default ('C' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10))),
  name text not null,
  display_names jsonb not null default '{}'::jsonb,
  discount_type text not null default 'amount',
  discount_value integer not null default 0,
  max_discount_amount integer,
  status text not null default 'available',
  issued_source text not null default 'system',
  issued_at timestamptz not null default now(),
  expires_at timestamptz,
  used_order_id uuid references store_customer_orders(id) on delete set null,
  used_store_id uuid references stores(id) on delete set null,
  used_at timestamptz,
  metadata jsonb not null default '{}'::jsonb
);

alter table member_coupons add column if not exists display_names jsonb not null default '{}'::jsonb;

create index if not exists idx_member_coupons_member_status
  on member_coupons(member_id, status, expires_at);

create table if not exists member_app_announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null default '',
  display_titles jsonb not null default '{}'::jsonb,
  display_bodies jsonb not null default '{}'::jsonb,
  kind text not null default 'campaign',
  cta_label text not null default '',
  cta_url text not null default '',
  starts_at timestamptz,
  ends_at timestamptz,
  status text not null default 'active',
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_member_app_announcements_active
  on member_app_announcements(status, starts_at, ends_at, created_at desc);

insert into loyalty_stamp_campaigns (
  brand_id,
  campaign_key,
  name,
  display_names,
  earn_rule,
  stamps_required,
  reward_coupon_name,
  reward_coupon_display_names,
  reward_value_amount,
  valid_from,
  valid_until,
  is_active,
  updated_at
)
select
  brands.id,
  'nanacha_buy_5_get_1',
  'nanachaスタンプカード',
  '{"en":"nanacha Stamp Card","zh":"nanacha印章卡","zh-Hant":"nanacha印章卡","ko":"nanacha 스탬프 카드","vi":"Thẻ tích dấu nanacha","ne":"nanacha स्ट्याम्प कार्ड"}'::jsonb,
  'per_item',
  5,
  'ドリンク無料券',
  '{"en":"Free drink coupon","zh":"饮品免费券","zh-Hant":"飲品免費券","ko":"음료 무료 쿠폰","vi":"Phiếu đồ uống miễn phí","ne":"निःशुल्क पेय कुपन"}'::jsonb,
  600,
  current_date,
  null,
  true,
  now()
from brands
where lower(brands.name) = lower('nanacha')
on conflict (campaign_key)
do update set
  brand_id = excluded.brand_id,
  name = excluded.name,
  display_names = loyalty_stamp_campaigns.display_names || excluded.display_names,
  earn_rule = excluded.earn_rule,
  stamps_required = excluded.stamps_required,
  reward_coupon_name = excluded.reward_coupon_name,
  reward_coupon_display_names = loyalty_stamp_campaigns.reward_coupon_display_names || excluded.reward_coupon_display_names,
  reward_value_amount = excluded.reward_value_amount,
  valid_until = excluded.valid_until,
  is_active = excluded.is_active,
  updated_at = now();

create table if not exists loyalty_settlement_entries (
  id uuid primary key default gen_random_uuid(),
  ledger_id uuid references loyalty_point_ledger(id) on delete cascade,
  member_id uuid references members(id) on delete set null,
  order_id uuid references store_customer_orders(id) on delete set null,
  issuing_store_id uuid references stores(id) on delete set null,
  issuing_company_id uuid references companies(id) on delete set null,
  redeeming_store_id uuid references stores(id) on delete set null,
  redeeming_company_id uuid references companies(id) on delete set null,
  settlement_type text not null,
  points integer not null default 0,
  amount integer not null default 0,
  status text not null default 'pending',
  settlement_month date not null default date_trunc('month', now())::date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_loyalty_settlement_entries_month
  on loyalty_settlement_entries(settlement_month, status);

alter table store_customer_orders add column if not exists member_id uuid references members(id) on delete set null;
create index if not exists idx_store_customer_orders_member
  on store_customer_orders(member_id, created_at desc);

create table if not exists pos_cash_sessions (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  business_date date not null,
  register_name text not null default 'POS',
  status text not null default 'open',
  opening_amount integer not null default 0,
  opening_cash_breakdown jsonb not null default '{}'::jsonb,
  opening_note text not null default '',
  expected_cash_amount integer not null default 0,
  counted_cash_amount integer,
  counted_cash_breakdown jsonb not null default '{}'::jsonb,
  difference_amount integer,
  closing_note text not null default '',
  source text not null default 'manual',
  device_id text not null default '',
  hardware_result text not null default '',
  opened_by uuid references employees(id) on delete set null,
  closed_by uuid references employees(id) on delete set null,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table pos_cash_sessions add column if not exists opening_cash_breakdown jsonb not null default '{}'::jsonb;
alter table pos_cash_sessions add column if not exists counted_cash_breakdown jsonb not null default '{}'::jsonb;

create table if not exists pos_cash_session_corrections (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  session_id uuid not null,
  business_date date not null,
  expected_cash_amount integer not null,
  previous_counted_cash_amount integer check (previous_counted_cash_amount >= 0),
  previous_counted_cash_breakdown jsonb not null default '{}'::jsonb,
  counted_cash_amount integer not null check (counted_cash_amount between 0 and 99999999),
  reason text not null check (char_length(btrim(reason)) between 1 and 500),
  created_by uuid references employees(id) on delete set null,
  created_by_name text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists pos_cash_movements (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references pos_cash_sessions(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  movement_type text not null,
  amount integer not null default 0,
  reason text not null default '',
  source text not null default 'manual',
  device_id text not null default '',
  hardware_result text not null default '',
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table store_customer_orders add column if not exists pos_cash_session_id uuid references pos_cash_sessions(id) on delete set null;

create table if not exists pos_order_corrections (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  order_id uuid not null references store_customer_orders(id) on delete cascade,
  cash_session_id uuid references pos_cash_sessions(id) on delete set null,
  business_date date not null,
  correction_type text not null,
  amount integer not null default 0,
  reason text not null default '',
  before_status text not null default '',
  before_payment_status text not null default '',
  after_status text not null default '',
  after_payment_status text not null default '',
  created_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists store_customer_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references store_customer_orders(id) on delete cascade,
  menu_catalog_item_id uuid references menu_catalog_items(id) on delete set null,
  item_name text not null,
  size_key text not null default '',
  size_label text not null default '',
  temperature text not null default '',
  sweetness text not null default '',
  ice text not null default '',
  option_key text not null default '',
  option_label text not null default '',
  topping_keys text[] not null default '{}',
  topping_labels text[] not null default '{}',
  customizations jsonb not null default '[]'::jsonb,
  quantity integer not null default 1,
  measured_quantity numeric(12, 3),
  weight_measurement jsonb not null default '{}'::jsonb,
  measured_unit text not null default '',
  measured_unit_price numeric(12, 3),
  amount integer not null default 0,
  gross_amount integer not null default 0,
  discount_amount integer not null default 0,
  coupon_discount_amount integer not null default 0,
  paid_amount integer not null default 0,
  coupon_id uuid references member_coupons(id) on delete set null,
  refund_status text not null default '',
  refunded_quantity integer not null default 0,
  refunded_amount integer not null default 0,
  refund_reason text not null default '',
  external_refund_confirmed_at timestamptz,
  refunded_at timestamptz,
  refunded_by uuid references employees(id) on delete set null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

alter table store_customer_order_items add column if not exists quantity integer not null default 1;
alter table store_customer_order_items add column if not exists customizations jsonb not null default '[]'::jsonb;
alter table store_customer_order_items add column if not exists measured_quantity numeric(12, 3);
alter table store_customer_order_items add column if not exists weight_measurement jsonb not null default '{}'::jsonb;
alter table store_customer_order_items add column if not exists measured_unit text not null default '';
alter table store_customer_order_items add column if not exists measured_unit_price numeric(12, 3);
alter table store_customer_order_items add column if not exists gross_amount integer not null default 0;
alter table store_customer_order_items add column if not exists discount_amount integer not null default 0;
alter table store_customer_order_items add column if not exists coupon_discount_amount integer not null default 0;
alter table store_customer_order_items add column if not exists paid_amount integer not null default 0;
alter table store_customer_order_items add column if not exists coupon_id uuid references member_coupons(id) on delete set null;
alter table store_customer_order_items add column if not exists refund_status text not null default '';
alter table store_customer_order_items add column if not exists refunded_quantity integer not null default 0;
alter table store_customer_order_items add column if not exists refunded_amount integer not null default 0;
alter table store_customer_order_items add column if not exists refund_reason text not null default '';
alter table store_customer_order_items add column if not exists external_refund_confirmed_at timestamptz;
alter table store_customer_order_items add column if not exists refunded_at timestamptz;
alter table store_customer_order_items add column if not exists refunded_by uuid references employees(id) on delete set null;

create table if not exists store_order_shortage_actions (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references store_customer_orders(id) on delete cascade,
  order_item_id uuid not null references store_customer_order_items(id) on delete cascade,
  target_type text not null,
  target_key text not null,
  target_name text not null,
  target_snapshot jsonb not null default '{}'::jsonb,
  action_type text not null,
  replacement_name text not null default '',
  refund_amount integer not null default 0,
  payment_refund_id text not null default '',
  payment_refund_status text not null default '',
  payment_refund_error text not null default '',
  handled_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (order_item_id, target_type, target_key)
);

create table if not exists order_production_tasks (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references store_customer_orders(id) on delete cascade,
  store_id uuid references stores(id) on delete cascade,
  brand_id uuid references brands(id) on delete set null,
  production_area text not null default 'general',
  production_area_label text not null default '制作',
  status text not null default 'new',
  print_status text not null default 'pending',
  item_summary text not null default '',
  started_at timestamptz,
  ready_at timestamptz,
  completed_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists sales_orders (
  id uuid primary key default gen_random_uuid(),
  source_order_id uuid unique,
  source_external_id text,
  brand_id uuid references brands(id) on delete set null,
  store_id uuid references stores(id) on delete set null,
  channel text not null,
  source_platform text not null,
  order_no text not null,
  pickup_code text,
  status text not null default 'pending_payment',
  payment_status text not null default 'pending',
  ordered_at timestamptz not null default now(),
  paid_at timestamptz,
  preparing_at timestamptz,
  ready_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  subtotal integer not null default 0,
  discount integer not null default 0,
  tax integer not null default 0,
  service_fee integer not null default 0,
  delivery_fee integer not null default 0,
  total integer not null default 0,
  currency text not null default 'JPY',
  payment_provider text,
  payment_reference text,
  receipt_url text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table sales_orders add column if not exists source_external_id text;

create table if not exists sales_order_items (
  id uuid primary key default gen_random_uuid(),
  sales_order_id uuid not null references sales_orders(id) on delete cascade,
  source_item_id uuid unique,
  menu_catalog_item_id uuid references menu_catalog_items(id) on delete set null,
  product_name_snapshot text not null,
  category_snapshot text,
  quantity numeric(12, 3) not null default 1,
  unit_price integer not null default 0,
  option_total integer not null default 0,
  line_total integer not null default 0,
  modifiers_json jsonb not null default '{}'::jsonb,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists sales_import_batches (
  id uuid primary key default gen_random_uuid(),
  store_id uuid references stores(id) on delete set null,
  sales_source_id uuid,
  source_platform text not null,
  import_month text not null,
  file_name text not null default '',
  raw_row_count integer not null default 0,
  imported_order_count integer not null default 0,
  skipped_row_count integer not null default 0,
  status text not null default 'completed',
  imported_by uuid references employees(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists store_sales_sources (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  source_platform text not null,
  source_label text not null,
  source_type text not null default 'delivery',
  brand_name text not null default '',
  is_enabled boolean not null default true,
  sort_order integer not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, source_platform, source_label, brand_name)
);

alter table sales_import_batches
  add column if not exists sales_source_id uuid;

create table if not exists sales_import_rows (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references sales_import_batches(id) on delete cascade,
  source_platform text not null,
  source_external_id text,
  order_no text,
  ordered_at timestamptz,
  row_index integer not null default 0,
  raw_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table menu_sources add column if not exists store_id uuid references stores(id) on delete cascade;
alter table menu_sources add column if not exists source_url text;
alter table menu_sources add column if not exists status text not null default 'active';
alter table menu_sources add column if not exists last_synced_at timestamptz;
alter table menu_categories add column if not exists external_id text;
alter table menu_categories add column if not exists display_names jsonb not null default '{}'::jsonb;
alter table menu_categories add column if not exists note_display_names jsonb not null default '{}'::jsonb;
alter table menu_categories add column if not exists product_type text not null default 'other' check (product_type in ('drink', 'food', 'other'));
alter table menu_categories add column if not exists note text not null default '';
alter table menu_categories add column if not exists is_tapioca_free boolean not null default false;
alter table menu_categories add column if not exists has_whip_by_default boolean not null default false;
alter table menu_catalog_items add column if not exists store_id uuid references stores(id) on delete cascade;
alter table menu_catalog_items add column if not exists menu_source_id uuid references menu_sources(id) on delete set null;
alter table menu_catalog_items add column if not exists external_id text;
alter table menu_catalog_items add column if not exists item_kind text not null default 'fixed_product';
alter table menu_catalog_items add column if not exists category text;
alter table menu_catalog_items add column if not exists description text;
alter table menu_catalog_items add column if not exists description_display_names jsonb not null default '{}'::jsonb;
alter table menu_catalog_items add column if not exists image_url text;
alter table menu_catalog_items add column if not exists base_price numeric(12, 2);
alter table menu_catalog_items add column if not exists variable_schema jsonb not null default '{}'::jsonb;
alter table menu_catalog_items add column if not exists sort_order integer not null default 100;
alter table menu_catalog_items add column if not exists is_active boolean not null default true;
alter table menu_option_groups add column if not exists affects_procedure boolean not null default true;
alter table menu_option_groups add column if not exists rule_json jsonb not null default '{}'::jsonb;
alter table menu_options add column if not exists affects_procedure boolean not null default true;

alter table procedure_books add column if not exists procedure_type text not null default 'product';
alter table procedure_books add column if not exists menu_catalog_item_id uuid references menu_catalog_items(id) on delete set null;

create table if not exists procedure_book_stores (
  procedure_book_id uuid not null references procedure_books(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  primary key (procedure_book_id, store_id)
);

create table if not exists procedure_steps (
  id uuid primary key default gen_random_uuid(),
  procedure_book_id uuid not null references procedure_books(id) on delete cascade,
  sort_order integer not null default 0,
  title text not null,
  instruction text not null default '',
  caution text,
  estimated_minutes integer,
  media_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table procedure_steps add column if not exists caution text;
alter table procedure_steps add column if not exists estimated_minutes integer;
alter table procedure_steps add column if not exists media_url text;

create table if not exists procedure_step_products (
  id uuid primary key default gen_random_uuid(),
  procedure_step_id uuid not null references procedure_steps(id) on delete cascade,
  product_id uuid not null references products(id) on delete restrict,
  quantity numeric(12, 3),
  unit text,
  note text,
  sort_order integer not null default 0
);

create table if not exists procedure_action_types (
  id uuid primary key default gen_random_uuid(),
  action_key text not null unique,
  label text not null,
  field_config jsonb not null default '{}'::jsonb,
  sentence_template text not null default '',
  is_active boolean not null default true,
  sort_order integer not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists procedure_locations (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  category text,
  note text,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists procedure_equipment (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  category text,
  note text,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists procedure_containers (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  category text,
  note text,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists procedure_materials (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  material_type text not null default 'utility',
  category text,
  subcategory text,
  unit text,
  note text,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  updated_at timestamptz not null default now()
);

alter table procedure_materials add column if not exists material_type text not null default 'utility';
alter table procedure_materials add column if not exists category text;
alter table procedure_materials add column if not exists subcategory text;
alter table procedure_materials add column if not exists unit text;
alter table procedure_materials add column if not exists note text;
alter table procedure_materials add column if not exists is_active boolean not null default true;
alter table procedure_materials add column if not exists sort_order integer not null default 0;
alter table procedure_materials add column if not exists updated_at timestamptz not null default now();

create table if not exists procedure_variants (
  id uuid primary key default gen_random_uuid(),
  procedure_book_id uuid not null references procedure_books(id) on delete cascade,
  variant_type text not null,
  name text not null,
  condition_json jsonb not null default '{}'::jsonb,
  sort_order integer not null default 0,
  unique (procedure_book_id, variant_type)
);

alter table procedure_variants add column if not exists condition_json jsonb not null default '{}'::jsonb;

create table if not exists procedure_step_actions (
  id uuid primary key default gen_random_uuid(),
  procedure_step_id uuid not null references procedure_steps(id) on delete cascade,
  procedure_variant_id uuid references procedure_variants(id) on delete cascade,
  action_type_id uuid references procedure_action_types(id) on delete set null,
  product_id uuid references products(id) on delete restrict,
  material_id uuid references procedure_materials(id) on delete restrict,
  equipment_product_id uuid references products(id) on delete restrict,
  container_product_id uuid references products(id) on delete restrict,
  location_id uuid references procedure_locations(id) on delete set null,
  equipment_id uuid references procedure_equipment(id) on delete set null,
  container_id uuid references procedure_containers(id) on delete set null,
  quantity numeric(12, 3),
  unit text,
  target_text text,
  standard_text text,
  condition_json jsonb not null default '{}'::jsonb,
  note text,
  sort_order integer not null default 0
);

alter table procedure_step_actions add column if not exists material_id uuid references procedure_materials(id) on delete restrict;
alter table procedure_step_actions add column if not exists equipment_product_id uuid references products(id) on delete restrict;
alter table procedure_step_actions add column if not exists container_product_id uuid references products(id) on delete restrict;
alter table procedure_step_actions add column if not exists condition_json jsonb not null default '{}'::jsonb;

insert into procedure_materials (name, material_type, category, subcategory, unit, note, sort_order)
values
  ('氷', 'utility', '手順書素材', '水・氷', 'g', '発注商品ではなく、店舗内で使用する素材。', 10),
  ('冷水', 'utility', '手順書素材', '水・氷', 'ml', '発注商品ではなく、店舗内で使用する素材。', 20),
  ('お湯', 'utility', '手順書素材', '水・氷', 'ml', '発注商品ではなく、店舗内で使用する素材。', 30),
  ('抽出済み茶', 'intermediate', '中間製品', '茶湯', 'ml', '茶葉などの発注商品から作る中間製品。', 40)
on conflict (name)
do update set
  material_type = excluded.material_type,
  category = excluded.category,
  subcategory = excluded.subcategory,
  unit = excluded.unit,
  note = excluded.note,
  sort_order = excluded.sort_order,
  updated_at = now();

insert into procedure_action_types (action_key, label, sentence_template, sort_order)
values
  ('take', '取り出す', '{location}から{product}{quantity}{unit}を取り出す', 10),
  ('measure', '計量', '{product}を{quantity}{unit}計量する', 20),
  ('add', '入れる', '{container}に{product}{quantity}{unit}を入れる', 30),
  ('mix', '混ぜる', '{equipment}で{target}まで混ぜる', 40),
  ('heat', '加熱', '{equipment}で{target}まで加熱する', 50),
  ('check', '確認', '{standard}を確認する', 60),
  ('wash', '洗浄', '{equipment}を洗浄する', 70),
  ('cut', 'カット', '{product}を{target}にカットする', 80),
  ('discard', '廃棄', '{product}{quantity}{unit}を廃棄する', 90),
  ('serve', '提供', '{container}で提供する', 100)
on conflict (action_key)
do update set
  label = excluded.label,
  sentence_template = excluded.sentence_template,
  sort_order = excluded.sort_order;

insert into procedure_locations (name, category, sort_order)
values
  ('冷蔵庫', '保管', 10),
  ('冷凍庫', '保管', 20),
  ('常温棚', '保管', 30),
  ('調理台', '作業場', 40),
  ('ドリンクバー', '作業場', 50),
  ('展示ケース', '売場', 60)
on conflict (name) do nothing;

insert into procedure_equipment (name, category, sort_order)
values
  ('電子秤', '計量', 10),
  ('計量カップ', '計量', 20),
  ('鍋', '加熱', 30),
  ('ゆでざる', '加熱', 40),
  ('シェーカー', 'ドリンク', 50),
  ('シーラー', '包装', 60),
  ('レードル', '調理', 70)
on conflict (name) do nothing;

insert into procedure_containers (name, category, sort_order)
values
  ('店内用ボウル', '店内', 10),
  ('テイクアウト容器', 'テイクアウト', 20),
  ('Mカップ', 'ドリンク', 30),
  ('Lカップ', 'ドリンク', 40),
  ('シェーカー', 'ドリンク', 50),
  ('テイクアウト袋', 'テイクアウト', 60)
on conflict (name) do nothing;

insert into procedure_books (
  title,
  category,
  procedure_type,
  summary,
  status,
  published_at,
  updated_at
)
select
  '社員入社手続きチェックリスト',
  '人事手続き',
  'hr_onboarding',
  '入社前の条件確認、本人情報・必要書類の回収、社会保険・雇用保険・税務、Foundr1 OS設定、初回勤務準備までを確認します。',
  'published',
  now(),
  now()
where not exists (
  select 1
  from procedure_books
  where title = '社員入社手続きチェックリスト'
    and category = '人事手続き'
);

update procedure_books
set
  procedure_type = 'hr_onboarding',
  summary = '入社前の条件確認、本人情報・必要書類の回収、社会保険・雇用保険・税務、Foundr1 OS設定、初回勤務準備までを確認します。',
  status = 'published',
  published_at = coalesce(published_at, now()),
  updated_at = now()
where title = '社員入社手続きチェックリスト'
  and category = '人事手続き';

delete from procedure_steps
where procedure_book_id in (
  select id
  from procedure_books
  where title = '社員入社手続きチェックリスト'
    and category = '人事手続き'
);

insert into procedure_steps (procedure_book_id, sort_order, title, instruction, caution, estimated_minutes, updated_at)
with book as (
  select id
  from procedure_books
  where title = '社員入社手続きチェックリスト'
    and category = '人事手続き'
  order by created_at
  limit 1
),
steps(sort_order, title, instruction, caution, estimated_minutes) as (
  values
    (
      10,
      '採用条件と勤務区分を確定する',
      '雇用形態、所属店舗、入社日、勤務時間、時給または月給、交通費、雇用保険・社会保険の加入見込み、給与対象区分を確定する。Foundr1 OSのスタッフ管理で同じ内容を登録できる状態にする。',
      '労働条件通知書または雇用契約書で、勤務場所・業務内容・契約期間・更新有無・賃金・締日支払日・休日・退職事項を本人に明示する。',
      20
    ),
    (
      20,
      '本人情報と必要書類を回収する',
      '氏名、フリガナ、生年月日、住所、連絡先、緊急連絡先、給与振込口座、マイナンバー取扱対象情報、雇用保険被保険者番号、基礎年金番号またはマイナンバー、扶養情報を回収する。中途入社で同年に前職給与がある場合は前職の給与所得の源泉徴収票も回収する。',
      '個人番号、在留カード、本人確認書類はアクセス権限と保管場所を限定する。Foundr1 OSには必要最小限の業務情報だけを入力する。',
      30
    ),
    (
      30,
      '外国籍スタッフの就労可否を確認する',
      '外国籍の場合は在留カード、在留資格、在留期間、資格外活動許可、在留カード番号を確認し、仕事内容・勤務時間が在留資格の範囲内か確認する。',
      '在留資格が外交・公用または特別永住者を除き、外国人雇用状況の届出が必要。雇用保険対象者は雇用保険資格取得届の期限と同じ翌月10日まで、雇用保険対象外は原則翌月末までに対応する。',
      15
    ),
    (
      40,
      '税務・給与控除の初期設定をする',
      '給与所得者の扶養控除等申告書を回収し、所得税区分、扶養人数、住民税の普通徴収・特別徴収切替の要否、交通費、給与締日支払日を確認する。Foundr1 OSのスタッフ管理とタイムカード給与設定に反映する。',
      '扶養控除等申告書がない場合は源泉徴収税額表の乙欄扱いになるため、初回給与前に未回収を残さない。',
      20
    ),
    (
      50,
      '社会保険の資格取得を判定・届出する',
      '健康保険・厚生年金の加入対象か判定し、対象者は健康保険・厚生年金保険被保険者資格取得届を作成する。扶養家族がいる場合は被扶養者異動届も確認する。',
      '提出期限は事実発生から5日以内。短時間労働者の加入要件、複数事業所勤務、70歳以上被用者、同月得喪に注意する。',
      25
    ),
    (
      60,
      '雇用保険の資格取得を判定・届出する',
      '雇用保険の加入対象か判定し、対象者は雇用保険被保険者資格取得届をハローワークへ提出する。賃金台帳、労働者名簿、出勤簿、雇用契約書など確認資料をそろえる。',
      '提出期限は被保険者となった日の属する月の翌月10日まで。外国籍スタッフで雇用保険対象者の場合は外国人雇用状況届出もこの届出に含めて確認する。',
      25
    ),
    (
      70,
      'Foundr1 OSアカウントと権限を設定する',
      'スタッフ管理で従業員を作成し、役割、所属店舗、勤務店舗、社員番号、入社日、給与対象区分、雇用形態、時給または月給、保険・税設定を登録する。初回パスワード変更とプライバシー同意が必要な場合は有効にする。',
      '加盟店オーナー・店長は担当店舗の通常スタッフと店舗Padだけを作成し、本部権限を付与しない。',
      20
    ),
    (
      80,
      '初回勤務前の受け入れ準備を完了する',
      '制服、名札、衛生ルール、勤怠打刻、POS権限、Lark連絡先、研修手順書、初回シフト、緊急時連絡ルートを確認する。初回勤務後に打刻・給与設定・勤務店舗が正しく反映されているか確認する。',
      '飲食店では食品衛生、アレルゲン、現金・個人情報・会員情報の取扱いを初回勤務前に説明する。',
      20
    )
)
select book.id, steps.sort_order, steps.title, steps.instruction, steps.caution, steps.estimated_minutes, now()
from book
cross join steps;

insert into procedure_books (
  title,
  category,
  procedure_type,
  summary,
  status,
  published_at,
  updated_at
)
select
  '社員退社手続きチェックリスト',
  '人事手続き',
  'hr_offboarding',
  '退職日確定、最終勤務・貸与物回収、社会保険・雇用保険・税務、Foundr1 OS停止、最終給与までを確認します。',
  'published',
  now(),
  now()
where not exists (
  select 1
  from procedure_books
  where title = '社員退社手続きチェックリスト'
    and category = '人事手続き'
);

update procedure_books
set
  procedure_type = 'hr_offboarding',
  summary = '退職日確定、最終勤務・貸与物回収、社会保険・雇用保険・税務、Foundr1 OS停止、最終給与までを確認します。',
  status = 'published',
  published_at = coalesce(published_at, now()),
  updated_at = now()
where title = '社員退社手続きチェックリスト'
  and category = '人事手続き';

delete from procedure_steps
where procedure_book_id in (
  select id
  from procedure_books
  where title = '社員退社手続きチェックリスト'
    and category = '人事手続き'
);

insert into procedure_steps (procedure_book_id, sort_order, title, instruction, caution, estimated_minutes, updated_at)
with book as (
  select id
  from procedure_books
  where title = '社員退社手続きチェックリスト'
    and category = '人事手続き'
  order by created_at
  limit 1
),
steps(sort_order, title, instruction, caution, estimated_minutes) as (
  values
    (
      10,
      '退職日と退職理由を確定する',
      '本人の退職申出、合意退職、契約満了、解雇などの区分を確認し、最終出勤日、退職日、有給残、貸与物、最終給与対象期間を確定する。Foundr1 OSのスタッフ管理に退職予定日と理由を記録する。',
      '雇用保険の離職理由に影響するため、退職願、契約満了通知、解雇予告通知など根拠資料を保管する。',
      20
    ),
    (
      20,
      '最終勤務・勤怠・給与データを締める',
      '最終出勤日の打刻、シフト、休憩、有給、控除、交通費、立替精算、未返却品を確認する。タイムカードと給与設定の退職日、給与対象区分、勤務店舗を更新する。',
      '退職日以降のシフト投入、打刻、POS担当者選択、発注・購入操作が残らないよう確認する。',
      25
    ),
    (
      30,
      '貸与物とアクセス権限を回収・停止する',
      '制服、名札、鍵、ICカード、店舗Pad、マニュアル、Larkグループ、メール、POS、決済端末、Foundr1 OSアカウントを確認し、最終勤務後に不要な権限を停止する。',
      '退職前に必要な引き継ぎと連絡先変更を済ませ、個人情報・会員情報・売上情報へ退職者がアクセスできない状態にする。',
      20
    ),
    (
      40,
      '社会保険の資格喪失を届出する',
      '健康保険・厚生年金の対象者は健康保険・厚生年金保険被保険者資格喪失届を作成し、資格確認書など交付物がある場合は回収する。退職による資格喪失日は退職日の翌日として確認する。',
      '提出期限は事実発生から5日以内。退職日が3月31日の場合、資格喪失日は4月1日になる。',
      25
    ),
    (
      50,
      '雇用保険の資格喪失と離職票要否を処理する',
      '雇用保険対象者は雇用保険被保険者資格喪失届を提出する。本人が離職票を希望する、または不要申出がない場合は雇用保険被保険者離職証明書も作成し、賃金台帳、労働者名簿、出勤簿、退職理由確認資料をそろえる。',
      '提出期限は被保険者でなくなった事実があった日の翌日から10日以内。離職票不要としても、後日本人から請求があれば作成・交付が必要。',
      30
    ),
    (
      60,
      '外国籍スタッフの離職届出を確認する',
      '外国籍の場合は在留資格、在留期間、在留カード番号を確認し、外国人雇用状況の離職届出を行う。雇用保険対象者は資格喪失届の届出内容で対応し、対象外の場合は様式第3号または外国人雇用状況届出システムで処理する。',
      '雇用保険対象者は喪失届と同じ翌日から10日以内、雇用保険対象外は原則翌月末までに対応する。',
      15
    ),
    (
      70,
      '税務・住民税・退職書類を交付する',
      '給与所得の源泉徴収票、退職証明書の要否、住民税の特別徴収継続・普通徴収切替、退職所得がある場合の退職所得申告書と退職所得源泉徴収票を確認する。',
      '給与所得の源泉徴収票は退職者本人に交付する。転職先の年末調整や本人の確定申告で必要になるため、最終給与後に遅れないようにする。',
      25
    ),
    (
      80,
      '最終確認と履歴保存を完了する',
      'Foundr1 OSのスタッフ状態を退職済みまたは停止にし、退職日、退職理由、保険・雇用保険・税務届出の完了日、貸与物回収、最終給与、書類交付を記録する。',
      '労働者名簿、賃金台帳、出勤簿、雇用契約書、各種申告書は法定保存期間と社内ルールに従って保管する。',
      20
    )
)
select book.id, steps.sort_order, steps.title, steps.instruction, steps.caution, steps.estimated_minutes, now()
from book
cross join steps;

create index if not exists idx_purchase_orders_store_status on purchase_orders(store_id, status);
create index if not exists idx_purchase_orders_deadline on purchase_orders(deadline_at);
create index if not exists idx_procurement_staff_unavailable_slots_staff_date on procurement_staff_unavailable_slots(employee_id, unavailable_date);
create index if not exists idx_purchase_order_supplier_fulfillments_order on purchase_order_supplier_fulfillments(purchase_order_id);
create index if not exists idx_delivery_batches_order_status on delivery_batches(purchase_order_id, status);
create index if not exists idx_purchase_exceptions_status on purchase_exceptions(status);
create index if not exists idx_price_records_product_recorded on price_records(product_id, recorded_at desc);
create index if not exists idx_os_notifications_recipient_read on os_notifications(recipient_employee_id, read_at, created_at desc);
create index if not exists idx_employee_scopes_employee_type_store
  on employee_scopes(employee_id, scope_type, store_id);
create index if not exists idx_employee_scopes_store_type_employee
  on employee_scopes(store_id, scope_type, employee_id)
  where store_id is not null;
create index if not exists idx_purchase_actuals_item_recorded
  on purchase_actuals(purchase_order_item_id, recorded_at desc);
create index if not exists idx_purchase_actuals_supplier_recorded
  on purchase_actuals(supplier_id, recorded_at desc)
  where supplier_id is not null;
create index if not exists idx_product_supplier_options_active_supplier
  on product_supplier_options(supplier_id, product_id)
  where is_active = true;
create index if not exists idx_external_service_usage_events_metric_recorded
  on external_service_usage_events(service_key, metric_key, recorded_at desc);
create index if not exists idx_external_service_alert_events_period
  on external_service_alert_events(period_key, alert_level, created_at desc);
create index if not exists idx_web_push_subscriptions_employee on web_push_subscriptions(employee_id, revoked_at, updated_at desc);
create index if not exists idx_timecard_punches_employee_punched on timecard_punches(employee_id, punched_at desc);
create index if not exists idx_timecard_punches_store_punched on timecard_punches(store_id, punched_at desc);
create index if not exists idx_timecard_shifts_store_date on timecard_shifts(store_id, work_date);
create index if not exists idx_timecard_shifts_employee_store_date on timecard_shifts(employee_id, store_id, work_date);
alter table timecard_shifts drop constraint if exists timecard_shifts_employee_id_store_id_work_date_key;
create index if not exists idx_timecard_shift_requests_store_date on timecard_shift_requests(store_id, work_date, created_at desc);
create index if not exists idx_timecard_shift_requests_employee on timecard_shift_requests(employee_id, created_at desc);
create index if not exists idx_timecard_shift_request_candidates_request on timecard_shift_request_candidates(request_id, created_at desc);
create index if not exists idx_timecard_employee_settings_employee on timecard_employee_settings(employee_id, valid_from desc);
create index if not exists idx_timecard_workload_settings_store on timecard_workload_settings(store_id);
create index if not exists idx_procedure_books_status_updated on procedure_books(status, updated_at desc);
create index if not exists idx_procedure_books_brand on procedure_books(brand_id);
create index if not exists idx_menu_sources_brand on menu_sources(brand_id, status);
create index if not exists idx_store_tables_store on store_tables(store_id, status, sort_order);

create table if not exists store_floor_layouts (
  store_id uuid primary key references stores(id) on delete cascade,
  layout_key text not null default 'default',
  background_path text not null default '',
  canvas_width integer not null default 800,
  canvas_height integer not null default 1200,
  layout_data jsonb not null default '{}'::jsonb,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists store_dining_sessions (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  table_group_label text not null,
  status text not null default 'selecting',
  party_size integer not null default 1,
  order_id uuid references store_customer_orders(id) on delete set null,
  assigned_by uuid references employees(id) on delete set null,
  assigned_at timestamptz not null default now(),
  paid_at timestamptz,
  served_at timestamptz,
  vacated_at timestamptz,
  cleaned_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint store_dining_sessions_status_check
    check (status in ('selecting', 'cooking', 'dining', 'cleaning', 'completed')),
  constraint store_dining_sessions_party_size_check check (party_size between 1 and 20)
);
alter table store_dining_sessions add column if not exists order_status text not null default 'selecting';
alter table store_dining_sessions add column if not exists dine_in_entitled boolean not null default false;
alter table store_dining_sessions add column if not exists dine_in_entitlement_confirmed boolean not null default false;
alter table store_dining_sessions drop constraint if exists store_dining_sessions_status_check;
update store_dining_sessions
set
  order_status = case when status = 'cooking' then 'cooking' when status = 'selecting' then 'selecting' else 'idle' end,
  status = case when status in ('selecting', 'cooking') then 'seated' else status end;
alter table store_dining_sessions add constraint store_dining_sessions_status_check
  check (status in ('seated', 'dining', 'cleaning', 'completed'));
alter table store_dining_sessions drop constraint if exists store_dining_sessions_order_status_check;
alter table store_dining_sessions add constraint store_dining_sessions_order_status_check
  check (order_status in ('selecting', 'cooking', 'idle'));

create table if not exists store_dining_session_tables (
  session_id uuid not null references store_dining_sessions(id) on delete cascade,
  table_id uuid not null references store_tables(id) on delete cascade,
  assigned_at timestamptz not null default now(),
  released_at timestamptz,
  primary key (session_id, table_id)
);

create table if not exists store_dining_session_orders (
  session_id uuid not null references store_dining_sessions(id) on delete cascade,
  order_id uuid not null unique references store_customer_orders(id) on delete cascade,
  linked_at timestamptz not null default now(),
  primary key (session_id, order_id)
);
alter table store_dining_session_tables add column if not exists seat_key text not null default 'TABLE';

drop index if exists store_dining_session_tables_active_table_idx;
create unique index if not exists store_dining_session_tables_active_seat_idx
  on store_dining_session_tables(table_id, seat_key)
  where released_at is null;
create index if not exists store_dining_sessions_store_status_idx
  on store_dining_sessions(store_id, status, updated_at desc);
create index if not exists store_dining_session_orders_session_idx
  on store_dining_session_orders(session_id, linked_at);

insert into store_tables (
  store_id, label, display_name, area_name, seat_count, status,
  table_ordering_enabled, sort_order, metadata, updated_at
)
select
  stores.id,
  seat.label,
  seat.display_name,
  seat.area_name,
  seat.seat_count,
  'active',
  true,
  seat.sort_order,
  jsonb_build_object('seatManagementKind', seat.kind),
  now()
from stores
cross join (values
  ('A', 'Aテーブル', 'テーブル席', 2, 10, 'table'),
  ('B', 'Bテーブル', 'テーブル席', 2, 20, 'table'),
  ('C1', 'C1', 'カウンター', 1, 101, 'counter'),
  ('C2', 'C2', 'カウンター', 1, 102, 'counter'),
  ('C3', 'C3', 'カウンター', 1, 103, 'counter'),
  ('C4', 'C4', 'カウンター', 1, 104, 'counter'),
  ('C5', 'C5', 'カウンター', 1, 105, 'counter'),
  ('C6', 'C6', 'カウンター', 1, 106, 'counter'),
  ('C7', 'C7', 'カウンター', 1, 107, 'counter'),
  ('C8', 'C8', 'カウンター', 1, 108, 'counter')
) as seat(label, display_name, area_name, seat_count, sort_order, kind)
where stores.name = '桜並木店'
on conflict (store_id, label) do update set
  display_name = excluded.display_name,
  area_name = excluded.area_name,
  seat_count = excluded.seat_count,
  status = 'active',
  table_ordering_enabled = true,
  sort_order = excluded.sort_order,
  metadata = store_tables.metadata || excluded.metadata,
  updated_at = now();

insert into store_floor_layouts (
  store_id, layout_key, background_path, canvas_width, canvas_height, layout_data, updated_at
)
select
  stores.id,
  'maamaa-sakuranamiki-v1',
  '/store/maamaa-floor-background.svg',
  800,
  1200,
  '{"tables":[{"label":"A","x":513,"y":387},{"label":"B","x":619,"y":387}],"counterSeats":[{"label":"C8","x":235,"y":288},{"label":"C7","x":235,"y":386},{"label":"C6","x":235,"y":484},{"label":"C5","x":235,"y":582},{"label":"C4","x":235,"y":680},{"label":"C3","x":235,"y":778},{"label":"C2","x":235,"y":876},{"label":"C1","x":235,"y":974}]}'::jsonb,
  now()
from stores
where stores.name = '桜並木店'
on conflict (store_id) do update set
  layout_key = excluded.layout_key,
  background_path = excluded.background_path,
  canvas_width = excluded.canvas_width,
  canvas_height = excluded.canvas_height,
  layout_data = excluded.layout_data,
  updated_at = now();
create index if not exists idx_store_tables_token on store_tables(qr_token);
create index if not exists idx_menu_categories_brand_store on menu_categories(brand_id, store_id, sort_order);
create unique index if not exists idx_menu_categories_external_id_unique_scope
  on menu_categories (
    brand_id,
    coalesce(store_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(external_id)
  )
  where nullif(btrim(external_id), '') is not null;
create unique index if not exists idx_menu_categories_name_unique_scope
  on menu_categories (
    brand_id,
    coalesce(store_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(name)
  )
  where nullif(btrim(name), '') is not null;
create index if not exists idx_menu_catalog_items_brand_store on menu_catalog_items(brand_id, store_id, is_active);
create index if not exists idx_menu_option_groups_item on menu_option_groups(menu_catalog_item_id, sort_order);
create index if not exists idx_menu_options_group on menu_options(option_group_id, sort_order);
create index if not exists idx_menu_catalog_item_option_groups_item
  on menu_catalog_item_option_groups(menu_catalog_item_id, sort_order);
create index if not exists idx_menu_catalog_item_option_groups_group
  on menu_catalog_item_option_groups(option_group_id, menu_catalog_item_id);
create index if not exists idx_menu_store_settings_brand_store on menu_store_settings(brand_id, store_id);
create index if not exists idx_menu_option_store_settings_brand_store on menu_option_store_settings(brand_id, store_id);
create index if not exists idx_menu_store_settings_low_stock on menu_store_settings(store_id, stock_status) where stock_status = 'low_stock';
create index if not exists idx_menu_option_store_settings_low_stock on menu_option_store_settings(store_id, stock_status) where stock_status = 'low_stock';
create index if not exists idx_menu_platform_availability_target on menu_platform_availability_settings(store_id, target_kind, target_id);
create index if not exists idx_menu_inventory_blocks_target on menu_inventory_availability_blocks(store_id, target_kind, target_id);
create index if not exists idx_menu_inventory_blocks_key on menu_inventory_availability_blocks(store_id, inventory_key);
create index if not exists idx_menu_availability_links_source on menu_availability_links(brand_id, source_kind, source_id);
create index if not exists idx_menu_external_platforms_brand_store on menu_external_platforms(brand_id, store_id, is_active);
create unique index if not exists idx_menu_external_platforms_unique_scope
  on menu_external_platforms (
    brand_id,
    coalesce(store_id, '00000000-0000-0000-0000-000000000000'::uuid),
    platform_key
  );
create index if not exists idx_menu_change_sync_tasks_brand_status on menu_change_sync_tasks(brand_id, status, created_at desc);
create index if not exists idx_menu_publish_batches_brand_created on menu_publish_batches(brand_id, created_at desc);
create index if not exists idx_menu_platform_target_settings_target on menu_platform_target_settings(brand_id, target_type, target_id);
create index if not exists idx_menu_platform_object_mappings_target on menu_platform_object_mappings(brand_id, target_type, target_id);
create index if not exists idx_menu_platform_snapshots_latest on menu_platform_snapshots(external_platform_id, snapshot_type, captured_at desc);
create index if not exists idx_menu_platform_import_candidates_status on menu_platform_import_candidates(brand_id, status, last_seen_at desc);
create index if not exists idx_menu_change_sync_tasks_batch on menu_change_sync_tasks(publish_batch_id, status, created_at);
create unique index if not exists idx_menu_change_sync_tasks_pending_unique
  on menu_change_sync_tasks (
    external_platform_id,
    target_type,
    coalesce(target_id, '00000000-0000-0000-0000-000000000000'::uuid),
    change_kind
  )
  where status = 'pending';
create index if not exists idx_stores_external_id on stores(external_id);
create index if not exists idx_stores_company_id on stores(company_id);
create index if not exists idx_store_customer_orders_store_status on store_customer_orders(store_id, status, created_at desc);
create unique index if not exists idx_store_customer_orders_offline_client_order
  on store_customer_orders(offline_client_order_id)
  where offline_client_order_id is not null;
create index if not exists idx_store_customer_orders_pickup on store_customer_orders(pickup_code, pickup_date);
create index if not exists idx_store_order_alert_events_due
  on store_order_alert_events(status, due_at);
create unique index if not exists idx_os_notifications_recipient_source
  on os_notifications(recipient_employee_id, source_key)
  where source_key <> '';
create index if not exists idx_store_customer_orders_square_order on store_customer_orders(square_order_id);
create unique index if not exists idx_store_customer_orders_source_external
  on store_customer_orders(order_source, source_external_id)
  where source_external_id is not null;
create index if not exists idx_store_customer_orders_payment_account on store_customer_orders(payment_account_id, created_at desc);
create index if not exists idx_store_customer_orders_payment_session on store_customer_orders(payment_provider, payment_session_id);
create index if not exists idx_store_customer_orders_payment_id on store_customer_orders(payment_provider, payment_id);
create index if not exists idx_store_customer_orders_pos_cash_session on store_customer_orders(pos_cash_session_id, created_at desc);
create index if not exists idx_store_customer_order_items_order on store_customer_order_items(order_id, sort_order);
create index if not exists idx_store_order_shortage_actions_order on store_order_shortage_actions(order_id, created_at desc);
create index if not exists idx_order_production_tasks_order on order_production_tasks(order_id, production_area);
create unique index if not exists idx_order_production_tasks_unique_area on order_production_tasks(order_id, production_area, production_area_label);
create index if not exists idx_order_production_tasks_store_status on order_production_tasks(store_id, status, created_at desc);

update order_production_tasks
set production_area_label = 'ドリンク'
where production_area = 'drink'
  and production_area_label = '奶茶';

update order_production_tasks
set production_area = 'cooking',
  production_area_label = '調理'
where production_area = 'malatang'
  and production_area_label = '麻辣烫';
create index if not exists idx_pos_cash_sessions_store_date on pos_cash_sessions(store_id, business_date desc, status);
create unique index if not exists idx_pos_cash_sessions_one_open_per_store
  on pos_cash_sessions(store_id)
  where status = 'open';
create index if not exists idx_pos_cash_movements_session on pos_cash_movements(session_id, created_at desc);
create index if not exists idx_pos_cash_session_corrections_store_date on pos_cash_session_corrections(store_id, business_date, created_at desc);
create index if not exists idx_pos_cash_session_corrections_session on pos_cash_session_corrections(session_id, created_at desc);
create index if not exists idx_pos_order_corrections_store_date on pos_order_corrections(store_id, business_date, created_at desc);
create index if not exists idx_pos_order_corrections_order on pos_order_corrections(order_id, created_at desc);
create index if not exists idx_sales_orders_store_channel_paid on sales_orders(store_id, channel, paid_at desc);
create index if not exists idx_sales_orders_ordered_at on sales_orders(ordered_at desc);
create index if not exists idx_sales_orders_channel_status on sales_orders(channel, status);
create unique index if not exists idx_sales_orders_source_external
  on sales_orders(source_platform, source_external_id)
  where source_external_id is not null;
create index if not exists idx_sales_order_items_order on sales_order_items(sales_order_id, sort_order);
create index if not exists idx_sales_import_batches_store_month
  on sales_import_batches(store_id, source_platform, import_month, created_at desc);
create index if not exists idx_sales_import_batches_source_month
  on sales_import_batches(store_id, sales_source_id, import_month, created_at desc);

create table if not exists local_bridge_events (
  id uuid primary key default gen_random_uuid(),
  client_event_id text,
  platform text not null default 'uber_eats',
  kind text not null,
  package_name text not null default '',
  device_name text not null default '',
  store_external_id text not null default '',
  payload jsonb not null default '{}'::jsonb,
  parse_status text not null default 'raw',
  parse_error text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists local_bridge_devices (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  platform text not null default 'uber_eats',
  device_name text not null,
  token_hash text not null unique,
  is_enabled boolean not null default true,
  last_seen_at timestamptz,
  health_status jsonb not null default '{}'::jsonb,
  last_status_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists local_bridge_commands (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  platform text not null default 'uber_eats',
  command_type text not null,
  idempotency_key text not null unique,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending',
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  claimed_by_device_id uuid references local_bridge_devices(id) on delete set null,
  claimed_at timestamptz,
  claim_expires_at timestamptz,
  completed_at timestamptz,
  result jsonb not null default '{}'::jsonb,
  last_error text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table local_bridge_events add column if not exists client_event_id text;
alter table local_bridge_devices add column if not exists health_status jsonb not null default '{}'::jsonb;
alter table local_bridge_devices add column if not exists last_status_at timestamptz;

create index if not exists idx_local_bridge_events_platform_created
  on local_bridge_events(platform, created_at desc);

create index if not exists idx_local_bridge_events_store_created
  on local_bridge_events(store_external_id, created_at desc);
create unique index if not exists idx_local_bridge_events_client_event
  on local_bridge_events(client_event_id);
create index if not exists idx_local_bridge_devices_store
  on local_bridge_devices(store_id, platform, is_enabled);
create index if not exists idx_local_bridge_commands_pending
  on local_bridge_commands(store_id, platform, status, available_at, created_at);
create index if not exists idx_sales_import_rows_batch
  on sales_import_rows(batch_id, row_index);

create table if not exists competitor_menu_sources (
  id uuid primary key default gen_random_uuid(),
  competitor_name text not null,
  source_name text not null default '',
  source_url text not null unique,
  source_type text not null default 'website',
  is_active boolean not null default true,
  created_by uuid references employees(id) on delete set null,
  last_scanned_at timestamptz,
  last_success_at timestamptz,
  last_rating numeric(4, 2),
  last_review_count_label text not null default '',
  last_promotions jsonb,
  last_store_status jsonb not null default '{}'::jsonb,
  last_error text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (source_type in ('website', 'uber_eats', 'delivery_platform', 'json'))
);

alter table competitor_menu_sources add column if not exists last_rating numeric(4, 2);
alter table competitor_menu_sources add column if not exists last_review_count_label text not null default '';
alter table competitor_menu_sources add column if not exists last_promotions jsonb;
alter table competitor_menu_sources add column if not exists last_store_status jsonb not null default '{}'::jsonb;

create table if not exists competitor_menu_scan_runs (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references competitor_menu_sources(id) on delete cascade,
  trigger_type text not null default 'scheduled',
  status text not null default 'running',
  item_count integer not null default 0,
  new_item_count integer not null default 0,
  change_count integer not null default 0,
  error_detail text not null default '',
  store_status jsonb not null default '{}'::jsonb,
  promotion_observation_status text not null default 'unknown',
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  check (trigger_type in ('scheduled', 'manual', 'system')),
  check (status in ('running', 'succeeded', 'failed'))
);

alter table competitor_menu_scan_runs add column if not exists store_status jsonb not null default '{}'::jsonb;
alter table competitor_menu_scan_runs add column if not exists promotion_observation_status text not null default 'unknown';

create table if not exists competitor_menu_snapshots (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references competitor_menu_sources(id) on delete cascade,
  scan_run_id uuid references competitor_menu_scan_runs(id) on delete set null,
  content_hash text not null,
  item_count integer not null default 0,
  payload jsonb not null default '[]'::jsonb,
  captured_at timestamptz not null default now(),
  unique (source_id, content_hash)
);

create table if not exists competitor_menu_items (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references competitor_menu_sources(id) on delete cascade,
  external_key text not null,
  name text not null,
  normalized_name text not null,
  category text not null default '',
  description text not null default '',
  price numeric(12, 2),
  currency text not null default 'JPY',
  item_url text not null default '',
  image_url text not null default '',
  is_available boolean not null default true,
  raw_payload jsonb not null default '{}'::jsonb,
  is_present boolean not null default true,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  missing_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (source_id, external_key)
);

create table if not exists competitor_menu_changes (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references competitor_menu_sources(id) on delete cascade,
  item_id uuid references competitor_menu_items(id) on delete set null,
  change_type text not null,
  title text not null,
  summary text not null default '',
  previous_value jsonb not null default '{}'::jsonb,
  current_value jsonb not null default '{}'::jsonb,
  detected_at timestamptz not null default now(),
  notified_at timestamptz,
  check (change_type in ('new_product', 'price_changed', 'renamed', 'category_changed', 'description_changed', 'image_changed', 'availability_changed', 'details_changed', 'options_changed', 'item_promotion_changed', 'store_rating_changed', 'store_review_count_changed', 'store_promotion_changed', 'returned', 'removed'))
);

alter table competitor_menu_items add column if not exists description text not null default '';
alter table competitor_menu_items add column if not exists is_available boolean not null default true;
update competitor_menu_items
set
  description = trim(regexp_replace(
    coalesce(nullif(raw_payload ->> 'itemDescription', ''), nullif(raw_payload ->> 'description', ''), description),
    '[[:space:]]+', ' ', 'g'
  )),
  is_available = case
    when coalesce((raw_payload ->> 'isSoldOut')::boolean, false) then false
    when raw_payload ? 'isAvailable' then coalesce((raw_payload ->> 'isAvailable')::boolean, true)
    else is_available
  end;
alter table competitor_menu_changes drop constraint if exists competitor_menu_changes_change_type_check;
alter table competitor_menu_changes add constraint competitor_menu_changes_change_type_check
  check (change_type in ('new_product', 'price_changed', 'renamed', 'category_changed', 'description_changed', 'image_changed', 'availability_changed', 'details_changed', 'options_changed', 'item_promotion_changed', 'store_rating_changed', 'store_review_count_changed', 'store_promotion_changed', 'returned', 'removed'));

create index if not exists idx_competitor_menu_sources_active
  on competitor_menu_sources(is_active, updated_at desc);
create index if not exists idx_competitor_menu_scan_runs_source
  on competitor_menu_scan_runs(source_id, started_at desc);
create index if not exists idx_competitor_menu_snapshots_source
  on competitor_menu_snapshots(source_id, captured_at desc);
create index if not exists idx_competitor_menu_items_source_present
  on competitor_menu_items(source_id, is_present, last_seen_at desc);
create index if not exists idx_competitor_menu_changes_detected
  on competitor_menu_changes(detected_at desc, source_id);
create index if not exists idx_procedure_books_menu_catalog_item on procedure_books(menu_catalog_item_id);
create index if not exists idx_procedure_book_stores_store on procedure_book_stores(store_id);
create index if not exists idx_procedure_steps_book_order on procedure_steps(procedure_book_id, sort_order);
create index if not exists idx_procedure_step_products_step on procedure_step_products(procedure_step_id, sort_order);
create index if not exists idx_procedure_variants_book on procedure_variants(procedure_book_id, sort_order);
create index if not exists idx_procedure_step_actions_step on procedure_step_actions(procedure_step_id, sort_order);
create index if not exists idx_procedure_step_actions_variant on procedure_step_actions(procedure_variant_id);

-- Additive migration. Apply only to the approved target before enabling STORE_ORDER_PUSH_ENABLED.
create table if not exists store_order_push_preferences (
  employee_id uuid not null references employees(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  enabled boolean not null default false,
  exit_radius_m integer not null default 500 check (exit_radius_m between 150 and 10000),
  enter_radius_m integer not null default 300 check (enter_radius_m >= 100 and enter_radius_m < exit_radius_m),
  rule_version uuid not null default gen_random_uuid(),
  updated_at timestamptz not null default now(),
  primary key (employee_id, store_id)
);
create table if not exists store_order_push_devices (
  id uuid primary key,
  employee_id uuid not null references employees(id) on delete cascade,
  session_id uuid not null references employee_sessions(id) on delete cascade,
  provider text not null default 'fcm' check (provider = 'fcm'),
  presence_token_hash text not null,
  endpoint_hash text not null unique,
  registration jsonb not null,
  language text not null default 'ja' check (language in ('ja', 'zh-Hans', 'zh-Hant')),
  revoked_at timestamptz,
  last_success_at timestamptz,
  last_error text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_store_order_push_devices_employee on store_order_push_devices(employee_id, revoked_at);
create table if not exists store_order_push_presence (
  device_id uuid not null references store_order_push_devices(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  rule_key text not null,
  state text not null check (state in ('inside', 'outside', 'unknown')),
  observed_at timestamptz not null,
  primary key (device_id, store_id)
);
create table if not exists store_order_push_deliveries (
  event_id uuid not null references store_order_alert_events(id) on delete cascade,
  device_id uuid not null references store_order_push_devices(id) on delete cascade,
  attempt integer not null check (attempt between 0 and 3),
  status text not null default 'sending' check (status in ('sending', 'sent', 'failed')),
  lease_until timestamptz not null default now(),
  last_error text not null default '',
  updated_at timestamptz not null default now(),
  primary key (event_id, device_id, attempt)
);

-- Additive pilot schema. Contains no credentials or live device bindings.
create table if not exists store_light_runtime (
  store_id uuid not null references stores(id) on delete cascade,
  device_id text not null,
  sample jsonb,
  fetched_at timestamptz,
  read_error boolean not null default false,
  refresh_after timestamptz not null default '-infinity',
  refresh_token uuid,
  blocked_until timestamptz,
  primary key (store_id, device_id)
);
create table if not exists store_light_commands (
  id uuid primary key,
  store_id uuid not null references stores(id) on delete cascade,
  device_id text not null,
  actor_employee_id uuid references employees(id) on delete set null,
  result text not null check (result in ('pending','accepted','rejected','unknown')),
  before_state text not null default 'unknown' check (before_state in ('on','off','unknown')),
  before_level smallint check (before_level between 1 and 20),
  reason text not null default '',
  requested_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists idx_store_light_commands_device on store_light_commands(store_id, device_id, requested_at desc);

-- Preserve indoor-light history and locks. Historical table names allow an additive rollout.
alter table store_light_commands add column if not exists command text not null default 'press';
alter table store_light_commands add column if not exists parameter text not null default 'default';
alter table store_light_commands add column if not exists before_sample jsonb;

-- Store-defined scenes. Definitions are in module_settings; runs preserve confirmed steps.
create table if not exists store_device_scene_runs (
  id uuid primary key,
  store_id uuid not null references stores(id) on delete cascade,
  scene_id uuid not null,
  scene_name text not null,
  actor_employee_id uuid references employees(id) on delete set null,
  status text not null default 'running' check (status in ('running','finished','interrupted')),
  steps jsonb not null check (jsonb_typeof(steps) = 'array'),
  worker_token uuid,
  started_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '180 seconds',
  finished_at timestamptz
);
create unique index if not exists idx_store_device_scene_runs_active on store_device_scene_runs(store_id) where status = 'running';
create index if not exists idx_store_device_scene_runs_store on store_device_scene_runs(store_id, started_at desc);

-- Procurement foundation: additive changes; review publication grants before release.
-- Existing products default to internal. Existing stock and order history are retained.
alter table products add column if not exists catalog_visibility text not null default 'internal';
alter table products add column if not exists is_orderable boolean not null default true;
alter table products drop constraint if exists products_catalog_visibility_check;
alter table products add constraint products_catalog_visibility_check
  check (catalog_visibility in ('internal', 'brand_stores', 'selected_stores'));
create table if not exists product_catalog_store_grants (
  product_id uuid not null references products(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  primary key (product_id, store_id)
);
create index if not exists idx_product_catalog_store_grants_store_product
  on product_catalog_store_grants (store_id, product_id);
alter table purchase_order_items add column if not exists price_feedback_confirmation jsonb;
alter table purchase_order_items add column if not exists quantity_feedback_confirmation jsonb;
-- Historical units were not recorded. Do not infer them from current inventory settings.
alter table inventory_checks add column if not exists count_unit text not null default '';


-- Local procurement SKU associations. Separate from Uber-owned menu source content.
create table if not exists menu_product_links (
  id uuid primary key default gen_random_uuid(),
  menu_catalog_item_id uuid references menu_catalog_items(id) on delete cascade,
  menu_option_id uuid references menu_options(id) on delete cascade,
  product_id uuid not null references products(id) on delete restrict,
  created_by uuid references employees(id) on delete set null,
  updated_by uuid references employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint menu_product_links_exactly_one_target check (num_nonnulls(menu_catalog_item_id, menu_option_id) = 1),
  unique(menu_catalog_item_id, product_id),
  unique(menu_option_id, product_id)
);
create index if not exists idx_menu_product_links_product on menu_product_links(product_id);

-- Replenishment requests retain their originating store/SKU context, without inventing stock quantities.
alter table purchase_orders add column if not exists replenishment_source jsonb;

create table if not exists inventory_stock_receipts (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  purchase_order_item_id uuid not null references purchase_order_items(id) on delete restrict,
  purchase_order_id uuid not null references purchase_orders(id) on delete restrict,
  store_id uuid not null references stores(id) on delete restrict,
  product_id uuid not null references products(id) on delete restrict,
  inventory_item_id uuid not null references inventory_items(id) on delete restrict,
  purchase_quantity numeric(18, 6) not null check (purchase_quantity > 0),
  purchase_unit text not null,
  count_quantity numeric(18, 6) check (count_quantity > 0),
  count_unit text not null,
  mode text not null check (mode in ('add', 'included', 'unverified')),
  before_stock_quantity numeric(18, 6),
  after_stock_quantity numeric(18, 6),
  conversion_snapshot jsonb,
  source_snapshot jsonb not null,
  request_payload jsonb not null,
  recorded_by uuid references employees(id) on delete set null,
  recorded_by_name text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists idx_inventory_stock_receipts_source on inventory_stock_receipts(purchase_order_item_id, created_at);
create index if not exists idx_inventory_stock_receipts_store on inventory_stock_receipts(store_id, created_at desc);
create index if not exists idx_inventory_stock_receipts_item on inventory_stock_receipts(inventory_item_id, created_at desc);

-- 20261009_inventory_quick_checks.sql

-- Visual observations never populate physical counts, book stock or count dates.
alter table inventory_items add column if not exists quick_status text;
alter table inventory_items add column if not exists quick_checked_at timestamptz;
alter table inventory_items add column if not exists quick_checked_by uuid references employees(id) on delete set null;
alter table inventory_items add column if not exists quick_checked_by_name text not null default '';
alter table inventory_items add column if not exists quick_estimate jsonb;
alter table inventory_items add column if not exists quick_basis jsonb;
alter table inventory_items add column if not exists quick_revision integer not null default 0;
alter table inventory_items add column if not exists quick_superseded_at timestamptz;
alter table inventory_items drop constraint if exists inventory_items_quick_status_check;
alter table inventory_items add constraint inventory_items_quick_status_check check (quick_status is null or quick_status in ('enough', 'low', 'out'));
alter table inventory_items drop constraint if exists inventory_items_quick_revision_check;
alter table inventory_items add constraint inventory_items_quick_revision_check check (quick_revision >= 0);

alter table inventory_checks add column if not exists quick_check_snapshot jsonb;


-- 20261009_inventory_receipt_unknown_balance.sql

-- An arrival can be recorded without asserting the total stock or inventing a conversion.
alter table inventory_stock_receipts alter column count_quantity drop not null;
alter table inventory_stock_receipts alter column conversion_snapshot drop not null;
alter table inventory_stock_receipts drop constraint if exists inventory_stock_receipts_mode_check;
alter table inventory_stock_receipts add constraint inventory_stock_receipts_mode_check check (mode in ('add', 'included', 'unverified'));
alter table inventory_stock_receipts drop constraint if exists inventory_stock_receipts_balance_mode_check;
alter table inventory_stock_receipts add constraint inventory_stock_receipts_balance_mode_check check (
  (mode = 'unverified' and count_quantity is null and conversion_snapshot is null)
  or (mode in ('add', 'included') and count_quantity is not null and count_quantity > 0 and conversion_snapshot is not null)
);


-- 20261009_procurement_order_templates.sql
create table if not exists procurement_order_templates (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 60),
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 100),
  created_by uuid references employees(id) on delete set null,
  status text not null default 'active' check (status in ('active','archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(store_id,name)
);
create index if not exists idx_procurement_order_templates_store on procurement_order_templates(store_id,status,name);

-- Inventory order/recipe/production rollout 20261011

-- 20261011_inventory_recipes.sql

create table if not exists inventory_recipes (
 id uuid primary key default gen_random_uuid(), brand_id uuid not null references brands(id) on delete restrict,
 name text not null, kind text not null check(kind in ('menu','production')),
 target_type text check(target_type in ('item','option')), target_id uuid,
 output_product_id uuid references products(id) on delete restrict,
 current_version_id uuid, status text not null default 'active' check(status in ('active','inactive')),
 create_request_payload jsonb,
 created_by uuid references employees(id) on delete set null, updated_by uuid references employees(id) on delete set null,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 constraint inventory_recipes_target check(
  (kind='menu' and target_type is not null and target_id is not null and output_product_id is null)
  or (kind='production' and target_type is null and target_id is null and output_product_id is not null))
);
alter table inventory_recipes add column if not exists create_request_payload jsonb;
create unique index if not exists idx_inventory_recipes_active_menu on inventory_recipes(brand_id,target_type,target_id) where kind='menu' and status='active';
create table if not exists inventory_recipe_versions (
 id uuid primary key default gen_random_uuid(), recipe_id uuid not null references inventory_recipes(id) on delete restrict,
 version integer not null check(version > 0), snapshot jsonb not null check(jsonb_typeof(snapshot)='object'),
 created_by uuid references employees(id) on delete set null, created_at timestamptz not null default now(), unique(recipe_id,version)
);
do $$ begin
 if not exists(select 1 from pg_constraint where conname='inventory_recipes_current_version_fk' and conrelid='inventory_recipes'::regclass) then
  alter table inventory_recipes add constraint inventory_recipes_current_version_fk foreign key(current_version_id) references inventory_recipe_versions(id) on delete restrict;
 end if;
end $$;
create table if not exists inventory_recipe_version_products (
 recipe_version_id uuid not null references inventory_recipe_versions(id) on delete restrict,
 product_id uuid not null references products(id) on delete restrict, primary key(recipe_version_id,product_id)
);
create or replace function inventory_recipe_version_immutable() returns trigger language plpgsql as $$ begin
 if tg_op='DELETE' or new.snapshot is distinct from old.snapshot or new.recipe_id is distinct from old.recipe_id or new.version is distinct from old.version then
  raise exception 'Published inventory recipe versions are immutable' using errcode='23000';
 end if; return new;
end $$;
drop trigger if exists inventory_recipe_version_immutable on inventory_recipe_versions;
create trigger inventory_recipe_version_immutable before update or delete on inventory_recipe_versions for each row execute function inventory_recipe_version_immutable();


-- 20261011_product_packaging.sql

create table if not exists product_packaging_templates (
 id uuid primary key default gen_random_uuid(), product_id uuid not null references products(id) on delete restrict,
 supplier_id uuid references suppliers(id) on delete restrict, name text not null,
 packaging jsonb not null check(jsonb_typeof(packaging)='object'), status text not null default 'active' check(status in ('active','inactive')),
 create_request_payload jsonb,
 created_by uuid references employees(id) on delete set null, updated_by uuid references employees(id) on delete set null,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists idx_product_packaging_templates_product on product_packaging_templates(product_id,status);
alter table product_packaging_templates add column if not exists create_request_payload jsonb;
create unique index if not exists idx_product_packaging_templates_name on product_packaging_templates(product_id,name);
-- Unknown old batches remain unknown; do not backfill from today's master or shipping weight.
alter table purchase_order_items add column if not exists actual_packaging_snapshot jsonb;
alter table purchase_actuals add column if not exists packaging_snapshot jsonb;
alter table price_records add column if not exists packaging_snapshot jsonb;
alter table inventory_stock_receipts add column if not exists batch_packaging_snapshot jsonb;


-- 20261011_inventory_order_usage.sql

create table if not exists inventory_usage_settings (
  store_id uuid primary key references stores(id) on delete cascade,
  enabled boolean not null default false,
  enabled_from timestamptz,
  trigger_mode text not null default 'preparation' check (trigger_mode in ('preparation','confirmed_sale')),
  revision integer not null default 0 check (revision >= 0),
  updated_by uuid references employees(id) on delete set null,
  updated_at timestamptz not null default now(),
  check (not enabled or enabled_from is not null)
);
create table if not exists inventory_product_usage_locations (
  store_id uuid not null references stores(id) on delete cascade,
  product_id uuid not null references products(id) on delete restrict,
  inventory_item_id uuid not null references inventory_items(id) on delete restrict,
  updated_by uuid references employees(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (store_id,product_id)
);

alter table store_customer_orders add column if not exists inventory_items_ready_at timestamptz;
alter table store_customer_orders add column if not exists inventory_source_snapshot jsonb;
alter table store_customer_orders add column if not exists inventory_first_prepared_at timestamptz;
alter table store_customer_orders add column if not exists inventory_preparation_source_snapshot jsonb;
-- Retain prior preparation evidence when an old task is later reset to New.
-- Do not mark historical item sets ready or invent consumption of old orders.
update store_customer_orders orders
set inventory_first_prepared_at = coalesce(orders.preparing_at,orders.ready_at,orders.completed_at,
  (select min(tasks.started_at) from order_production_tasks tasks where tasks.order_id=orders.id))
where orders.inventory_first_prepared_at is null and (
  orders.preparing_at is not null or orders.ready_at is not null or orders.completed_at is not null
  or exists(select 1 from order_production_tasks tasks where tasks.order_id=orders.id and tasks.started_at is not null)
);

create table if not exists inventory_order_usage_events (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references store_customer_orders(id) on delete restrict,
  store_id uuid not null references stores(id) on delete restrict,
  occurred_at timestamptz not null,
  source_snapshot jsonb not null,
  plan_snapshot jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists inventory_movements (
  id bigint generated always as identity primary key,
  operation_key text not null unique,
  store_id uuid not null references stores(id) on delete restrict,
  product_id uuid not null references products(id) on delete restrict,
  inventory_item_id uuid references inventory_items(id) on delete restrict,
  kind text not null check(kind in ('receipt','count','order_use','production_input','production_output','adjustment','transfer_out','transfer_in')),
  quantity numeric(18,6),
  count_unit text not null default '',
  confidence text not null check(confidence in ('exact','estimate','unmeasured')),
  exposure numeric(18,6) not null default 0 check(exposure >= 0),
  occurred_at timestamptz not null,
  created_at timestamptz not null default now(),
  source_order_id uuid,
  source_order_item_id uuid,
  recipe_version_id uuid,
  before_quantity numeric(18,6),
  after_quantity numeric(18,6),
  changes_stock boolean not null default false,
  metadata jsonb not null default '{}'::jsonb,
  check(not changes_stock or (confidence='exact' and quantity is not null and inventory_item_id is not null))
);
do $$ begin
  if to_regclass('inventory_recipe_versions') is not null and not exists(
    select 1 from pg_constraint where conrelid='inventory_movements'::regclass and conname='inventory_movements_recipe_version_fk'
  ) then
    alter table inventory_movements add constraint inventory_movements_recipe_version_fk
      foreign key(recipe_version_id) references inventory_recipe_versions(id) on delete restrict;
  end if;
end $$;
create index if not exists idx_inventory_movements_item_time on inventory_movements(inventory_item_id,occurred_at,id);
create index if not exists idx_inventory_movements_store_order on inventory_movements(store_id,source_order_id);
create index if not exists idx_inventory_order_usage_store_time on inventory_order_usage_events(store_id,occurred_at desc);

create table if not exists inventory_order_usage_issues (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references store_customer_orders(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  code text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique(order_id,code)
);
create index if not exists idx_inventory_order_usage_issues_store on inventory_order_usage_issues(store_id,resolved_at,updated_at desc);


-- 20261011_inventory_usage_reconciliation.sql

alter table inventory_items add column if not exists usage_anchor_check_id uuid references inventory_checks(id) on delete set null deferrable initially deferred;
alter table inventory_checks add column if not exists reconciliation_snapshot jsonb;
create index if not exists idx_inventory_checks_usage_period on inventory_checks(inventory_item_id, created_at desc) where record_type = 'count';


-- 20261011_inventory_production.sql

create table if not exists inventory_transfers (
 id uuid primary key default gen_random_uuid(),
 source_store_id uuid not null references stores(id) on delete restrict,
 target_store_id uuid not null references stores(id) on delete restrict,
 product_id uuid not null references products(id) on delete restrict,
 source_inventory_item_id uuid not null references inventory_items(id) on delete restrict,
 target_inventory_item_id uuid not null references inventory_items(id) on delete restrict,
 quantity numeric(18,6) not null check(quantity>0), received_quantity numeric(18,6) not null default 0,
 unit text not null, status text not null default 'in_transit' check(status in ('in_transit','received')),
 cost_price_jpy numeric(12,2), supply_price_jpy numeric(12,2), snapshot jsonb not null,
 dispatched_by uuid references employees(id) on delete set null, dispatched_at timestamptz not null default now(), received_at timestamptz,
 check(source_store_id<>target_store_id), check(source_inventory_item_id<>target_inventory_item_id),
 check(received_quantity>=0 and received_quantity<=quantity),
 check(cost_price_jpy is null or cost_price_jpy>=0), check(supply_price_jpy is null or supply_price_jpy>=0)
);
create table if not exists inventory_production_operations (
 id uuid primary key default gen_random_uuid(), request_id uuid not null unique,
 action text not null check(action in ('produce','transfer_dispatch','transfer_receive')),
 store_id uuid not null references stores(id) on delete restrict,
 recipe_version_id uuid references inventory_recipe_versions(id) on delete restrict,
 transfer_id uuid references inventory_transfers(id) on delete restrict,
 output_inventory_item_id uuid references inventory_items(id) on delete restrict,
 output_quantity numeric(18,6), request_payload jsonb not null, snapshot jsonb not null,
 recorded_by uuid references employees(id) on delete set null, recorded_by_name text not null default '',
 created_at timestamptz not null default now(),
 check((action='produce' and recipe_version_id is not null and transfer_id is null and output_inventory_item_id is not null and output_quantity is not null and output_quantity>0)
   or (action in ('transfer_dispatch','transfer_receive') and recipe_version_id is null and transfer_id is not null))
);
create index if not exists idx_inventory_production_store on inventory_production_operations(store_id,created_at desc);
create index if not exists idx_inventory_transfers_target on inventory_transfers(target_store_id,status,dispatched_at);
create or replace function inventory_production_operation_immutable() returns trigger language plpgsql as $$ begin
 raise exception 'Inventory production history is immutable' using errcode='23000'; end $$;
drop trigger if exists inventory_production_operation_immutable on inventory_production_operations;
create trigger inventory_production_operation_immutable before update or delete on inventory_production_operations for each row execute function inventory_production_operation_immutable();
create or replace function inventory_transfer_source_immutable() returns trigger language plpgsql as $$ begin
 if tg_op='DELETE' or (to_jsonb(new)-'received_quantity'-'status'-'received_at') is distinct from (to_jsonb(old)-'received_quantity'-'status'-'received_at') or new.received_quantity<old.received_quantity then
  raise exception 'Dispatched inventory transfer facts are immutable' using errcode='23000';
 end if; return new; end $$;
drop trigger if exists inventory_transfer_source_immutable on inventory_transfers;
create trigger inventory_transfer_source_immutable before update or delete on inventory_transfers for each row execute function inventory_transfer_source_immutable();

-- Additive only: existing orders keep their original pickup codes and production grouping.
create table if not exists pos_pickup_counters (
  store_id uuid primary key references stores(id) on delete cascade,
  last_number bigint not null default 0 check (last_number >= 0)
);
-- Tombstones prevent an abandoned, unrecorded request from arriving late and creating a sale.
create table if not exists pos_abandoned_checkouts (
  store_id uuid not null references stores(id) on delete cascade,
  request_id text not null,
  abandoned_by uuid not null references employees(id),
  abandoned_at timestamptz not null default now(),
  primary key (store_id, request_id)
);
alter table store_customer_order_items add column if not exists pickup_code text not null default '';
alter table store_customer_order_items add column if not exists preparation_note text not null default '';
alter table order_production_tasks add column if not exists order_item_id uuid references store_customer_order_items(id) on delete cascade;
alter table order_production_tasks add column if not exists pickup_code text not null default '';
alter table order_production_tasks add column if not exists handed_off_at timestamptz;
create index if not exists idx_production_order_item on order_production_tasks(order_item_id) where order_item_id is not null;
create index if not exists idx_customer_items_pickup on store_customer_order_items(order_id, pickup_code) where pickup_code <> '';

-- Additive. No store is enabled by this migration. Configure and verify before enabling.
create table if not exists store_relay_stations (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  name text not null default 'レジ A',
  enabled boolean not null default false,
  print_enabled boolean not null default false,
  scale_enabled boolean not null default false,
  epoch integer not null default 0,
  owner_hash text not null default '',
  owner_employee_id uuid references employees(id),
  owner_session_id text not null default '',
  owner_until timestamptz,
  scale_session uuid,
  scale_tare_context jsonb not null default '{}'::jsonb,
  scale_filter_state jsonb not null default '{}'::jsonb,
  scale_sequence bigint not null default -1,
  scale_reading jsonb,
  scale_received_at timestamptz,
  updated_at timestamptz not null default now(),
  unique(store_id, name)
);
create table if not exists store_relay_devices (
  id uuid primary key default gen_random_uuid(),
  station_id uuid not null unique references store_relay_stations(id),
  token_hash text not null default '',
  pairing_hash text not null default '',
  pairing_until timestamptz,
  revoked boolean not null default false,
  heartbeat_at timestamptz,
  status jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists store_relay_print_jobs (
  id uuid primary key default gen_random_uuid(),
  station_id uuid not null references store_relay_stations(id),
  store_id uuid not null references stores(id),
  order_id uuid references store_customer_orders(id),
  document_key text not null unique,
  sequence integer not null,
  kind text not null check (kind in ('kitchen','pickup','receipt','test')),
  payload jsonb not null,
  state text not null default 'pending' check (state in ('pending','sending','sent','uncertain','cancelled')),
  claim_token uuid,
  claimed_by uuid references store_relay_devices(id),
  claimed_at timestamptz,
  error text not null default '',
  reprint_of uuid references store_relay_print_jobs(id),
  created_by uuid references employees(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists store_relay_jobs_station_queue on store_relay_print_jobs(station_id,created_at,sequence);
create table if not exists store_relay_events (
  id bigint generated always as identity primary key,
  station_id uuid not null references store_relay_stations(id),
  employee_id uuid references employees(id),
  kind text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table store_relay_stations add column if not exists scale_tare_context jsonb not null default '{}'::jsonb;
alter table store_relay_stations add column if not exists scale_filter_state jsonb not null default '{}'::jsonb;

create table if not exists store_relay_scale_diagnostics (
  station_id uuid not null references store_relay_stations(id) on delete cascade,
  source text not null check (source in ('android', 'pos', 'server')),
  id uuid not null,
  occurred_at timestamptz not null,
  received_at timestamptz not null default clock_timestamp(),
  code text not null check (char_length(code) between 1 and 80),
  session_id uuid,
  client_version integer check (client_version > 0),
  detail integer check (detail between 0 and 3600000),
  primary key(station_id, source, id)
);
create index if not exists store_relay_scale_diagnostics_station_time
  on store_relay_scale_diagnostics(station_id, occurred_at desc, id);
create index if not exists store_relay_scale_diagnostics_expiry
  on store_relay_scale_diagnostics(received_at);

create table if not exists store_relay_scale_captures (
  id uuid primary key default gen_random_uuid(),
  station_id uuid not null references store_relay_stations(id),
  session_id uuid not null unique,
  epoch integer not null,
  employee_id uuid not null references employees(id),
  grams numeric not null check(grams>0 and grams<=3000),
  reading jsonb not null,
  received_at timestamptz not null,
  order_id uuid references store_customer_orders(id),
  created_at timestamptz not null default now()
);

-- POS-only sales configuration. No menu or price is changed by applying this migration.
create table if not exists menu_pos_settings (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  brand_id uuid not null references brands(id) on delete cascade,
  item_id uuid references menu_catalog_items(id) on delete cascade,
  group_id uuid references menu_option_groups(id) on delete cascade,
  option_id uuid references menu_options(id) on delete cascade,
  visible boolean,
  price_override numeric(12,2) check (price_override >= 0 and price_override <= 999999),
  revision bigint not null default 1,
  updated_by uuid references employees(id),
  updated_at timestamptz not null default now(),
  check (num_nonnulls(item_id,group_id,option_id)=1),
  check (group_id is null or price_override is null),
  unique(store_id,item_id),
  unique(store_id,group_id),
  unique(store_id,option_id)
);
create index if not exists menu_pos_settings_store_brand on menu_pos_settings(store_id,brand_id);
-- Internal push delivery receipts. 'sent' means provider acceptance, not device acknowledgement.
-- This additive migration does not change menu availability or bridge command state.
create table if not exists menu_inventory_sync_alert_deliveries (
  command_id uuid not null references local_bridge_commands(id) on delete cascade,
  recipient_employee_id uuid not null references employees(id) on delete cascade,
  channel text not null check (channel in ('web_push', 'fcm')),
  destination_key text not null,
  status text not null default 'sending' check (status in ('sending', 'sent', 'failed')),
  attempt_count integer not null default 1 check (attempt_count > 0),
  lease_token uuid not null,
  lease_until timestamptz not null,
  next_attempt_at timestamptz not null default now(),
  last_error text not null default '',
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (command_id, recipient_employee_id, channel, destination_key)
);
create index if not exists menu_inventory_sync_alert_deliveries_retry
  on menu_inventory_sync_alert_deliveries(next_attempt_at, lease_until)
  where status <> 'sent';
-- Demand is a shared store/SKU observation and review record, not an order or stock movement.
-- Apply separately after reviewing the target; this migration is additive and keeps existing purchase/receipt facts.
create table if not exists replenishment_demands (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  product_id uuid not null references products(id),
  status text not null default 'open' check (status in ('open','reviewing','deferred','ordered','resolved','dismissed')),
  cycle integer not null default 1 check (cycle > 0),
  version integer not null default 1 check (version > 0),
  quantity integer check (quantity between 1 and 999),
  unit text not null check (length(btrim(unit)) > 0),
  note text not null default '',
  deferred_until timestamptz,
  sources jsonb not null default '[]'::jsonb check (jsonb_typeof(sources) = 'array'),
  automatic_fingerprint text,
  automatic_observed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, product_id)
);
create index if not exists replenishment_demands_pool_idx on replenishment_demands(store_id,status,updated_at desc);
create table if not exists replenishment_demand_events (
  id uuid primary key default gen_random_uuid(),
  demand_id uuid not null references replenishment_demands(id),
  kind text not null check (kind in ('report','automatic','review','create_order')),
  actor_id uuid references employees(id) on delete set null,
  actor_name text,
  request_id uuid unique,
  request_fingerprint text,
  quantity integer check (quantity between 1 and 999),
  note text not null default '',
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists replenishment_demand_events_history_idx on replenishment_demand_events(demand_id,created_at desc,id);
create table if not exists replenishment_demand_issues (
  request_id uuid primary key,
  request_fingerprint text not null,
  actor_id uuid references employees(id) on delete set null,
  purchase_order_id uuid references purchase_orders(id) on delete set null,
  order_no text not null,
  created_at timestamptz not null default now()
);
create table if not exists replenishment_demand_order_items (
  id uuid primary key default gen_random_uuid(),
  demand_id uuid not null references replenishment_demands(id),
  issue_request_id uuid not null references replenishment_demand_issues(request_id),
  purchase_order_id uuid references purchase_orders(id) on delete set null,
  purchase_order_item_id uuid unique references purchase_order_items(id) on delete set null,
  order_no text not null,
  cycle integer not null default 1 check (cycle > 0),
  requested_quantity integer not null check (requested_quantity between 1 and 999),
  unit text not null check (length(btrim(unit)) > 0),
  created_at timestamptz not null default now(),
  unique(demand_id,issue_request_id)
);
create index if not exists replenishment_demand_order_items_history_idx on replenishment_demand_order_items(demand_id,created_at desc);

-- Store watermark also covers empty snapshots and SKUs that have never had a demand row.
create table if not exists replenishment_demand_sync_state (
  store_id uuid primary key references stores(id),
  observed_at timestamptz not null
);

-- Durable document snapshots are separate from transport-specific relay jobs.
create table if not exists pos_print_documents (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  order_id uuid not null references store_customer_orders(id) on delete cascade,
  item_id uuid references store_customer_order_items(id) on delete cascade,
  brand_id uuid references brands(id) on delete set null,
  document_key text not null,
  kind text not null check (kind in ('kitchen','finishing','pickup','receipt')),
  sequence integer not null,
  copy_number integer not null default 1,
  pickup_code text not null default '',
  target text not null check (target in ('receipt','kitchen')),
  payload jsonb not null,
  mode text not null check (mode in ('auto','deferred','none')),
  state text not null check (state in ('not_requested','pending','sending','sent','uncertain','cancelled')),
  revision integer not null default 0,
  transport text check (transport in ('direct','relay')),
  relay_job_id uuid references store_relay_print_jobs(id),
  claim_token uuid,
  claim_operation_id uuid,
  claimed_by uuid references employees(id) on delete set null,
  claimed_at timestamptz,
  error text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(order_id,document_key)
);
create index if not exists pos_print_documents_store_queue on pos_print_documents(store_id,state,created_at,id);
create index if not exists pos_print_documents_order on pos_print_documents(order_id,sequence);
create table if not exists pos_print_document_operations (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references pos_print_documents(id) on delete cascade,
  operation_id uuid not null,
  action text not null check (action in ('claim','ack','confirmPrinted','voidIneligible')),
  employee_id uuid not null,
  request_fingerprint text not null,
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique(document_id,operation_id)
);

-- OS-owned local sales snapshots. No catalog is initialized or enabled by DDL.
create table if not exists store_dine_in_menus (
  store_id uuid not null references stores(id) on delete cascade,
  brand_id uuid not null references brands(id) on delete cascade,
  revision bigint not null default 1 check (revision > 0),
  enabled boolean not null default false,
  catalog jsonb not null default '{"version":1,"items":[],"optionGroups":[],"categories":[]}'::jsonb,
  updated_by uuid references employees(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (store_id,brand_id),
  check (coalesce(jsonb_typeof(catalog)='object' and catalog->>'version'='1'
    and jsonb_typeof(catalog->'items')='array' and jsonb_typeof(catalog->'optionGroups')='array'
    and jsonb_typeof(catalog->'categories')='array',false))
);
create table if not exists store_dine_in_menu_operations (
  store_id uuid not null,
  brand_id uuid not null,
  operation_id uuid not null,
  employee_id uuid not null references employees(id),
  request_fingerprint text not null check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  primary key (store_id,brand_id,operation_id),
  foreign key (store_id,brand_id) references store_dine_in_menus(store_id,brand_id) on delete cascade
);
-- Separate from account/bell notifications. Additive; no existing business rows changed.
create table if not exists store_hq_alerts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  sender_employee_id uuid references employees(id) on delete set null,
  sender_name text not null,
  request_id uuid not null,
  message text not null check (char_length(message) between 1 and 1000),
  created_at timestamptz not null default now(),
  unique (sender_employee_id, request_id)
);
create index if not exists store_hq_alerts_store_created_idx on store_hq_alerts(store_id, created_at desc, id desc);
create table if not exists store_hq_alert_receipts (
  alert_id uuid not null references store_hq_alerts(id) on delete cascade,
  device_id uuid not null,
  device_label text not null,
  delivered_at timestamptz not null default now(),
  read_at timestamptz,
  reader_employee_id uuid references employees(id) on delete set null,
  reader_name text,
  primary key (alert_id, device_id),
  check (read_at is null or read_at >= delivered_at),
  check (read_at is null or reader_name is not null)
);
create index if not exists store_hq_alert_receipts_read_idx on store_hq_alert_receipts(alert_id, read_at) where read_at is not null;


-- Additive: preserve existing orders, original item amounts and all prior refunds.
alter table store_customer_order_items add column if not exists refund_snapshot jsonb;
alter table store_customer_order_items add column if not exists refunded_option_keys text[] not null default '{}';
create table if not exists pos_refund_events (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  order_id uuid not null references store_customer_orders(id) on delete cascade,
  request_id uuid not null,
  request_fingerprint text not null,
  amount integer not null check (amount >= 0),
  allocations jsonb not null,
  reason text not null default '',
  payment_method text not null,
  external_refund_confirmed boolean not null default false,
  created_by uuid references employees(id) on delete set null,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  unique (store_id, request_id)
);
create index if not exists idx_pos_refund_events_order on pos_refund_events(order_id, created_at);

create table if not exists local_bridge_execution_routes (
  store_id uuid not null references stores(id) on delete cascade,
  platform text not null,
  device_id uuid not null references local_bridge_devices(id),
  probe_command_id uuid references local_bridge_commands(id) on delete set null,
  execution_enabled boolean not null default false,
  primary key (store_id, platform)
);
alter table local_bridge_execution_routes
  add column if not exists execution_enabled boolean not null default false;

-- Apply before deploying the Google Business hours integration. No existing shift/business-hour data is rewritten.
alter table timecard_shift_publications add column if not exists shift_snapshot jsonb;
create table if not exists google_business_connections (
  store_id uuid primary key references stores(id) on delete cascade,
  token_ciphertext text,
  location_name text unique,
  location_title text,
  preparation_minutes integer check (preparation_minutes between 0 and 720),
  cleanup_minutes integer check (cleanup_minutes between 0 and 720),
  enabled boolean not null default false,
  revision integer not null default 1,
  applied_dates jsonb not null default '{}'::jsonb,
  lease_id uuid,
  lease_until timestamptz,
  updated_by uuid references employees(id),
  updated_at timestamptz not null default now(),
  check (not enabled or (token_ciphertext is not null and location_name is not null and preparation_minutes is not null and cleanup_minutes is not null))
);
create table if not exists google_business_hours_jobs (
  id uuid primary key default gen_random_uuid(),
  sequence bigint generated always as identity unique,
  publication_id uuid not null unique references timecard_shift_publications(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  schedule_month text not null,
  connection_revision integer not null,
  location_name text not null,
  rules jsonb not null,
  closed_dates jsonb not null default '[]'::jsonb,
  status text not null default 'pending' check (status in ('pending','failed','conflict','synced','superseded')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  intended_periods jsonb,
  synced_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists google_business_hours_jobs_queue on google_business_hours_jobs(status, next_attempt_at);
create index if not exists google_business_hours_jobs_store on google_business_hours_jobs(store_id, created_at desc);
create table if not exists google_business_oauth_states (
  state_hash text primary key,
  employee_id uuid not null references employees(id) on delete cascade,
  session_id uuid not null references employee_sessions(id) on delete cascade,
  store_id uuid not null references stores(id) on delete cascade,
  verifier_ciphertext text not null,
  expires_at timestamptz not null default now() + interval '10 minutes'
);


-- Requires 20261031_google_business_hours.sql. Additive; never infer historical blank dates as closed.
create table if not exists timecard_schedule_settings (
  store_id uuid primary key references stores(id) on delete cascade,
  auto_confirm boolean not null default false,
  last_checked_at timestamptz,
  first_day integer check(first_day between 0 and 31),
  first_time time,
  second_day integer check(second_day between 1 and 16),
  second_time time,
  revision integer not null default 1,
  updated_by uuid references employees(id) on delete set null,
  updated_at timestamptz not null default now(),
  check(not auto_confirm or(first_day is not null and first_time is not null and second_day is not null and second_time is not null))
);
create table if not exists timecard_schedule_days (
  store_id uuid not null references stores(id) on delete cascade,
  work_date date not null,
  business_status text not null default 'pending' check(business_status in('pending','open','closed')),
  revision integer not null default 1,
  confirmed_at timestamptz,
  confirmed_by uuid references employees(id) on delete set null,
  confirmation_source text check(confirmation_source in('manual','automatic','change')),
  shift_snapshot jsonb,
  needs_refresh boolean not null default false,
  refresh_after timestamptz not null default now(),
  attention_reason text,
  updated_at timestamptz not null default now(),
  primary key(store_id,work_date)
);
create index if not exists timecard_schedule_days_dirty on timecard_schedule_days(needs_refresh,work_date) where needs_refresh;
alter table google_business_hours_jobs add column if not exists work_date date;
alter table google_business_hours_jobs add column if not exists day_revision integer;
alter table timecard_shift_publications add column if not exists period_key text;
alter table timecard_shift_publications add column if not exists work_date date;
-- Unsent month-only work has no explicit day/period confirmation contract. Retain it as history.
update google_business_hours_jobs set status='superseded' where work_date is null and status in('pending','failed','conflict');
create index if not exists google_business_hours_jobs_day on google_business_hours_jobs(store_id,work_date,sequence desc);

create or replace function mark_confirmed_schedule_day_dirty() returns trigger language plpgsql as $$
begin
  if TG_OP='UPDATE' then
    if (old.store_id,old.work_date,old.scheduled_start,old.scheduled_end) is not distinct from
       (new.store_id,new.work_date,new.scheduled_start,new.scheduled_end) then return new; end if;
  end if;
  if TG_OP in('UPDATE','DELETE') then
    update timecard_schedule_days set needs_refresh=true,refresh_after=now(),attention_reason=null,revision=revision+1,updated_at=now()
    where store_id=old.store_id and work_date between old.work_date-1 and old.work_date+1 and confirmed_at is not null;
  end if;
  if TG_OP in('INSERT','UPDATE') then
    if TG_OP='INSERT' then
      update timecard_schedule_days set needs_refresh=true,refresh_after=now(),attention_reason=null,revision=revision+1,updated_at=now()
      where store_id=new.store_id and work_date between new.work_date-1 and new.work_date+1 and confirmed_at is not null;
    elsif (old.store_id,old.work_date) is distinct from (new.store_id,new.work_date) then
      update timecard_schedule_days set needs_refresh=true,refresh_after=now(),attention_reason=null,revision=revision+1,updated_at=now()
      where store_id=new.store_id and work_date between new.work_date-1 and new.work_date+1 and confirmed_at is not null;
    end if;
  end if;
  if TG_OP='DELETE' then return old; end if;
  return new;
end $$;
drop trigger if exists timecard_shifts_confirmation_dirty on timecard_shifts;
create trigger timecard_shifts_confirmation_dirty after insert or update or delete on timecard_shifts
for each row execute function mark_confirmed_schedule_day_dirty();


-- Requires both 20261031 migrations. Formal business arrangements are the Google source.
alter table timecard_schedule_days add column if not exists hours_source text not null default 'schedule' check(hours_source in('schedule','manual'));
alter table timecard_schedule_days add column if not exists manual_periods jsonb;
alter table timecard_schedule_days add column if not exists business_periods jsonb;
alter table timecard_shift_publications add column if not exists business_periods jsonb;
-- Old confirmed snapshots must be resolved once before external sync; preserve all original data.
update timecard_schedule_days set needs_refresh=true,refresh_after=now(),revision=revision+1
where confirmed_at is not null and business_periods is null and not needs_refresh;

-- Import existing rule values once. Clearing them later must remain an explicit unset value.
do $$ begin
  if not exists(select 1 from information_schema.columns where table_name='timecard_schedule_settings' and column_name='preparation_minutes' and table_schema=current_schema()) then
    alter table timecard_schedule_settings add column preparation_minutes integer check(preparation_minutes between 0 and 720);
    alter table timecard_schedule_settings add column cleanup_minutes integer check(cleanup_minutes between 0 and 720);
    update timecard_schedule_settings s set preparation_minutes=c.preparation_minutes,cleanup_minutes=c.cleanup_minutes from google_business_connections c where c.store_id=s.store_id;
  end if;
end $$;
-- Google connectivity no longer depends on staffing conversion settings.
do $$ declare item record; begin
  for item in select conname from pg_constraint where conrelid='google_business_connections'::regclass and contype='c' and pg_get_constraintdef(oid) like '%enabled%' and pg_get_constraintdef(oid) like '%preparation_minutes%' loop
    execute format('alter table google_business_connections drop constraint %I',item.conname);
  end loop;
end $$;
alter table google_business_connections drop constraint if exists google_business_connection_ready;
alter table google_business_connections add constraint google_business_connection_ready check(not enabled or(token_ciphertext is not null and location_name is not null));

-- Headquarters supply orders and franchise receivables

create table if not exists hq_supply_offers (
  store_id uuid not null references stores(id),
  product_id uuid not null references products(id) on delete cascade,
  unit text not null check (btrim(unit) <> ''),
  unit_price integer not null check (unit_price between 1 and 100000000),
  active boolean not null default true,
  updated_by uuid references employees(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (store_id, product_id)
);

create table if not exists hq_supply_orders (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  requested_by uuid references employees(id) on delete set null,
  request_id uuid not null,
  request_items jsonb not null,
  status text not null default 'requested' check (status in ('requested', 'accepted', 'declined')),
  expected_date date,
  confirmed_by uuid references employees(id) on delete set null,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (store_id, request_id)
);
create index if not exists hq_supply_orders_store_created_idx on hq_supply_orders (store_id, created_at desc);

create table if not exists hq_supply_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references hq_supply_orders(id),
  product_id uuid not null, -- SKU snapshot remains stable when the master is removed
  name text not null,
  unit text not null,
  unit_price integer not null check (unit_price between 1 and 100000000),
  requested_quantity integer not null check (requested_quantity between 1 and 999),
  accepted_quantity integer check (accepted_quantity between 0 and requested_quantity)
);
create index if not exists hq_supply_order_items_order_idx on hq_supply_order_items (order_id);

create table if not exists hq_supply_deliveries (
  id uuid primary key default gen_random_uuid(),
  order_item_id uuid not null references hq_supply_order_items(id),
  request_id uuid not null unique,
  quantity integer not null check (quantity between 1 and 999),
  shipped_by uuid references employees(id) on delete set null,
  shipped_at timestamptz not null default clock_timestamp(),
  received_quantity integer check (received_quantity between 0 and quantity),
  received_by uuid references employees(id) on delete set null,
  received_at timestamptz,
  check ((received_quantity is null) = (received_at is null))
);
create index if not exists hq_supply_deliveries_item_idx on hq_supply_deliveries (order_item_id);

create table if not exists hq_supply_invoices (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  billing_month date not null check (extract(day from billing_month) = 1),
  issued_by uuid references employees(id) on delete set null,
  issued_at timestamptz not null default clock_timestamp(),
  paid_by uuid references employees(id) on delete set null,
  paid_at timestamptz,
  unique (store_id, billing_month)
);

create table if not exists hq_supply_invoice_deliveries (
  invoice_id uuid not null references hq_supply_invoices(id),
  delivery_id uuid primary key references hq_supply_deliveries(id)
);
create index if not exists hq_supply_invoice_deliveries_invoice_idx on hq_supply_invoice_deliveries (invoice_id);

-- A supply offer requires the SKU's current publication and orderability at that store.
create or replace function hq_supply_eligible_products(target_store uuid)
returns table (product_id uuid, name text, unit text)
language sql stable as $$
  select p.id, p.name, p.unit
  from products p
  left join lateral (
    select count(*) as total, bool_or(usage.is_orderable) as enabled
    from product_brand_usages usage
    join store_brands sb on sb.brand_id = usage.brand_id and sb.store_id = target_store
    where usage.product_id = p.id
  ) brand on true
  where p.is_orderable and btrim(p.unit) <> ''
    and (p.brand_scope = 'common' or (p.brand_scope = 'specific' and brand.total > 0))
    and (brand.total = 0 or brand.enabled)
    and (p.catalog_visibility = 'brand_stores' or (
      p.catalog_visibility = 'selected_stores' and exists (
        select 1 from product_catalog_store_grants g where g.store_id = target_store and g.product_id = p.id
      )
    ))
$$;

create or replace function hq_supply_billable_deliveries(target_store uuid)
returns table (delivery_id uuid, received_at timestamptz, quantity integer, amount bigint)
language sql stable as $$
  select d.id, d.received_at, d.received_quantity, d.received_quantity::bigint * i.unit_price
  from hq_supply_deliveries d
  join hq_supply_order_items i on i.id = d.order_item_id
  join hq_supply_orders o on o.id = i.order_id
  where o.store_id = target_store and d.received_quantity > 0
    and not exists (select 1 from hq_supply_invoice_deliveries b where b.delivery_id = d.id)
$$;

-- Called after application authorization. A store lock serializes acceptance,
-- shipments, receipt confirmation and billing, including concurrent retry requests.
create or replace function hq_supply_apply(target_store uuid, actor uuid, operation text, payload jsonb)
returns uuid language plpgsql as $$
declare
  result_id uuid;
  target_id uuid;
  requested_qty integer;
  billing_period date;
  cutoff timestamptz;
  promise_date date;
  expected_lines integer;
  actual_lines integer;
  order_row hq_supply_orders%rowtype;
  delivery_row hq_supply_deliveries%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  perform 1 from stores where id = target_store and status = 'active' for share;
  if not found then return null; end if;

  case operation
    when 'catalog' then
      target_id := (payload->>'productId')::uuid;
      if not (payload->>'active')::boolean then
        update hq_supply_offers set active = false, updated_by = actor, updated_at = clock_timestamp()
          where store_id = target_store and product_id = target_id returning product_id into result_id;
        return result_id;
      end if;
      perform 1 from products where id = target_id for share;
      insert into hq_supply_offers(store_id, product_id, unit, unit_price, active, updated_by)
        select target_store, p.product_id, p.unit, (payload->>'unitPrice')::integer, true, actor
        from hq_supply_eligible_products(target_store) p where p.product_id = target_id
        on conflict (store_id, product_id) do update
          set unit = excluded.unit, unit_price = excluded.unit_price, active = true,
              updated_by = actor, updated_at = clock_timestamp()
        returning product_id into result_id;

    when 'order' then
      select * into order_row from hq_supply_orders
        where store_id = target_store and request_id = (payload->>'requestId')::uuid;
      if found then
        if order_row.requested_by = actor and order_row.request_items = payload->'items' then return order_row.id; end if;
        return null;
      end if;
      expected_lines := jsonb_array_length(payload->'items');
      perform 1 from products p where p.id in (
        select (entry->>'productId')::uuid from jsonb_array_elements(payload->'items') entry
      ) order by p.id for share;
      insert into hq_supply_orders(store_id, requested_by, request_id, request_items)
        values (target_store, actor, (payload->>'requestId')::uuid, payload->'items')
        returning id into result_id;
      insert into hq_supply_order_items(order_id, product_id, name, unit, unit_price, requested_quantity)
        select result_id, p.product_id, p.name, offer.unit, offer.unit_price, (entry->>'quantity')::integer
        from jsonb_array_elements(payload->'items') entry
        join hq_supply_offers offer on offer.store_id = target_store and offer.product_id = (entry->>'productId')::uuid
        join hq_supply_eligible_products(target_store) p on p.product_id = offer.product_id and p.unit = offer.unit
        where offer.active and offer.unit_price = (entry->>'unitPrice')::integer and offer.unit = entry->>'unit';
      get diagnostics actual_lines = row_count;
      if actual_lines <> expected_lines then
        raise exception 'hq_supply_catalog_changed' using errcode = 'P0001';
      end if;

    when 'accept' then
      target_id := (payload->>'orderId')::uuid;
      promise_date := (payload->>'expectedDate')::date;
      select * into order_row from hq_supply_orders where store_id = target_store and id = target_id;
      if not found then return null; end if;
      expected_lines := (select count(*) from hq_supply_order_items where order_id = target_id);
      if expected_lines <> jsonb_array_length(payload->'items') then return null; end if;
      select count(*) into actual_lines
      from jsonb_array_elements(payload->'items') entry
      join hq_supply_order_items i on i.id = (entry->>'itemId')::uuid and i.order_id = target_id
      where (entry->>'quantity')::integer between 0 and i.requested_quantity
        and (order_row.status = 'requested' or i.accepted_quantity = (entry->>'quantity')::integer);
      if actual_lines <> expected_lines then return null; end if;
      if order_row.status <> 'requested' then
        if order_row.expected_date is not distinct from promise_date then return target_id; end if;
        return null;
      end if;
      update hq_supply_order_items i set accepted_quantity = (entry->>'quantity')::integer
        from jsonb_array_elements(payload->'items') entry where i.order_id = target_id and i.id = (entry->>'itemId')::uuid;
      update hq_supply_orders
        set status = case when exists (select 1 from hq_supply_order_items where order_id = target_id and accepted_quantity > 0)
                          then 'accepted' else 'declined' end,
            expected_date = promise_date, confirmed_at = clock_timestamp(), confirmed_by = actor
        where id = target_id returning id into result_id;

    when 'ship' then
      target_id := (payload->>'itemId')::uuid;
      requested_qty := (payload->>'quantity')::integer;
      perform 1 from hq_supply_order_items i join hq_supply_orders o on o.id = i.order_id
        where i.id = target_id and o.store_id = target_store and o.status = 'accepted';
      if not found then return null; end if;
      select * into delivery_row from hq_supply_deliveries where request_id = (payload->>'requestId')::uuid;
      if found then
        if delivery_row.order_item_id = target_id and delivery_row.quantity = requested_qty and delivery_row.shipped_by = actor
          then return delivery_row.id; end if;
        return null;
      end if;
      insert into hq_supply_deliveries(order_item_id, request_id, quantity, shipped_by)
        select i.id, (payload->>'requestId')::uuid, requested_qty, actor
        from hq_supply_order_items i where i.id = target_id and requested_qty <= i.accepted_quantity - coalesce((
          select sum(coalesce(d.received_quantity, d.quantity)) from hq_supply_deliveries d where d.order_item_id = i.id
        ), 0) returning id into result_id;

    when 'receive' then
      target_id := (payload->>'deliveryId')::uuid;
      requested_qty := (payload->>'quantity')::integer;
      select d.* into delivery_row
      from hq_supply_deliveries d join hq_supply_order_items i on i.id = d.order_item_id
      join hq_supply_orders o on o.id = i.order_id where o.store_id = target_store and d.id = target_id;
      if not found or requested_qty > delivery_row.quantity then return null; end if;
      if delivery_row.received_at is not null then
        if delivery_row.received_quantity = requested_qty then return delivery_row.id; end if;
        return null;
      end if;
      update hq_supply_deliveries set received_quantity = requested_qty, received_by = actor, received_at = clock_timestamp()
        where id = target_id returning id into result_id;

    when 'invoice' then
      billing_period := (payload->>'month' || '-01')::date;
      if billing_period >= date_trunc('month', clock_timestamp() at time zone 'Asia/Tokyo')::date then return null; end if;
      select id into result_id from hq_supply_invoices where store_id = target_store and billing_month = billing_period;
      if found then return result_id; end if;
      if exists (select 1 from hq_supply_invoices where store_id = target_store and billing_month > billing_period)
        then return null; end if;
      cutoff := (billing_period + interval '1 month') at time zone 'Asia/Tokyo';
      -- All handover, receipt, time-correction and invoice writers share this store lock.
      if exists (
        select 1 from hq_supply_deliveries d
        join hq_supply_order_items i on i.id = d.order_item_id
        join hq_supply_orders o on o.id = i.order_id
        where o.store_id = target_store and d.shipped_at < cutoff and d.received_quantity is null
      ) then raise exception 'hq_supply_pending_receipts'; end if;
      if payload ? 'expectedAmount' and (payload->>'expectedAmount')::numeric is distinct from (
        select coalesce(sum(amount), 0) from hq_supply_billable_deliveries(target_store) where received_at < cutoff
      ) then raise exception 'hq_supply_invoice_amount_changed'; end if;
      insert into hq_supply_invoices(store_id, billing_month, issued_by)
        select target_store, billing_period, actor where exists (
          select 1 from hq_supply_billable_deliveries(target_store)
          where received_at < cutoff
        ) returning id into result_id;
      if result_id is not null then
        insert into hq_supply_invoice_deliveries(invoice_id, delivery_id)
          select result_id, delivery_id from hq_supply_billable_deliveries(target_store)
          where received_at < cutoff;
      end if;

    when 'paid' then
      update hq_supply_invoices
        set paid_by = case when paid_at is null then actor else paid_by end,
            paid_at = coalesce(paid_at, clock_timestamp())
        where store_id = target_store and id = (payload->>'invoiceId')::uuid returning id into result_id;

    else return null;
  end case;
  return result_id;
end
$$;

alter table hq_supply_orders
  add column if not exists fulfillment_method text check (fulfillment_method in ('delivery', 'pickup')),
  add column if not exists preferred_at timestamp without time zone
    check (preferred_at is null or fulfillment_method is not null),
  add column if not exists scheduled_at timestamp without time zone;

-- The timestamps are Japanese local date/times. Keep the schedule and the
-- existing order or acceptance in one transaction and under the same lock.
create or replace function hq_supply_apply_with_schedule(target_store uuid, actor uuid, operation text, payload jsonb)
returns uuid language plpgsql as $$
declare
  previous_order hq_supply_orders%rowtype;
  result_id uuid;
  method text;
  preference timestamp without time zone;
  schedule timestamp without time zone;
begin
  if operation not in ('order', 'accept') then
    return hq_supply_apply(target_store, actor, operation, payload);
  end if;

  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  if operation = 'order' then
    method := payload->>'fulfillmentMethod';
    preference := (payload->>'preferredAt')::timestamp;
    select * into previous_order from hq_supply_orders
      where store_id = target_store and request_id = (payload->>'requestId')::uuid;
    if found and (previous_order.fulfillment_method is distinct from method
      or previous_order.preferred_at is distinct from preference) then
      return null;
    end if;
  else
    schedule := (payload->>'scheduledAt')::timestamp;
    select * into previous_order from hq_supply_orders
      where store_id = target_store and id = (payload->>'orderId')::uuid;
    if found then
      if previous_order.fulfillment_method = 'pickup' and payload->>'expectedDate' is not null then return null; end if;
      if previous_order.status <> 'requested' and previous_order.scheduled_at is distinct from schedule then return null; end if;
    end if;
  end if;

  result_id := hq_supply_apply(target_store, actor, operation, payload);
  if result_id is null then return null; end if;

  if operation = 'order' and previous_order.id is null then
    update hq_supply_orders set fulfillment_method = method, preferred_at = preference where id = result_id;
  elsif operation = 'accept' and previous_order.status = 'requested' then
    update hq_supply_orders set scheduled_at = schedule where id = result_id and status = 'accepted';
  end if;
  return result_id;
end
$$;

-- Native OS HQ supply notifications. Store phone-alert registration and data are separate.
create table if not exists hq_supply_push_devices (
  installation_id uuid primary key,
  employee_id uuid not null references employees(id) on delete cascade,
  session_id uuid not null references employee_sessions(id) on delete cascade,
  scope_store_id uuid references stores(id) on delete cascade,
  token text not null check (length(token) between 20 and 4096),
  token_hash text not null unique,
  binding_id uuid not null default gen_random_uuid(),
  revoked_at timestamptz
);

-- The owner permission is locked on; manager is allowed unless disabled explicitly.
-- Mirror module.hq_supply_orders in lib/role-permissions.ts; check current DB state at send time.
create or replace view hq_supply_push_active_sessions as
select s.id as session_id, e.id as employee_id
from employee_sessions s
join employees e on e.id = s.employee_id
where s.revoked_at is null and s.expires_at > now()
  and e.status = 'active' and e.session_version = s.session_version
  and (e.role = 'owner' or (e.role = 'manager' and not exists (
    select 1 from role_permissions p
    where p.role = 'manager' and p.permission_key = 'module.hq_supply_orders' and not p.is_enabled
  )));

create table if not exists hq_supply_push_outbox (
  order_id uuid primary key references hq_supply_orders(id) on delete cascade,
  created_at timestamptz not null default now(),
  fanout_at timestamptz
);
create index if not exists hq_supply_push_outbox_due_idx
  on hq_supply_push_outbox(created_at) where fanout_at is null;
create index if not exists hq_supply_push_outbox_retention_idx on hq_supply_push_outbox(created_at);

create table if not exists hq_supply_push_deliveries (
  order_id uuid not null references hq_supply_push_outbox(order_id) on delete cascade,
  installation_id uuid not null references hq_supply_push_devices(installation_id) on delete cascade,
  binding_id uuid not null,
  -- A replacement worker can recover a crashed claim without overwriting the replacement.
  claim_id uuid,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  finished_at timestamptz,
  primary key (order_id, installation_id)
);
create index if not exists hq_supply_push_delivery_due_idx
  on hq_supply_push_deliveries(next_attempt_at) where finished_at is null and attempts < 3;
create unique index if not exists hq_supply_push_delivery_claim_idx
  on hq_supply_push_deliveries(claim_id) where claim_id is not null;
create index if not exists hq_supply_push_device_session_idx on hq_supply_push_devices(session_id);
create index if not exists hq_supply_push_delivery_installation_idx on hq_supply_push_deliveries(installation_id);

create or replace function hq_supply_enqueue_new_order_push() returns trigger language plpgsql as $$
begin
  if current_setting('foundr1.hq_supply_push', true) = 'on' then
    insert into hq_supply_push_outbox(order_id) values (new.id) on conflict do nothing;
  end if;
  return new;
end
$$;

drop trigger if exists hq_supply_enqueue_new_order_push on hq_supply_orders;
create trigger hq_supply_enqueue_new_order_push after insert on hq_supply_orders
for each row when (new.status = 'requested') execute function hq_supply_enqueue_new_order_push();

-- Enable the insert trigger only for production app writes with the feature enabled.
-- Set the flag only within this transaction and restore its previous value after the call.
create or replace function hq_supply_order_with_push(target_store uuid, actor uuid, payload jsonb)
returns uuid language plpgsql as $$
declare
  previous_push text := current_setting('foundr1.hq_supply_push', true);
  result_id uuid;
begin
  perform set_config('foundr1.hq_supply_push', 'on', true);
  result_id := hq_supply_apply_with_schedule(target_store, actor, 'order', payload);
  perform set_config('foundr1.hq_supply_push', coalesce(previous_push, ''), true);
  return result_id;
end
$$;

alter table hq_supply_orders
  add column if not exists revision integer not null default 0 check (revision >= 0),
  add column if not exists close_reason text check (close_reason in ('cancelled', 'replaced')),
  add column if not exists replaces_order_id uuid references hq_supply_orders(id);

alter table hq_supply_order_items
  add column if not exists effective_quantity integer check (effective_quantity between 0 and 999);

create table if not exists hq_supply_order_changes (
  id uuid primary key,
  order_id uuid not null references hq_supply_orders(id),
  source text not null check (source in ('store', 'headquarters')),
  kind text not null check (kind in ('amend', 'cancel', 'replace')),
  reason text not null check (length(btrim(reason)) between 1 and 240),
  lines jsonb not null check (jsonb_typeof(lines) = 'array'),
  request_payload jsonb not null,
  status text not null check (status in ('pending', 'applied', 'rejected')),
  requested_by uuid references employees(id) on delete set null,
  requested_at timestamptz not null default clock_timestamp(),
  expected_revision integer not null check (expected_revision >= 0),
  resolved_by uuid references employees(id) on delete set null,
  resolved_at timestamptz,
  resolution_reason text,
  replacement_order_id uuid references hq_supply_orders(id),
  check ((status = 'pending') = (resolved_at is null))
);
create index if not exists hq_supply_order_changes_order_idx
  on hq_supply_order_changes(order_id, requested_at desc);
create unique index if not exists hq_supply_order_changes_pending_idx
  on hq_supply_order_changes(order_id) where status = 'pending';
create unique index if not exists hq_supply_orders_replaces_idx
  on hq_supply_orders(replaces_order_id) where replaces_order_id is not null;

-- Plans describe only quantities still awaiting handover. Actual handovers and
-- store confirmations remain immutable records in hq_supply_deliveries.
create table if not exists hq_supply_delivery_plans (
  id uuid primary key default gen_random_uuid(),
  order_item_id uuid not null references hq_supply_order_items(id),
  scheduled_at timestamp without time zone,
  quantity integer not null check (quantity between 1 and 999)
);
create index if not exists hq_supply_delivery_plans_item_idx
  on hq_supply_delivery_plans(order_item_id, scheduled_at, id);

-- Enforce the effective quantity for old and new app deployments alike. A
-- pending handover reserves its whole quantity until the store confirms it.
create or replace function hq_supply_guard_delivery_insert() returns trigger language plpgsql as $$
declare
  target_store uuid;
  order_row hq_supply_orders%rowtype;
  item_row hq_supply_order_items%rowtype;
  accounted integer;
  unplanned integer;
  consumed integer;
  plan_row hq_supply_delivery_plans%rowtype;
begin
  select o.store_id into target_store from hq_supply_order_items i
    join hq_supply_orders o on o.id = i.order_id where i.id = new.order_item_id;
  if target_store is null then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));

  select * into item_row from hq_supply_order_items where id = new.order_item_id;
  select * into order_row from hq_supply_orders where id = item_row.order_id;
  select coalesce(sum(coalesce(received_quantity, quantity)), 0)::integer into accounted
    from hq_supply_deliveries where order_item_id = item_row.id;
  if order_row.status <> 'accepted' or order_row.close_reason is not null
    or new.quantity > coalesce(item_row.effective_quantity, item_row.accepted_quantity, item_row.requested_quantity) - accounted then
    raise exception 'hq_supply_quantity_changed' using errcode = 'P0001';
  end if;

  unplanned := new.quantity;
  for plan_row in select * from hq_supply_delivery_plans where order_item_id = item_row.id
    order by scheduled_at nulls last, id for update
  loop
    exit when unplanned = 0;
    consumed := least(unplanned, plan_row.quantity);
    if consumed = plan_row.quantity then
      delete from hq_supply_delivery_plans where id = plan_row.id;
    else
      update hq_supply_delivery_plans set quantity = quantity - consumed where id = plan_row.id;
    end if;
    unplanned := unplanned - consumed;
  end loop;
  return new;
end
$$;

drop trigger if exists hq_supply_guard_delivery_insert on hq_supply_deliveries;
create trigger hq_supply_guard_delivery_insert before insert on hq_supply_deliveries
for each row execute function hq_supply_guard_delivery_insert();

create or replace function hq_supply_change_action(target_store uuid, actor uuid, operation text, payload jsonb)
returns uuid language plpgsql as $$
declare
  order_row hq_supply_orders%rowtype;
  item_row hq_supply_order_items%rowtype;
  change_row hq_supply_order_changes%rowtype;
  delivery_row hq_supply_deliveries%rowtype;
  line jsonb;
  batch jsonb;
  change_lines jsonb;
  request_document jsonb;
  action_id uuid;
  target_order_id uuid;
  target_item_id uuid;
  replacement_id uuid;
  replacement_item_id uuid;
  mode text;
  change_reason text;
  decision text;
  scheduled timestamp without time zone;
  expected integer;
  expected_status text;
  accounted integer;
  requested integer;
  batch_quantity integer;
  remaining integer;
  total_remaining integer := 0;
  total_effective integer := 0;
  new_order_items jsonb := '[]'::jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  perform 1 from stores where id = target_store and status = 'active' for share;
  if not found then return null; end if;

  if operation = 'ship' then
    target_item_id := (payload->>'itemId')::uuid;
    action_id := (payload->>'requestId')::uuid;
    requested := (payload->>'quantity')::integer;
    select * into item_row from hq_supply_order_items where id = target_item_id;
    select * into order_row from hq_supply_orders where id = item_row.order_id and store_id = target_store;
    if not found then return null; end if;
    select * into delivery_row from hq_supply_deliveries d where d.request_id = action_id;
    if found then
      if delivery_row.order_item_id = target_item_id and delivery_row.quantity = requested and delivery_row.shipped_by = actor then
        return delivery_row.id;
      end if;
      return null;
    end if;
    if order_row.status <> 'accepted' or order_row.close_reason is not null or requested not between 1 and 999 then return null; end if;
    select coalesce(sum(coalesce(received_quantity, quantity)), 0)::integer into accounted
      from hq_supply_deliveries where order_item_id = target_item_id;
    if requested > coalesce(item_row.effective_quantity, item_row.accepted_quantity, item_row.requested_quantity) - accounted then
      return null;
    end if;
    insert into hq_supply_deliveries(order_item_id, request_id, quantity, shipped_by)
      values (target_item_id, action_id, requested, actor) returning id into action_id;
    return action_id;
  end if;

  if operation = 'resolveChange' then
    action_id := (payload->>'changeId')::uuid;
    decision := payload->>'decision';
    if decision is null or decision not in ('approve', 'reject') then return null; end if;
    select c.* into change_row from hq_supply_order_changes c
      join hq_supply_orders o on o.id = c.order_id
      where c.id = action_id and o.store_id = target_store and c.source = 'store';
    if not found then return null; end if;
    if change_row.status <> 'pending' then
      if (decision = 'approve' and change_row.status = 'applied') or (decision = 'reject' and change_row.status = 'rejected') then
        return action_id;
      end if;
      return null;
    end if;
    if decision = 'reject' then
      update hq_supply_order_changes set status = 'rejected', resolved_by = actor, resolved_at = clock_timestamp()
        where id = action_id;
      return action_id;
    end if;
    target_order_id := change_row.order_id;
    mode := change_row.kind;
    change_reason := change_row.reason;
    expected := change_row.expected_revision;
    expected_status := change_row.request_payload->>'expectedStatus';
    change_lines := change_row.lines;
    request_document := change_row.request_payload;
  elsif operation in ('requestChange', 'applyChange') then
    action_id := (payload->>'requestId')::uuid;
    target_order_id := (payload->>'orderId')::uuid;
    mode := payload->>'mode';
    change_reason := btrim(payload->>'reason');
    expected := (payload->>'expectedRevision')::integer;
    expected_status := payload->>'expectedStatus';
    change_lines := payload->'items';
    if action_id is null or target_order_id is null or mode is null or mode not in ('amend', 'cancel', 'replace')
      or change_reason is null or length(change_reason) not between 1 and 240 or expected is null or expected < 0
      or expected_status is null or expected_status not in ('requested', 'accepted')
      or jsonb_typeof(change_lines) is distinct from 'array' then return null; end if;
    request_document := jsonb_build_object('orderId', target_order_id, 'requestId', action_id, 'mode', mode,
      'reason', change_reason, 'expectedRevision', expected, 'expectedStatus', expected_status, 'items', change_lines);
    select c.* into change_row from hq_supply_order_changes c join hq_supply_orders o on o.id = c.order_id
      where c.id = action_id and o.store_id = target_store;
    if found then
      if change_row.order_id = target_order_id and change_row.requested_by = actor and change_row.request_payload = request_document
        and change_row.source = (case when operation = 'requestChange' then 'store' else 'headquarters' end) then
        return action_id;
      end if;
      return null;
    end if;
  else
    return null;
  end if;

  select * into order_row from hq_supply_orders o where o.id = target_order_id and o.store_id = target_store;
  if not found or order_row.close_reason is not null or order_row.status = 'declined'
    or order_row.revision <> expected or order_row.status <> expected_status then return null; end if;
  if jsonb_array_length(change_lines) <> (select count(*) from hq_supply_order_items i where i.order_id = target_order_id)
    or (select count(distinct entry->>'itemId') from jsonb_array_elements(change_lines) entry) <> jsonb_array_length(change_lines)
    then return null; end if;

  -- The accounted snapshot protects both confirmed receipts and handovers still
  -- awaiting confirmation. A changed receipt invalidates an older proposal.
  for line in select value from jsonb_array_elements(change_lines)
  loop
    target_item_id := (line->>'itemId')::uuid;
    select * into item_row from hq_supply_order_items i where i.id = target_item_id and i.order_id = target_order_id;
    if not found or jsonb_typeof(line->'batches') is distinct from 'array'
      or coalesce(line->>'accountedQuantity', '') !~ '^[0-9]{1,3}$' then return null; end if;
    if jsonb_array_length(line->'batches') > 12 then return null; end if;
    select coalesce(sum(coalesce(received_quantity, quantity)), 0)::integer into accounted
      from hq_supply_deliveries where order_item_id = target_item_id;
    if accounted <> (line->>'accountedQuantity')::integer then return null; end if;
    remaining := 0;
    for batch in select value from jsonb_array_elements(line->'batches')
    loop
      if coalesce(batch->>'quantity', '') !~ '^[0-9]{1,3}$' then return null; end if;
      batch_quantity := (batch->>'quantity')::integer;
      if batch_quantity < 1 then return null; end if;
      if batch->>'scheduledAt' is not null then
        if batch->>'scheduledAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$' then return null; end if;
        scheduled := (batch->>'scheduledAt')::timestamp;
        if to_char(scheduled, 'YYYY-MM-DD"T"HH24:MI') <> batch->>'scheduledAt' then return null; end if;
      end if;
      remaining := remaining + batch_quantity;
    end loop;
    if remaining + (case when mode = 'replace' then 0 else accounted end) > 999
      or (mode = 'cancel' and remaining <> 0) then return null; end if;
    total_remaining := total_remaining + remaining;
    total_effective := total_effective + accounted + remaining;
    if mode = 'replace' and remaining > 0 then
      new_order_items := new_order_items || jsonb_build_array(jsonb_build_object(
        'productId', item_row.product_id, 'quantity', remaining, 'unitPrice', item_row.unit_price, 'unit', item_row.unit));
    end if;
  end loop;
  if mode = 'replace' and (total_remaining = 0 or exists (
    select 1 from hq_supply_orders o where o.store_id = target_store and o.request_id = action_id
  )) then return null; end if;

  if operation = 'requestChange' then
    if exists (select 1 from hq_supply_order_changes c where c.order_id = target_order_id and c.status = 'pending') then return null; end if;
    insert into hq_supply_order_changes(id, order_id, source, kind, reason, lines, request_payload, status, requested_by, expected_revision)
      values (action_id, target_order_id, 'store', mode, change_reason, change_lines, request_document, 'pending', actor, expected);
    return action_id;
  end if;

  if mode = 'replace' then
    insert into hq_supply_orders(store_id, requested_by, request_id, request_items, status, fulfillment_method,
      confirmed_by, confirmed_at, revision, replaces_order_id)
      values (target_store, coalesce(order_row.requested_by, actor), action_id, new_order_items, 'accepted', order_row.fulfillment_method,
        actor, clock_timestamp(), 1, target_order_id) returning id into replacement_id;
  end if;

  delete from hq_supply_delivery_plans p using hq_supply_order_items i where p.order_item_id = i.id and i.order_id = target_order_id;
  for line in select value from jsonb_array_elements(change_lines)
  loop
    target_item_id := (line->>'itemId')::uuid;
    accounted := (line->>'accountedQuantity')::integer;
    select coalesce(sum((b->>'quantity')::integer), 0)::integer into remaining from jsonb_array_elements(line->'batches') b;
    select * into item_row from hq_supply_order_items i where i.id = target_item_id;
    update hq_supply_order_items i
      set effective_quantity = accounted + case when mode = 'amend' then remaining else 0 end
      where i.id = target_item_id;
    if mode = 'replace' and remaining > 0 then
      insert into hq_supply_order_items(order_id, product_id, name, unit, unit_price, requested_quantity, accepted_quantity, effective_quantity)
        values (replacement_id, item_row.product_id, item_row.name, item_row.unit, item_row.unit_price, remaining, remaining, remaining)
        returning id into replacement_item_id;
    end if;
    if mode = 'amend' or (mode = 'replace' and remaining > 0) then
      for batch in select value from jsonb_array_elements(line->'batches')
      loop
        insert into hq_supply_delivery_plans(order_item_id, scheduled_at, quantity)
          values (case when mode = 'amend' then target_item_id else replacement_item_id end,
            (batch->>'scheduledAt')::timestamp, (batch->>'quantity')::integer);
      end loop;
    end if;
  end loop;

  update hq_supply_orders o set revision = revision + 1,
    close_reason = case mode when 'cancel' then 'cancelled' when 'replace' then 'replaced' else null end,
    status = case when order_row.status = 'requested' then
      case when mode = 'amend' and total_effective > 0 then 'accepted' else 'declined' end else o.status end,
    confirmed_by = case when order_row.status = 'requested' then actor else o.confirmed_by end,
    confirmed_at = case when order_row.status = 'requested' then clock_timestamp() else o.confirmed_at end
    where o.id = target_order_id;

  if operation = 'applyChange' then
    update hq_supply_order_changes c set status = 'rejected', resolved_by = actor, resolved_at = clock_timestamp(),
      resolution_reason = 'superseded_by_headquarters' where c.order_id = target_order_id and c.status = 'pending';
    insert into hq_supply_order_changes(id, order_id, source, kind, reason, lines, request_payload, status,
      requested_by, expected_revision, resolved_by, resolved_at, replacement_order_id)
      values (action_id, target_order_id, 'headquarters', mode, change_reason, change_lines, request_document, 'applied',
        actor, expected, actor, clock_timestamp(), replacement_id);
  else
    update hq_supply_order_changes set status = 'applied', resolved_by = actor, resolved_at = clock_timestamp(),
      replacement_order_id = replacement_id where id = action_id;
  end if;
  return action_id;
end
$$;

create index if not exists hq_supply_notification_source_idx on os_notifications(source_key);

-- Default preserves registrations created by already published OS clients.
alter table hq_supply_push_devices
  add column if not exists surface text not null default 'os' check (surface in ('os', 'store')),
  add column if not exists last_test_at timestamptz;

-- Inbox visibility is independent of whether any phone is enrolled or push is enabled.
-- Store inbox rows belong to scoped franchise managers; HQ inbox rows use HQ rights.
create or replace function hq_supply_notice_recipients(target_store uuid, target_surface text)
returns table(employee_id uuid) language sql stable as $$
  select e.id from employees e join stores s on s.id = target_store and s.status = 'active'
  where e.status = 'active' and (
    (target_surface = 'os' and (
      e.role = 'owner' or (e.role = 'manager' and not exists (
        select 1 from role_permissions p
        where p.role = e.role and p.permission_key = 'module.hq_supply_orders' and not p.is_enabled
      ))
    ))
    or (target_surface = 'store' and e.role in ('store_owner', 'store_manager')
      and not exists (
        select 1 from role_permissions p where p.role = e.role and p.permission_key = 'module.orders' and not p.is_enabled
      ) and exists (
        select 1 from employee_scopes scope
        where scope.employee_id = e.id and scope.scope_type = 'store' and scope.store_id = target_store
      )
    )
  )
$$;

-- The existing INSERT trigger applies equally to old and new app writers.
-- Completed/replayed old orders never fire it, so this creates no historical backfill.
create or replace function hq_supply_enqueue_new_order_push() returns trigger language plpgsql as $$
begin
  insert into os_notifications(recipient_employee_id, notification_type, title, message, href, source_key)
  select recipient.employee_id, 'hq_supply_order', '本部発注', '新しい発注が届きました。',
    '/os/supply-orders?storeId=' || new.store_id::text || '&orderId=' || new.id::text, 'hq-supply-order:' || new.id::text
  from hq_supply_notice_recipients(new.store_id, 'os') recipient
  on conflict (recipient_employee_id, source_key) where source_key <> '' do nothing;
  if current_setting('foundr1.hq_supply_push', true) = 'on' then
    insert into hq_supply_push_outbox(order_id) values (new.id) on conflict do nothing;
  end if;
  return new;
end
$$;

-- The Store enrollment is independent of customer-order geofence/away alerts.
-- Mirror module.orders defaults/owner lock and getSessionStoreScope on every send.
create or replace view hq_supply_push_active_store_sessions as
select s.id as session_id, e.id as employee_id, store.id as store_id
from employee_sessions s
join employees e on e.id = s.employee_id
join stores store on store.status = 'active'
where s.revoked_at is null and s.expires_at > now()
  and e.status = 'active' and e.session_version = s.session_version
  and e.role in ('owner', 'manager', 'store_owner', 'store_manager')
  and (e.role = 'owner' or not exists (
    select 1 from role_permissions p where p.role = e.role and p.permission_key = 'module.orders' and not p.is_enabled
  ))
  and (e.role in ('owner', 'manager') or exists (
    select 1 from employee_scopes scope
    where scope.employee_id = e.id and scope.scope_type = 'store' and scope.store_id = store.id
  ));

create or replace view hq_supply_push_eligible_devices as
select d.* from hq_supply_push_devices d
join hq_supply_push_active_sessions a on a.employee_id = d.employee_id and a.session_id = d.session_id
where d.surface = 'os' and d.revoked_at is null
union all
select d.* from hq_supply_push_devices d
join hq_supply_push_active_store_sessions a on a.employee_id = d.employee_id and a.session_id = d.session_id
  and a.store_id = d.scope_store_id
where d.surface = 'store' and d.revoked_at is null;

-- Preserve original new-order deliveries, including completed/claimed retry state.
alter table hq_supply_push_deliveries
  add column if not exists provider_outcome text
    check (provider_outcome in ('pending', 'sending', 'sent', 'retry', 'failed', 'expired', 'skipped')),
  add column if not exists error_code text check (length(error_code) <= 80),
  add column if not exists last_attempt_at timestamptz;
alter table hq_supply_push_deliveries alter column provider_outcome set default 'pending';

create table if not exists hq_supply_change_push_outbox (
  change_id uuid primary key references hq_supply_order_changes(id) on delete cascade,
  event_type text not null check (event_type in ('hq_supply_change_requested', 'hq_supply_change_applied')),
  created_at timestamptz not null default now(),
  fanout_at timestamptz
);
create index if not exists hq_supply_change_push_outbox_due_idx
  on hq_supply_change_push_outbox(created_at) where fanout_at is null;
create index if not exists hq_supply_change_push_outbox_retention_idx on hq_supply_change_push_outbox(created_at);

create table if not exists hq_supply_change_push_deliveries (
  change_id uuid not null references hq_supply_change_push_outbox(change_id) on delete cascade,
  installation_id uuid not null references hq_supply_push_devices(installation_id) on delete cascade,
  binding_id uuid not null,
  claim_id uuid,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  finished_at timestamptz,
  provider_outcome text not null default 'pending'
    check (provider_outcome in ('pending', 'sending', 'sent', 'retry', 'failed', 'expired', 'skipped')),
  error_code text check (length(error_code) <= 80),
  last_attempt_at timestamptz,
  primary key (change_id, installation_id)
);
create index if not exists hq_supply_change_push_delivery_due_idx
  on hq_supply_change_push_deliveries(next_attempt_at) where finished_at is null and attempts < 3;
create unique index if not exists hq_supply_change_push_delivery_claim_idx
  on hq_supply_change_push_deliveries(claim_id) where claim_id is not null;
create index if not exists hq_supply_change_push_delivery_installation_idx
  on hq_supply_change_push_deliveries(installation_id);

create or replace function hq_supply_enqueue_change_push() returns trigger language plpgsql as $$
declare
  event_type text;
  target_store uuid;
  target_surface text;
begin
  if new.source = 'store' and new.status = 'pending' then
    event_type := 'hq_supply_change_requested';
    target_surface := 'os';
  elsif new.source = 'headquarters' and new.status = 'applied' then
    event_type := 'hq_supply_change_applied';
    target_surface := 'store';
  else
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.source = new.source and old.status = new.status then return new; end if;
  end if;
  select store_id into target_store from hq_supply_orders where id = new.order_id;
  insert into os_notifications(recipient_employee_id, notification_type, title, message, href, source_key)
  select recipient.employee_id, event_type, '本部発注',
    case when target_surface = 'os' then '発注の変更申請が届きました。'
      else '本部が発注内容を変更しました。確認してください。' end,
    '/' || target_surface || '/supply-orders?storeId=' || target_store::text || '&orderId=' || new.order_id::text,
    'hq-supply-change:' || new.id::text
  from hq_supply_notice_recipients(target_store, target_surface) recipient
  on conflict (recipient_employee_id, source_key) where source_key <> '' do nothing;
  if current_setting('foundr1.hq_supply_change_push', true) = 'on' then
    insert into hq_supply_change_push_outbox(change_id, event_type) values (new.id, event_type)
      on conflict do nothing;
  end if;
  return new;
end
$$;

drop trigger if exists hq_supply_enqueue_change_push on hq_supply_order_changes;
create trigger hq_supply_enqueue_change_push after insert or update on hq_supply_order_changes
for each row execute function hq_supply_enqueue_change_push();

-- Old server deployments still use hq_supply_change_action unchanged. A feature-disabled
-- writer does not enqueue, and no historical requests are backfilled at migration time.
create or replace function hq_supply_change_with_push(target_store uuid, actor uuid, operation text, payload jsonb)
returns uuid language plpgsql as $$
declare
  previous_push text := current_setting('foundr1.hq_supply_change_push', true);
  result_id uuid;
begin
  perform set_config('foundr1.hq_supply_change_push', 'on', true);
  result_id := hq_supply_change_action(target_store, actor, operation, payload);
  perform set_config('foundr1.hq_supply_change_push', coalesce(previous_push, ''), true);
  return result_id;
end
$$;

begin;

-- Actual order time remains created_at; entry/audit time is separate. Do not
-- stamp legacy records with the migration clock: readers fall back to created_at.
alter table hq_supply_orders
  add column if not exists source text not null default 'store' check (source in ('store', 'headquarters_manual')),
  add column if not exists entered_at timestamptz,
  add column if not exists entered_by uuid references employees(id) on delete set null,
  add column if not exists manual_reason text check (manual_reason is null or length(btrim(manual_reason)) between 1 and 240),
  add column if not exists manual_request jsonb check (manual_request is null or jsonb_typeof(manual_request) = 'object');
alter table hq_supply_orders alter column entered_at set default clock_timestamp();

-- Explicit actual handover/receipt times must not impersonate the moment an
-- operator entered the record. Old rows retain NULL and their original clocks.
alter table hq_supply_deliveries
  add column if not exists shipped_recorded_at timestamptz,
  add column if not exists received_recorded_at timestamptz;
alter table hq_supply_deliveries alter column shipped_recorded_at set default clock_timestamp();

-- The API and schedules use Japanese local minute inputs, regardless of the
-- connection's timezone. Reject normalized/overflow dates instead of guessing.
create or replace function hq_supply_jst_minute(value text)
returns timestamptz language plpgsql immutable strict as $$
declare
  local_time timestamp without time zone;
begin
  if value !~ '^[2-9][0-9]{3}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]$' then return null; end if;
  local_time := value::timestamp without time zone;
  if to_char(local_time, 'YYYY-MM-DD"T"HH24:MI') <> value then return null; end if;
  return local_time at time zone 'Asia/Tokyo';
exception when invalid_datetime_format or datetime_field_overflow then
  return null;
end
$$;

-- Called only after current HQ permission and target-store authorization.
-- Enter the outside-system agreement already accepted; the existing new-order
-- notification trigger runs only for INSERT status=requested, so this emits none.
create or replace function hq_supply_manual_order(target_store uuid, actor uuid, payload jsonb)
returns uuid language plpgsql as $$
declare
  previous_order hq_supply_orders%rowtype;
  result_id uuid;
  entry_time timestamptz := clock_timestamp();
  actual_order_time timestamptz;
  schedule_time timestamptz;
  method text := payload->>'fulfillmentMethod';
  reason text := nullif(btrim(payload->>'reason'), '');
  canonical_items jsonb;
  request_document jsonb;
  expected_lines integer;
  actual_lines integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  perform 1 from stores where id = target_store and status = 'active' for share;
  if not found then return null; end if;
  if actor is null or method is null or method not in ('pickup', 'delivery')
    or coalesce(payload->>'requestId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or jsonb_typeof(payload->'items') is distinct from 'array'
    or (payload->>'reason' is not null and jsonb_typeof(payload->'reason') <> 'string')
    or length(coalesce(reason, '')) > 240 then return null; end if;
  expected_lines := jsonb_array_length(payload->'items');
  if expected_lines not between 1 and 100 then return null; end if;
  if exists (
    select 1 from jsonb_array_elements(payload->'items') entry
    where jsonb_typeof(entry) is distinct from 'object'
      or coalesce(entry->>'productId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or jsonb_typeof(entry->'quantity') is distinct from 'number'
      or coalesce(entry->>'quantity', '') !~ '^[1-9][0-9]{0,2}$'
      or jsonb_typeof(entry->'unitPrice') is distinct from 'number'
      or coalesce(entry->>'unitPrice', '') !~ '^[1-9][0-9]{0,8}$'
      or jsonb_typeof(entry->'unit') is distinct from 'string'
      or length(btrim(coalesce(entry->>'unit', ''))) not between 1 and 200
  ) then return null; end if;
  if exists (
    select 1 from jsonb_array_elements(payload->'items') entry
    where (entry->>'unitPrice')::integer > 100000000
  ) or (
    select count(distinct (entry->>'productId')::uuid) from jsonb_array_elements(payload->'items') entry
  ) <> expected_lines then return null; end if;

  actual_order_time := case when payload->>'orderedAt' is null then entry_time
    else hq_supply_jst_minute(payload->>'orderedAt') end;
  schedule_time := hq_supply_jst_minute(payload->>'scheduledAt');
  if actual_order_time is null or actual_order_time > clock_timestamp()
    or (payload->>'scheduledAt' is not null and schedule_time is null) then return null; end if;

  select jsonb_agg(jsonb_build_object(
      'productId', (entry->>'productId')::uuid, 'quantity', (entry->>'quantity')::integer,
      'unitPrice', (entry->>'unitPrice')::integer, 'unit', entry->>'unit'
    ) order by (entry->>'productId')::uuid)
    into canonical_items from jsonb_array_elements(payload->'items') entry;
  request_document := jsonb_build_object('items', canonical_items, 'orderedAt', payload->>'orderedAt',
    'fulfillmentMethod', method, 'scheduledAt', payload->>'scheduledAt', 'reason', reason);
  select * into previous_order from hq_supply_orders
    where store_id = target_store and request_id = (payload->>'requestId')::uuid;
  if found then
    if previous_order.source = 'headquarters_manual' and previous_order.entered_by = actor
      and previous_order.manual_request = request_document then return previous_order.id; end if;
    return null;
  end if;

  perform 1 from products p where p.id in (
    select (entry->>'productId')::uuid from jsonb_array_elements(canonical_items) entry
  ) order by p.id for share;
  insert into hq_supply_orders(store_id, requested_by, request_id, request_items, status,
    fulfillment_method, scheduled_at, confirmed_by, confirmed_at, created_at,
    source, entered_at, entered_by, manual_reason, manual_request)
  values (target_store, actor, (payload->>'requestId')::uuid, canonical_items, 'accepted',
    method, schedule_time at time zone 'Asia/Tokyo', actor, entry_time, actual_order_time,
    'headquarters_manual', entry_time, actor, reason, request_document)
  returning id into result_id;

  insert into hq_supply_order_items(order_id, product_id, name, unit, unit_price,
    requested_quantity, accepted_quantity, effective_quantity)
  select result_id, p.product_id, p.name, offer.unit, offer.unit_price,
    (entry->>'quantity')::integer, (entry->>'quantity')::integer, (entry->>'quantity')::integer
  from jsonb_array_elements(canonical_items) entry
  join hq_supply_offers offer on offer.store_id = target_store and offer.product_id = (entry->>'productId')::uuid
  join hq_supply_eligible_products(target_store) p on p.product_id = offer.product_id and p.unit = offer.unit
  where offer.active and offer.unit_price = (entry->>'unitPrice')::integer and offer.unit = entry->>'unit';
  get diagnostics actual_lines = row_count;
  if actual_lines <> expected_lines then
    raise exception 'hq_supply_catalog_changed' using errcode = 'P0001';
  end if;
  return result_id;
end
$$;

-- Explicit event times only. Omitted/null input delegates to the original writer,
-- retaining its full-precision clock and legacy replay behavior.
create or replace function hq_supply_record_delivery(target_store uuid, actor uuid, operation text, payload jsonb)
returns uuid language plpgsql as $$
declare
  delivery_row hq_supply_deliveries%rowtype;
  result_id uuid;
  target_id uuid;
  event_request_id uuid;
  event_quantity integer;
  actual_time timestamptz;
begin
  if operation not in ('ship', 'receive') then return null; end if;
  if operation = 'ship' and payload->>'shippedAt' is null then
    return hq_supply_change_action(target_store, actor, operation, payload);
  elsif operation = 'receive' and payload->>'receivedAt' is null then
    return hq_supply_apply(target_store, actor, operation, payload);
  end if;

  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  perform 1 from stores where id = target_store and status = 'active' for share;
  if not found then return null; end if;
  if coalesce(payload->>'quantity', '') !~ '^[0-9]{1,3}$' then return null; end if;
  event_quantity := (payload->>'quantity')::integer;
  actual_time := hq_supply_jst_minute(payload->>(case when operation = 'ship' then 'shippedAt' else 'receivedAt' end));
  if actual_time is null or actual_time > clock_timestamp() then return null; end if;

  if operation = 'ship' then
    if event_quantity not between 1 and 999 then return null; end if;
    target_id := (payload->>'itemId')::uuid;
    event_request_id := (payload->>'requestId')::uuid;
    select * into delivery_row from hq_supply_deliveries d where d.request_id = event_request_id for update;
    if found then
      if delivery_row.order_item_id = target_id and delivery_row.quantity = event_quantity and delivery_row.shipped_by = actor
        and delivery_row.shipped_at = actual_time and exists (
          select 1 from hq_supply_order_items i join hq_supply_orders o on o.id = i.order_id
          where i.id = target_id and o.store_id = target_store
        ) then return delivery_row.id; end if;
      return null;
    end if;
    -- The original writer and insert guard own remaining-quantity, closed-order
    -- and plan-consumption rules. Only this new, still-locked row gets actual time.
    result_id := hq_supply_change_action(target_store, actor, operation, payload);
    if result_id is null then return null; end if;
    update hq_supply_deliveries d set shipped_at = actual_time,
      shipped_recorded_at = coalesce(d.shipped_recorded_at, clock_timestamp())
      where d.id = result_id;
    return result_id;
  end if;

  target_id := (payload->>'deliveryId')::uuid;
  select d.* into delivery_row from hq_supply_deliveries d
    join hq_supply_order_items i on i.id = d.order_item_id
    join hq_supply_orders o on o.id = i.order_id
    where d.id = target_id and o.store_id = target_store for update of d;
  if not found or event_quantity > delivery_row.quantity then return null; end if;
  if actual_time < (date_trunc('minute', delivery_row.shipped_at at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo')
    then return null; end if;
  -- An existing full-precision handover at 10:00:40 and a user selecting 10:00
  -- refer to the same minute. Preserve chronology by retaining the later instant.
  actual_time := greatest(actual_time, delivery_row.shipped_at);
  if actual_time > clock_timestamp() then return null; end if;
  if delivery_row.received_at is not null then
    if delivery_row.received_quantity = event_quantity and delivery_row.received_by = actor
      and delivery_row.received_at = actual_time then return delivery_row.id; end if;
    return null;
  end if;
  if exists (select 1 from hq_supply_invoice_deliveries where delivery_id = target_id) then return null; end if;
  result_id := hq_supply_apply(target_store, actor, operation, payload);
  if result_id is null then return null; end if;
  -- We checked it was unconfirmed before calling the original receipt writer.
  -- Replays and issued invoice records never enter this update.
  update hq_supply_deliveries d set received_at = actual_time, received_recorded_at = clock_timestamp()
    where d.id = result_id;
  -- No existing invoice is changed. Backdated, still-unbilled receipts retain the
  -- established cutoff rule and are collected by the next eligible invoice.
  return result_id;
end
$$;

commit;

begin;

alter table hq_supply_order_changes
  drop constraint if exists hq_supply_order_changes_reason_check,
  add constraint hq_supply_order_changes_reason_check
    check (length(btrim(reason)) <= 240 and (source = 'headquarters' or btrim(reason) <> ''));

create or replace function hq_supply_change_action(target_store uuid, actor uuid, operation text, payload jsonb)
returns uuid language plpgsql as $$
declare
  order_row hq_supply_orders%rowtype;
  item_row hq_supply_order_items%rowtype;
  change_row hq_supply_order_changes%rowtype;
  delivery_row hq_supply_deliveries%rowtype;
  line jsonb;
  batch jsonb;
  change_lines jsonb;
  request_document jsonb;
  action_id uuid;
  target_order_id uuid;
  target_item_id uuid;
  replacement_id uuid;
  replacement_item_id uuid;
  mode text;
  change_reason text;
  decision text;
  scheduled timestamp without time zone;
  expected integer;
  expected_status text;
  accounted integer;
  requested integer;
  batch_quantity integer;
  remaining integer;
  total_remaining integer := 0;
  total_effective integer := 0;
  new_order_items jsonb := '[]'::jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  perform 1 from stores where id = target_store and status = 'active' for share;
  if not found then return null; end if;

  if operation = 'ship' then
    target_item_id := (payload->>'itemId')::uuid;
    action_id := (payload->>'requestId')::uuid;
    requested := (payload->>'quantity')::integer;
    select * into item_row from hq_supply_order_items where id = target_item_id;
    select * into order_row from hq_supply_orders where id = item_row.order_id and store_id = target_store;
    if not found then return null; end if;
    select * into delivery_row from hq_supply_deliveries d where d.request_id = action_id;
    if found then
      if delivery_row.order_item_id = target_item_id and delivery_row.quantity = requested and delivery_row.shipped_by = actor then
        return delivery_row.id;
      end if;
      return null;
    end if;
    if order_row.status <> 'accepted' or order_row.close_reason is not null or requested not between 1 and 999 then return null; end if;
    select coalesce(sum(coalesce(received_quantity, quantity)), 0)::integer into accounted
      from hq_supply_deliveries where order_item_id = target_item_id;
    if requested > coalesce(item_row.effective_quantity, item_row.accepted_quantity, item_row.requested_quantity) - accounted then
      return null;
    end if;
    insert into hq_supply_deliveries(order_item_id, request_id, quantity, shipped_by)
      values (target_item_id, action_id, requested, actor) returning id into action_id;
    return action_id;
  end if;

  if operation = 'resolveChange' then
    action_id := (payload->>'changeId')::uuid;
    decision := payload->>'decision';
    if decision is null or decision not in ('approve', 'reject') then return null; end if;
    select c.* into change_row from hq_supply_order_changes c
      join hq_supply_orders o on o.id = c.order_id
      where c.id = action_id and o.store_id = target_store and c.source = 'store';
    if not found then return null; end if;
    if change_row.status <> 'pending' then
      if (decision = 'approve' and change_row.status = 'applied') or (decision = 'reject' and change_row.status = 'rejected') then
        return action_id;
      end if;
      return null;
    end if;
    if decision = 'reject' then
      update hq_supply_order_changes set status = 'rejected', resolved_by = actor, resolved_at = clock_timestamp()
        where id = action_id;
      return action_id;
    end if;
    target_order_id := change_row.order_id;
    mode := change_row.kind;
    change_reason := change_row.reason;
    expected := change_row.expected_revision;
    expected_status := change_row.request_payload->>'expectedStatus';
    change_lines := change_row.lines;
    request_document := change_row.request_payload;
  elsif operation in ('requestChange', 'applyChange') then
    action_id := (payload->>'requestId')::uuid;
    target_order_id := (payload->>'orderId')::uuid;
    mode := payload->>'mode';
    change_reason := coalesce(btrim(payload->>'reason'), '');
    expected := (payload->>'expectedRevision')::integer;
    expected_status := payload->>'expectedStatus';
    change_lines := payload->'items';
    if action_id is null or target_order_id is null or mode is null or mode not in ('amend', 'cancel', 'replace')
      or (operation = 'requestChange' and change_reason = '') or length(change_reason) > 240
      or expected is null or expected < 0
      or expected_status is null or expected_status not in ('requested', 'accepted')
      or jsonb_typeof(change_lines) is distinct from 'array' then return null; end if;
    request_document := jsonb_build_object('orderId', target_order_id, 'requestId', action_id, 'mode', mode,
      'reason', change_reason, 'expectedRevision', expected, 'expectedStatus', expected_status, 'items', change_lines);
    select c.* into change_row from hq_supply_order_changes c join hq_supply_orders o on o.id = c.order_id
      where c.id = action_id and o.store_id = target_store;
    if found then
      if change_row.order_id = target_order_id and change_row.requested_by = actor and change_row.request_payload = request_document
        and change_row.source = (case when operation = 'requestChange' then 'store' else 'headquarters' end) then
        return action_id;
      end if;
      return null;
    end if;
  else
    return null;
  end if;

  select * into order_row from hq_supply_orders o where o.id = target_order_id and o.store_id = target_store;
  if not found or order_row.close_reason is not null or order_row.status = 'declined'
    or order_row.revision <> expected or order_row.status <> expected_status then return null; end if;
  if jsonb_array_length(change_lines) <> (select count(*) from hq_supply_order_items i where i.order_id = target_order_id)
    or (select count(distinct entry->>'itemId') from jsonb_array_elements(change_lines) entry) <> jsonb_array_length(change_lines)
    then return null; end if;

  -- The accounted snapshot protects both confirmed receipts and handovers still
  -- awaiting confirmation. A changed receipt invalidates an older proposal.
  for line in select value from jsonb_array_elements(change_lines)
  loop
    target_item_id := (line->>'itemId')::uuid;
    select * into item_row from hq_supply_order_items i where i.id = target_item_id and i.order_id = target_order_id;
    if not found or jsonb_typeof(line->'batches') is distinct from 'array'
      or coalesce(line->>'accountedQuantity', '') !~ '^[0-9]{1,3}$' then return null; end if;
    if jsonb_array_length(line->'batches') > 12 then return null; end if;
    select coalesce(sum(coalesce(received_quantity, quantity)), 0)::integer into accounted
      from hq_supply_deliveries where order_item_id = target_item_id;
    if accounted <> (line->>'accountedQuantity')::integer then return null; end if;
    remaining := 0;
    for batch in select value from jsonb_array_elements(line->'batches')
    loop
      if coalesce(batch->>'quantity', '') !~ '^[0-9]{1,3}$' then return null; end if;
      batch_quantity := (batch->>'quantity')::integer;
      if batch_quantity < 1 then return null; end if;
      if batch->>'scheduledAt' is not null then
        if batch->>'scheduledAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$' then return null; end if;
        scheduled := (batch->>'scheduledAt')::timestamp;
        if to_char(scheduled, 'YYYY-MM-DD"T"HH24:MI') <> batch->>'scheduledAt' then return null; end if;
      end if;
      remaining := remaining + batch_quantity;
    end loop;
    if remaining + (case when mode = 'replace' then 0 else accounted end) > 999
      or (mode = 'cancel' and remaining <> 0) then return null; end if;
    total_remaining := total_remaining + remaining;
    total_effective := total_effective + accounted + remaining;
    if mode = 'replace' and remaining > 0 then
      new_order_items := new_order_items || jsonb_build_array(jsonb_build_object(
        'productId', item_row.product_id, 'quantity', remaining, 'unitPrice', item_row.unit_price, 'unit', item_row.unit));
    end if;
  end loop;
  if mode = 'replace' and (total_remaining = 0 or exists (
    select 1 from hq_supply_orders o where o.store_id = target_store and o.request_id = action_id
  )) then return null; end if;

  if operation = 'requestChange' then
    if exists (select 1 from hq_supply_order_changes c where c.order_id = target_order_id and c.status = 'pending') then return null; end if;
    insert into hq_supply_order_changes(id, order_id, source, kind, reason, lines, request_payload, status, requested_by, expected_revision)
      values (action_id, target_order_id, 'store', mode, change_reason, change_lines, request_document, 'pending', actor, expected);
    return action_id;
  end if;

  if mode = 'replace' then
    insert into hq_supply_orders(store_id, requested_by, request_id, request_items, status, fulfillment_method,
      confirmed_by, confirmed_at, revision, replaces_order_id)
      values (target_store, coalesce(order_row.requested_by, actor), action_id, new_order_items, 'accepted', order_row.fulfillment_method,
        actor, clock_timestamp(), 1, target_order_id) returning id into replacement_id;
  end if;

  delete from hq_supply_delivery_plans p using hq_supply_order_items i where p.order_item_id = i.id and i.order_id = target_order_id;
  for line in select value from jsonb_array_elements(change_lines)
  loop
    target_item_id := (line->>'itemId')::uuid;
    accounted := (line->>'accountedQuantity')::integer;
    select coalesce(sum((b->>'quantity')::integer), 0)::integer into remaining from jsonb_array_elements(line->'batches') b;
    select * into item_row from hq_supply_order_items i where i.id = target_item_id;
    update hq_supply_order_items i
      set effective_quantity = accounted + case when mode = 'amend' then remaining else 0 end
      where i.id = target_item_id;
    if mode = 'replace' and remaining > 0 then
      insert into hq_supply_order_items(order_id, product_id, name, unit, unit_price, requested_quantity, accepted_quantity, effective_quantity)
        values (replacement_id, item_row.product_id, item_row.name, item_row.unit, item_row.unit_price, remaining, remaining, remaining)
        returning id into replacement_item_id;
    end if;
    if mode = 'amend' or (mode = 'replace' and remaining > 0) then
      for batch in select value from jsonb_array_elements(line->'batches')
      loop
        insert into hq_supply_delivery_plans(order_item_id, scheduled_at, quantity)
          values (case when mode = 'amend' then target_item_id else replacement_item_id end,
            (batch->>'scheduledAt')::timestamp, (batch->>'quantity')::integer);
      end loop;
    end if;
  end loop;

  update hq_supply_orders o set revision = revision + 1,
    close_reason = case mode when 'cancel' then 'cancelled' when 'replace' then 'replaced' else null end,
    status = case when order_row.status = 'requested' then
      case when mode = 'amend' and total_effective > 0 then 'accepted' else 'declined' end else o.status end,
    confirmed_by = case when order_row.status = 'requested' then actor else o.confirmed_by end,
    confirmed_at = case when order_row.status = 'requested' then clock_timestamp() else o.confirmed_at end
    where o.id = target_order_id;

  if operation = 'applyChange' then
    update hq_supply_order_changes c set status = 'rejected', resolved_by = actor, resolved_at = clock_timestamp(),
      resolution_reason = 'superseded_by_headquarters' where c.order_id = target_order_id and c.status = 'pending';
    insert into hq_supply_order_changes(id, order_id, source, kind, reason, lines, request_payload, status,
      requested_by, expected_revision, resolved_by, resolved_at, replacement_order_id)
      values (action_id, target_order_id, 'headquarters', mode, change_reason, change_lines, request_document, 'applied',
        actor, expected, actor, clock_timestamp(), replacement_id);
  else
    update hq_supply_order_changes set status = 'applied', resolved_by = actor, resolved_at = clock_timestamp(),
      replacement_order_id = replacement_id where id = action_id;
  end if;
  return action_id;
end
$$;

commit;

begin;

-- Preserve the value recorded by the initial shipment so an earlier shipment
-- request can be replayed exactly even after a date correction.
alter table hq_supply_deliveries add column if not exists original_shipped_at timestamptz;

create or replace function hq_supply_correct_handover_time(target_store uuid, actor uuid, payload jsonb)
returns uuid language plpgsql as $$
declare
  delivery_row hq_supply_deliveries%rowtype;
  target_delivery uuid := (payload->>'deliveryId')::uuid;
  action_id uuid := (payload->>'requestId')::uuid;
  expected_time timestamptz := (payload->>'expectedShippedAt')::timestamptz;
  actual_time timestamptz := hq_supply_jst_minute(payload->>'shippedAt');
  audit_action constant text := 'hq_supply.handover_time_corrected';
begin
  if actor is null or action_id is null or expected_time is null or actual_time is null
    or actual_time > clock_timestamp() then return null; end if;

  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  perform 1 from stores where id = target_store and status = 'active' for share;
  if not found then return null; end if;
  select d.* into delivery_row from hq_supply_deliveries d
    join hq_supply_order_items i on i.id = d.order_item_id
    join hq_supply_orders o on o.id = i.order_id
    where d.id = target_delivery and o.store_id = target_store for update of d;
  if not found then return null; end if;

  if exists (select 1 from os_audit_logs where id = action_id) then
    if exists (
      select 1 from os_audit_logs a where a.id = action_id and a.action = audit_action
        and a.actor_employee_id = actor and a.target_type = 'hq_supply_delivery'
        and a.target_id = target_delivery::text and a.metadata->>'storeId' = target_store::text
        and (a.metadata->>'previousShippedAt')::timestamptz = expected_time
        and (a.metadata->>'shippedAt')::timestamptz = actual_time
    ) then return target_delivery; end if;
    return null;
  end if;

  if delivery_row.shipped_at <> expected_time then return null; end if;
  -- Minute precision is intentional. Selecting the displayed minute again
  -- does not rewrite the originally recorded seconds.
  if actual_time = date_trunc('minute', delivery_row.shipped_at) then return target_delivery; end if;
  if actual_time > delivery_row.received_at then
    raise exception 'hq_supply_handover_after_receipt' using errcode = 'P0001';
  end if;

  update hq_supply_deliveries set shipped_at = actual_time,
    original_shipped_at = coalesce(delivery_row.original_shipped_at, delivery_row.shipped_at)
    where id = target_delivery;
  insert into os_audit_logs(id, actor_employee_id, action, target_type, target_id, metadata)
    values (action_id, actor, audit_action, 'hq_supply_delivery', target_delivery::text,
      jsonb_build_object('storeId', target_store, 'previousShippedAt', delivery_row.shipped_at, 'shippedAt', actual_time));
  return target_delivery;
end
$$;

create or replace function hq_supply_record_delivery(target_store uuid, actor uuid, operation text, payload jsonb)
returns uuid language plpgsql as $$
declare
  delivery_row hq_supply_deliveries%rowtype;
  result_id uuid;
  target_id uuid;
  event_request_id uuid;
  event_quantity integer;
  actual_time timestamptz;
begin
  if operation not in ('ship', 'receive') then return null; end if;
  if operation = 'ship' and payload->>'shippedAt' is null then
    return hq_supply_change_action(target_store, actor, operation, payload);
  elsif operation = 'receive' and payload->>'receivedAt' is null then
    return hq_supply_apply(target_store, actor, operation, payload);
  end if;

  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  perform 1 from stores where id = target_store and status = 'active' for share;
  if not found then return null; end if;
  if coalesce(payload->>'quantity', '') !~ '^[0-9]{1,3}$' then return null; end if;
  event_quantity := (payload->>'quantity')::integer;
  actual_time := hq_supply_jst_minute(payload->>(case when operation = 'ship' then 'shippedAt' else 'receivedAt' end));
  if actual_time is null or actual_time > clock_timestamp() then return null; end if;

  if operation = 'ship' then
    if event_quantity not between 1 and 999 then return null; end if;
    target_id := (payload->>'itemId')::uuid;
    event_request_id := (payload->>'requestId')::uuid;
    select * into delivery_row from hq_supply_deliveries d where d.request_id = event_request_id for update;
    if found then
      if delivery_row.order_item_id = target_id and delivery_row.quantity = event_quantity and delivery_row.shipped_by = actor
        and coalesce(delivery_row.original_shipped_at, delivery_row.shipped_at) = actual_time and exists (
          select 1 from hq_supply_order_items i join hq_supply_orders o on o.id = i.order_id
          where i.id = target_id and o.store_id = target_store
        ) then return delivery_row.id; end if;
      return null;
    end if;
    -- The original writer and insert guard own remaining-quantity, closed-order
    -- and plan-consumption rules. Only this new, still-locked row gets actual time.
    result_id := hq_supply_change_action(target_store, actor, operation, payload);
    if result_id is null then return null; end if;
    update hq_supply_deliveries d set shipped_at = actual_time,
      shipped_recorded_at = coalesce(d.shipped_recorded_at, clock_timestamp())
      where d.id = result_id;
    return result_id;
  end if;

  target_id := (payload->>'deliveryId')::uuid;
  select d.* into delivery_row from hq_supply_deliveries d
    join hq_supply_order_items i on i.id = d.order_item_id
    join hq_supply_orders o on o.id = i.order_id
    where d.id = target_id and o.store_id = target_store for update of d;
  if not found or event_quantity > delivery_row.quantity then return null; end if;
  if actual_time < (date_trunc('minute', delivery_row.shipped_at at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo')
    then return null; end if;
  if delivery_row.received_at is not null then
    -- An explicit receipt replay still matches its selected minute after a later
    -- correction to the handover, including receipts clamped to the old seconds.
    if delivery_row.received_quantity = event_quantity and delivery_row.received_by = actor
      and (delivery_row.received_at = greatest(actual_time, delivery_row.shipped_at)
        or (delivery_row.received_recorded_at is not null
          and actual_time = date_trunc('minute', delivery_row.received_at))) then return delivery_row.id; end if;
    return null;
  end if;
  -- An existing full-precision handover at 10:00:40 and a user selecting 10:00
  -- refer to the same minute. Preserve chronology by retaining the later instant.
  actual_time := greatest(actual_time, delivery_row.shipped_at);
  if actual_time > clock_timestamp() then return null; end if;
  if exists (select 1 from hq_supply_invoice_deliveries where delivery_id = target_id) then return null; end if;
  result_id := hq_supply_apply(target_store, actor, operation, payload);
  if result_id is null then return null; end if;
  -- We checked it was unconfirmed before calling the original receipt writer.
  -- Replays and issued invoice records never enter this update.
  update hq_supply_deliveries d set received_at = actual_time, received_recorded_at = clock_timestamp()
    where d.id = result_id;
  -- No existing invoice is changed. Backdated, still-unbilled receipts retain the
  -- established cutoff rule and are collected by the next eligible invoice.
  return result_id;
end
$$;

commit;

begin;
create table if not exists invoice_issuer_profiles (
  issuer_key text primary key,
  store_id uuid unique references stores(id),
  details jsonb not null,
  seal_path text,
  logo_path text,
  revision integer not null default 1 check (revision > 0),
  updated_by uuid not null references employees(id),
  updated_at timestamptz not null default now(),
  check ((issuer_key = 'hq' and store_id is null) or (store_id is not null and issuer_key = store_id::text))
);
create table if not exists issued_customer_invoices (
  id uuid primary key,
  serial_no bigint generated always as identity unique,
  issuer_key text not null references invoice_issuer_profiles(issuer_key),
  store_id uuid not null references stores(id),
  supply_invoice_id uuid unique references hq_supply_invoices(id),
  request_hash text not null,
  issuer_snapshot jsonb not null,
  seal_path text,
  logo_path text,
  document jsonb not null,
  issued_by uuid not null references employees(id),
  created_at timestamptz not null default now(),
  check (issuer_key = 'hq' or (issuer_key = store_id::text and supply_invoice_id is null))
);
create index if not exists issued_customer_invoices_scope_idx on issued_customer_invoices(issuer_key, store_id, serial_no desc);
commit;

begin;

-- Record an outside-system delivery as one transaction. The accepted order
-- holds the price snapshot and links these batches to normal receipt and billing.
create or replace function hq_supply_manual_handover(target_store uuid, actor uuid, payload jsonb)
returns uuid language plpgsql as $$
declare
  prior hq_supply_orders%rowtype;
  order_key uuid;
  item record;
  shipped timestamptz := hq_supply_jst_minute(payload->>'shippedAt');
begin
  if shipped is null or shipped > clock_timestamp() then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('hq-supply:' || target_store::text, 0));
  perform 1 from stores where id = target_store and status = 'active' for share;
  if not found then return null; end if;
  select * into prior from hq_supply_orders
    where store_id = target_store and request_id = (payload->>'requestId')::uuid;
  if found then
    if prior.entered_by = actor and prior.manual_request->'manualHandover' = payload then return prior.id; end if;
    return null;
  end if;

  order_key := hq_supply_manual_order(target_store, actor,
    payload || jsonb_build_object('orderedAt',payload->>'shippedAt','scheduledAt',null));
  if order_key is null then return null; end if;
  for item in select id, accepted_quantity from hq_supply_order_items where order_id = order_key order by id loop
    if hq_supply_record_delivery(target_store, actor, 'ship',
      jsonb_build_object('itemId',item.id,'requestId',gen_random_uuid(),'quantity',item.accepted_quantity,'shippedAt',payload->>'shippedAt')) is null then
      raise exception 'hq_supply_quantity_changed' using errcode = 'P0001';
    end if;
  end loop;
  update hq_supply_orders set manual_request = manual_request || jsonb_build_object('manualHandover',payload)
    where id = order_key;
  return order_key;
end
$$;

commit;

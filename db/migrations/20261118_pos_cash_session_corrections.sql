begin;

-- Keep the historical session ID when an existing reconciliation record is deleted.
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

create index if not exists idx_pos_cash_session_corrections_store_date
  on pos_cash_session_corrections(store_id, business_date, created_at desc);
create index if not exists idx_pos_cash_session_corrections_session
  on pos_cash_session_corrections(session_id, created_at desc);

commit;

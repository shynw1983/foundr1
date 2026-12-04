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

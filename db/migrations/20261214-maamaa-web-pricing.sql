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

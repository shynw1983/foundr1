-- Optional, private, store-scoped content accompanying the Web予約 price revision.
alter table maamaa_web_pricing add column if not exists catalog jsonb check (jsonb_typeof(catalog) = 'object');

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

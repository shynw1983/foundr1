import { sql } from './db';
import { planUberOsReadReview, type UberOsReview } from './uber-os-read-review.mjs';

export type StoredUberOsReview = UberOsReview & {
  revision: number; renameCount: number; newItemCount: number; blockedCount: number;
};

async function prepareReview(sourceId: string, storeId: string, catalog?: unknown) {
  const [source] = await sql`
    select s.revision, s.uber_store_uuid, s.last_catalog,
      s.publish_config->'osReadReviewV1' as cached,
      (select coalesce(jsonb_agg(jsonb_build_object('kind',m.kind,'nativeId',m.uber_id,
        'groupId',m.parent_uber_id,'osId',m.target_id,'archived',m.archived,'storeUuid',s.uber_store_uuid)),'[]'::jsonb)
        from menu_uber_objects m where m.source_id=s.id and m.archived=false) mappings,
      case when ${catalog === undefined} then (
        select c.result->'snapshot'->'sourceCatalog' from local_bridge_commands c
        where c.store_id=s.store_id and c.payload->>'sourceId'=s.id::text
          and c.platform='uber_eats' and c.command_type='capture_menu_snapshot'
          and c.status='succeeded' and c.result->'snapshot'->'sourceCatalog' is not null
          and c.payload->'authoritativeSource'='true'::jsonb
        order by c.created_at desc limit 1
      ) end as prior_capture
    from menu_uber_sources s where s.id::text=${sourceId} and s.store_id::text=${storeId} and s.enabled=true
  `;
  if (!source?.last_catalog) return null;
  if (catalog===undefined && source.cached?.revision===source.revision) return source.cached as StoredUberOsReview;
  const current = catalog ?? source.prior_capture;
  if (!current || Date.parse(current.capturedAt)<=Date.parse(source.last_catalog.capturedAt)) return null;
  const plan = planUberOsReadReview({previous:source.last_catalog,current,storeUuid:String(source.uber_store_uuid),mappings:source.mappings});
  return {...plan, revision:Number(source.revision), renameCount:plan.renames.length,
    newItemCount:plan.newItems.length, blockedCount:plan.blocked.length,
    renames:plan.renames.slice(0,100),newItems:plan.newItems.slice(0,100),blocked:plan.blocked.slice(0,100)} satisfies StoredUberOsReview;
}

export async function loadUberOsReadReview(sourceId: string, storeId: string) {
  return prepareReview(sourceId,storeId);
}

// This writes diagnostics only, not catalog/availability/publishing tables.
export async function retainUberOsReadReview(sourceId: string, storeId: string, catalog: unknown) {
  if (!catalog || typeof catalog!=='object') return;
  const review=await prepareReview(sourceId,storeId,catalog);
  if(!review)return;
  await sql`
    update menu_uber_sources set publish_config=jsonb_set(publish_config,'{osReadReviewV1}',${JSON.stringify(review)}::jsonb)
    where id::text=${sourceId} and store_id::text=${storeId} and enabled=true and revision=${review.revision}
      and (publish_config->'osReadReviewV1'->>'revision' is distinct from ${String(review.revision)}
        or coalesce((publish_config->'osReadReviewV1'->>'capturedAt')::timestamptz,'-infinity'::timestamptz)<${review.capturedAt}::timestamptz)
  `;
}

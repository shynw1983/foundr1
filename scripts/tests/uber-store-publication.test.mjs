import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { neon } from '@neondatabase/serverless';
import { shimizuDemaeOrderSource as shimizu } from '../../lib/demae-order-only-references.ts';
import { rocketMenuOrderScope } from '../../lib/rocket-menu-order-plan.ts';
import {
  storeMenuPublicationCommandCurrentSql,
  storeMenuPublicationEnabled,
  storeMenuPublicationScopeSql,
} from '../../lib/uber-store-publication.ts';

const {PGlite} = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const sql = neon('postgres://fixture:fixture@localhost/fixture');
const brandId = randomUUID();
const captureId = randomUUID();
const approval = {
  storeId: shimizu.storeId, approvedBy: randomUUID(), approvedAt: '2026-12-02T01:00:00.000Z',
  expectedCaptureId: captureId, queuedAt: '2026-12-02T01:01:00.000Z',
};
const review = {token: randomUUID(), hash: '8'.repeat(64), revision: 84, storePublication: approval};
const config = {
  rocket_now: {merchantId: rocketMenuOrderScope.merchantId},
  demae_can: {merchantId: shimizu.merchantId, menuPatternCode: shimizu.menuPatternCode,
    draftPatternCode: '0001', selectionPolicy: shimizu.selectionPolicy},
  removalReview: review,
};
const source = {id: shimizu.sourceId, store_id: shimizu.storeId, uber_store_uuid: shimizu.uberStoreId,
  enabled: true, auto_publish: true, publish_config: config};
const capturePayload = {sourceId: shimizu.sourceId, expectedUberStoreUuid: shimizu.uberStoreId, authoritativeSource: true};

test('the scoped approval uses only the enabled Shimizu source and configured native merchants', () => {
  assert.equal(storeMenuPublicationEnabled(source), true);
  for (const patch of [{id: randomUUID()}, {store_id: randomUUID()}, {uber_store_uuid: randomUUID()},
    {enabled: false}, {auto_publish: false}]) {
    assert.equal(storeMenuPublicationEnabled({...source, ...patch}), false);
  }
  for (const patch of [{rocket_now: {merchantId: '999999'}}, {demae_can: {...config.demae_can, menuPatternCode: 'wrong'}},
    {demae_can: {...config.demae_can, manualOnly: true}}, {demae_can: {...config.demae_can, selectionPolicy: 'strict'}}]) {
    assert.equal(storeMenuPublicationEnabled({...source, publish_config: {...config, ...patch}}), false);
  }
});

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create table menu_uber_sources (id uuid primary key, store_id uuid, brand_id uuid, uber_store_uuid text,
      enabled bool, auto_publish bool, revision int, publish_config jsonb);
    create table local_bridge_commands (id uuid primary key, store_id uuid, platform text, command_type text,
      status text, completed_at timestamptz, payload jsonb)
  `);
  await db.query('insert into menu_uber_sources values ($1,$2,$3,$4,true,true,84,$5)',
    [shimizu.sourceId,shimizu.storeId,brandId,shimizu.uberStoreId,config]);
  await db.query("insert into local_bridge_commands values ($1,$2,'uber_eats','capture_menu_snapshot','processing',null,$3)",
    [captureId,shimizu.storeId,capturePayload]);
  return {
    db,
    async accepts(platform, details = {}, storeId = shimizu.storeId) {
      const id = randomUUID();
      const payload = {sourceId: shimizu.sourceId, storeId: shimizu.storeId, brandId, revision: 84,
        platformKey: platform, merchantId: config[platform]?.merchantId, authoritativePublication: true,
        ...(platform === 'demae_can' ? config.demae_can : {}),
        storePublication: {storeId: approval.storeId, token: review.token, hash: review.hash,
          expectedCaptureId: captureId, queuedAt: approval.queuedAt}, ...details};
      await db.query("insert into local_bridge_commands values ($1,$2,$3,'publish_menu_changes','pending',null,$4)",
        [id,storeId,platform,payload]);
      const q = sql`select ${storeMenuPublicationScopeSql(sql, {source: sql`s`, command: sql`c`})} as scoped,
        ${storeMenuPublicationCommandCurrentSql(sql, sql`c`, {allowNormal: true})} as claimable
        from local_bridge_commands c cross join menu_uber_sources s where c.id=${id}::uuid`;
      const {query,params}=q.queryData.toParameterizedQuery();
      return (await db.query(query,params)).rows[0];
    },
  };
}

test('Bridge accepts both exact platforms only after the approved capture succeeds', async t => {
  const {db,accepts}=await fixture(t);
  assert.deepEqual(await accepts('rocket_now'), {scoped:false,claimable:false});
  await db.query("update local_bridge_commands set status='succeeded',completed_at=now() where id=$1", [captureId]);
  for (const platform of ['rocket_now','demae_can']) {
    assert.deepEqual(await accepts(platform), {scoped:true,claimable:true});
  }
  const rejected = {scoped:false,claimable:false};
  for(const patch of [{sourceId:randomUUID()},{brandId:randomUUID()},{storeId:randomUUID()},{revision:85},
    {platformKey:'demae_can'},{merchantId:'123456'},{authoritativePublication:false},{storePublication:null}]) {
    assert.deepEqual(await accepts('rocket_now',patch), rejected);
  }
  for (const patch of [{token:randomUUID()},{hash:'0'.repeat(64)},{expectedCaptureId:randomUUID()},
    {queuedAt:'2026-12-02T01:00:00.000Z'},{storeId:randomUUID()}]) {
    assert.deepEqual(await accepts('rocket_now',{storePublication:{storeId:approval.storeId,token:review.token,hash:review.hash,
      expectedCaptureId:captureId,queuedAt:approval.queuedAt,...patch}}), rejected);
  }
  assert.deepEqual(await accepts('rocket_now',{},randomUUID()), rejected);
  assert.deepEqual(await accepts('demae_can',{menuPatternCode:'wrong'}), rejected);
  assert.deepEqual(await accepts('uber_eats'), rejected);
  await db.query("update menu_uber_sources set publish_config=jsonb_set(publish_config,'{removalReview,token}',to_jsonb($1::text))",[randomUUID()]);
  assert.deepEqual(await accepts('rocket_now'), rejected);
});

test('a pending review blocks legacy publish commands and clearing it cannot authorize a scoped command', async t => {
  const {db,accepts}=await fixture(t);
  assert.deepEqual(await accepts('rocket_now',{storePublication:undefined}), {scoped:false,claimable:false});
  assert.deepEqual(await accepts('rocket_now',{storePublication:undefined,sourceId:undefined}), {scoped:false,claimable:false});
  assert.deepEqual(await accepts('rocket_now',{storePublication:undefined,sourceId:undefined,brandId:randomUUID()}), {scoped:false,claimable:true});
  await db.exec("update menu_uber_sources set publish_config=publish_config-'removalReview'");
  assert.deepEqual(await accepts('rocket_now',{storePublication:undefined}), {scoped:false,claimable:true});
  assert.deepEqual(await accepts('rocket_now'), {scoped:false,claimable:false});
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {neon} from '@neondatabase/serverless';
import {rocketMenuOrderScope} from '../../lib/rocket-menu-order-plan.ts';
import {rocketStorePublicationTimeoutRetrySql} from '../../lib/uber-store-publication.ts';

const {PGlite} = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const sql = neon('postgres://fixture:fixture@localhost/fixture');
const groupId = '1467440';
const error = id => `merchant_menu_operation_failed:POST:/api/v1/merchant/web/catalog/stores/${rocketMenuOrderScope.merchantId}/options/${id}/update:TimeoutError: signal timed out`;
const mapping = externalId => ({externalId, externalParentId:''});
const target = (kind, externalId, flags = {}) => ({kind, archived:false, quarantined:false, mappings:[mapping(externalId)], ...flags});
const group = target('option_group', groupId);
const option = target('option', `sub_checkbox_${groupId}_56475`);
const item = target('item', '27913');
const targets = [group, option, item,
  target('item', '', {archived:true, mappings:[]}),
  target('option', '', {quarantined:true, mappings:[]})];

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create table local_bridge_commands (platform text, command_type text, status text,
    attempts int, completed_at timestamptz, last_error text, result jsonb, payload jsonb)`);
  const {query, params} = sql`select ${rocketStorePublicationTimeoutRetrySql(sql, sql`c`)} as eligible
    from local_bridge_commands c`.queryData.toParameterizedQuery();
  return async ({platform = 'rocket_now', commandType = 'publish_menu_changes', status = 'failed', attempts = 1,
    ageSeconds = 100, lastError = error(groupId), result = {}, payload = {}} = {}) => {
    await db.exec('truncate local_bridge_commands');
    await db.query(`insert into local_bridge_commands values ($1,$2,$3,$4,now()-($5::int * interval '1 second'),$6,$7,$8)`,
      [platform, commandType, status, attempts, ageSeconds, lastError, result,
        {storePublication:{rocketReadbackVersion:1}, targets, ...payload}]);
    return (await db.query(query, params)).rows[0].eligible;
  };
}

test('matches the timed-out active mapped Rocket group without binding one specific group ID', async t => {
  const accepts = await fixture(t);
  assert.equal(await accepts(), true);
  const alternateGroupId = '738126';
  assert.equal(await accepts({lastError:error(alternateGroupId), payload:{targets:[
    target('option_group', `sub_checkbox_2358_${alternateGroupId}`), option, item,
  ]}}), true);
});

test('rejects unrelated errors, unfinished or old failures, and missing capability', async t => {
  const accepts = await fixture(t);
  for (const patch of [
    {platform:'demae_can'}, {commandType:'set_inventory_availability'}, {status:'pending'}, {attempts:0},
    {ageSeconds:null}, {ageSeconds:86401}, {ageSeconds:-1}, {result:{nameAdaptationDiagnostic:{}}},
    {lastError:error(groupId).replace(':POST:', ':GET:')}, {lastError:error(groupId).replace('/options/', '/option-items/')},
    {lastError:error(groupId).replace('/118575/', '/118576/')}, {lastError:error(groupId).replace('TimeoutError', 'AbortError')},
    {lastError:error(groupId).replace('/update:', '/create:')}, {lastError:`${error(groupId)}: extra detail`},
    {lastError:error('79246')}, {payload:{storePublication:undefined}}, {payload:{storePublication:{rocketReadbackVersion:'1'}}},
    {payload:{scopedRocketGroupRetryAt:'2026-12-02T01:00:00Z'}}, {payload:{scopedRocketGroupRetryAt:null}},
  ]) {
    assert.equal(await accepts(patch), false, JSON.stringify(patch));
  }
});

test('rejects ambiguous or inactive group identity and any active unmapped or malformed target', async t => {
  const accepts = await fixture(t);
  for (const invalidTargets of [
    null, {}, [], [null, ...targets], [{...group, archived:true}, option], [{...group, quarantined:true}, option],
    [{...group, kind:'item'}, option], [...targets, target('option_group', groupId)],
    [{...group, mappings:[mapping(groupId), mapping('63288')]}, option],
    [...targets, {...item, mappings:undefined}], [...targets, {...item, mappings:{externalId:'6564'}}],
    [...targets, {...item, mappings:[]}], [...targets, {...item, mappings:[null]}],
    [...targets, {...item, mappings:[mapping(8278)]}], [...targets, {...item, mappings:[{externalId:'8278'}]}],
    [...targets, target('item', '9007199254740992')], [...targets, target('item', '08278')],
    [...targets, {...item, quarantined:'false'}],
  ]) {
    assert.equal(await accepts({payload:{targets:invalidTargets}}), false, JSON.stringify(invalidTargets));
  }
});

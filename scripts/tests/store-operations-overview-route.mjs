import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const pilot = '069bce96-a233-4284-a301-2f32ad79a548';
const other = '685f8c17-7773-41b5-b25e-03b83f1a0b23';
const compile = file => ts.transpileModule(readFileSync(file, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText;

function fixture() {
  const state = { role: 'store_owner', permissions: new Set(['module.analytics','module.pos']),
    stores: [{ id: pilot, name: '桜並木店', businessHours: {} }], queries: [], salesFailure: false };
  const load = (file, modules) => {
    const exports = {};
    runInNewContext(compile(file), { exports, Response, URL, Date, console: { error() {} }, require(name) {
      const resolved = modules[name.split('/').at(-1)];
      assert.ok(resolved, name);
      return resolved;
    } }, { filename: file });
    return exports;
  };
  const overview = load('lib/store-operations-overview.ts', {});
  const route = load('app/api/os/store-operations-overview/route.ts', {
    'api-auth': { requireOsSession: async () => state.role ? { role: state.role } : null },
    'role-permissions': { getPermissionsForRole: async () => state.permissions },
    'store-business-hours': { getStoreCashBusinessDayState: () => ({ businessDate: '2026-11-17' }) },
    'store-order-access': { getStoreOrderAccess: async () => ({ canViewSalesStats: state.role !== 'staff', stores: state.stores }) },
    'store-operations-overview': overview,
    'store-operations-overview-cash': { readStoreOverviewCash: async input => {
      state.queries.push(['cash', input]);
      return { recovery: { amount: 380000, count: 8 } };
    } },
    'store-operations-overview-sales': { readStoreOverviewSales: async input => {
      state.queries.push(['sales', input]);
      if (state.salesFailure) throw Error('fixture sales failure');
      return { today: { total: 1200, orderCount: 1, bowls: 1, average: 1200 } };
    } }
  });
  return { state, get: query => route.GET(new Request('http://isolated.test/api/os/store-operations-overview?' + (query ?? ''))) };
}

test('manager pilot defaults to the store business date and bounds both reads to the selected store', async () => {
  const { state, get } = fixture();
  const response = await get();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /private, no-store/);
  const body = await response.json();
  assert.equal(body.period.businessDate, '2026-11-17');
  assert.equal(body.period.startDate, body.period.endDate);
  assert.equal(body.cash.recovery.amount, 380000);
  assert.deepEqual(state.queries.map(([name,input]) => [name,input.storeId,input.startDate]), [
    ['sales',pilot,'2026-11-17'], ['cash',pilot,'2026-11-17']
  ]);
  assert.equal(state.queries[0][1].asOf, state.queries[1][1].asOf);
});

test('guest, staff and cross-store access are denied before any financial reads', async () => {
  const { state, get } = fixture();
  state.role = null;
  assert.equal((await get()).status, 401);
  state.role = 'staff';
  assert.equal((await get()).status, 403);
  state.role = 'store_manager';
  state.permissions = new Set();
  assert.equal((await get()).status, 403);
  state.permissions.add('module.analytics');
  assert.equal((await get('storeId=' + other)).status, 403);
  assert.equal(state.queries.length, 0);
});

test('sales-only permission omits cash and other assigned stores remain outside the pilot', async () => {
  const { state, get } = fixture();
  state.permissions.delete('module.pos');
  state.stores.push({ id: other, name: '別店舗', businessHours: {} });
  const pilotResult = await (await get('startDate=2026-10-19&endDate=2026-11-17&channel=pos')).json();
  assert.equal(pilotResult.cash, null);
  assert.equal(pilotResult.period.startDate, '2026-10-19');
  assert.equal(state.queries.length, 1);
  assert.equal(state.queries[0][1].channel, 'pos');
  const otherResult = await (await get('storeId=' + other)).json();
  assert.equal(otherResult.available, false);
  assert.equal(otherResult.sales, null);
  assert.equal(state.queries.length, 1);
});

test('invalid, future and excessive periods are rejected with channel validation before reads', async () => {
  const { state, get } = fixture();
  for (const query of [
    'startDate=2026-02-30', 'startDate=2026-11-18', 'startDate=2026-11-17&endDate=2026-11-16',
    'startDate=2026-06-01&endDate=2026-11-17', 'channel=unknown'
  ]) assert.equal((await get(query)).status, 400);
  assert.equal(state.queries.length, 0);
});

test('an unavailable sales source retains the cash data and returns a visible warning', async () => {
  const { state, get } = fixture();
  state.salesFailure = true;
  const body = await (await get()).json();
  assert.equal(body.sales, null);
  assert.ok(body.warnings.sales);
  assert.equal(body.cash.recovery.count, 8);
});

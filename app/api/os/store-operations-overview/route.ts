import { requireOsSession } from '../../../../lib/api-auth';
import { getPermissionsForRole } from '../../../../lib/role-permissions';
import { getStoreCashBusinessDayState } from '../../../../lib/store-business-hours';
import { getStoreOrderAccess } from '../../../../lib/store-order-access';
import {
  storeOperationsChannels,
  storeOperationsOverviewPilotStoreId,
  type StoreOperationsChannel,
  type StoreOperationsOverview
} from '../../../../lib/store-operations-overview';
import { readStoreOverviewCash } from '../../../../lib/store-operations-overview-cash';
import { readStoreOverviewSales } from '../../../../lib/store-operations-overview-sales';

const headers = { 'Cache-Control': 'private, no-store' };
const dayMs = 24 * 60 * 60 * 1000;
const maxPeriodDays = 93;

function dateValue(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value ? date.valueOf() : null;
}

export async function GET(request: Request) {
  const session = await requireOsSession();
  if (!session) return Response.json({ error: 'ログインしてください。' }, { status: 401, headers });

  const permissions = await getPermissionsForRole(session.role);
  if (!permissions.has('module.analytics')) {
    return Response.json({ error: '経営分析の閲覧権限がありません。' }, { status: 403, headers });
  }

  const access = await getStoreOrderAccess(session);
  if (!access.canViewSalesStats) {
    return Response.json({ error: '店舗の売上を閲覧する権限がありません。' }, { status: 403, headers });
  }
  const { searchParams } = new URL(request.url);
  const requestedStoreId = searchParams.get('storeId');
  const selectedStore = requestedStoreId
    ? access.stores.find(store => store.id === requestedStoreId)
    : access.stores.find(store => store.id === storeOperationsOverviewPilotStoreId) ?? access.stores[0];
  if (!selectedStore) {
    return Response.json({ error: '選択した店舗を閲覧する権限がありません。' }, { status: 403, headers });
  }

  const channel = searchParams.get('channel') || 'all';
  if (!storeOperationsChannels.some(value => value === channel)) {
    return Response.json({ error: '販売チャネルを選び直してください。' }, { status: 400, headers });
  }

  const asOf = new Date();
  const businessDate = getStoreCashBusinessDayState(selectedStore.businessHours, asOf).businessDate;
  const startDate = searchParams.get('startDate') ?? searchParams.get('endDate') ?? businessDate;
  const endDate = searchParams.get('endDate') ?? startDate;
  const start = dateValue(startDate), end = dateValue(endDate);
  if (start === null || end === null || start > end || endDate > businessDate || end - start >= maxPeriodDays * dayMs) {
    return Response.json({ error: '今日までの期間を93日以内で指定してください。' }, { status: 400, headers });
  }

  const available = selectedStore.id === storeOperationsOverviewPilotStoreId;
  const payload: StoreOperationsOverview = {
    stores: access.stores.map(({ id, name }) => ({ id, name })),
    selectedStoreId: selectedStore.id,
    available,
    period: { startDate, endDate, businessDate, asOf: asOf.toISOString() },
    sales: null,
    cash: null,
    warnings: {}
  };
  if (!available) return Response.json(payload, { headers });

  const input = { storeId: selectedStore.id, businessHours: selectedStore.businessHours, startDate, endDate, asOf };
  const [sales, cash] = await Promise.allSettled([
    readStoreOverviewSales({ ...input, channel: channel as StoreOperationsChannel }),
    permissions.has('module.pos') ? readStoreOverviewCash(input) : Promise.resolve(null)
  ]);
  if (sales.status === 'fulfilled') payload.sales = sales.value;
  else {
    console.error('Store overview sales:', sales.reason);
    payload.warnings.sales = '売上を読み込めませんでした。再読み込みしてください。';
  }
  if (cash.status === 'fulfilled') payload.cash = cash.value;
  else {
    console.error('Store overview cash:', cash.reason);
    payload.warnings.cash = 'レジ締めを読み込めませんでした。再読み込みしてください。';
  }
  return Response.json(payload, { headers });
}

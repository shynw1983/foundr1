import type { StoreOverviewCash } from './store-operations-overview-cash';
import type { StoreOverviewSales } from './store-operations-overview-sales';

export const storeOperationsOverviewPilotStoreId = '069bce96-a233-4284-a301-2f32ad79a548';
export const storeOperationsChannels = ['all', 'pos', 'web', 'delivery', 'manual'] as const;
export type StoreOperationsChannel = typeof storeOperationsChannels[number];

export type StoreOperationsOverview = {
  stores: Array<{ id: string; name: string }>;
  selectedStoreId: string;
  available: boolean;
  period: { startDate: string; endDate: string; businessDate: string; asOf: string };
  sales: StoreOverviewSales | null;
  cash: StoreOverviewCash | null;
  warnings: { sales?: string; cash?: string };
};

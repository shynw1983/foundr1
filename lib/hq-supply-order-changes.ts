export const supplyChangeReasonLimit = 240;
export const supplyPlanBatchLimit = 12;

export type SupplyChangeMode = "amend" | "cancel" | "replace";
export type SupplyPlanBatch = { id?: string; scheduledAt: string | null; quantity: number };
export type SupplyChangeOrderStatus = "requested" | "accepted";
export type SupplyChangeLine = {
  itemId: string;
  accountedQuantity: number;
  batches: SupplyPlanBatch[];
};
export type SupplyChangePayload = {
  orderId: string;
  requestId: string;
  mode: SupplyChangeMode;
  reason: string;
  expectedRevision: number;
  expectedStatus: SupplyChangeOrderStatus;
  items: SupplyChangeLine[];
};
export type SupplyChangeRecord = {
  id: string;
  mode: SupplyChangeMode;
  source: "store" | "headquarters";
  status: "pending" | "applied" | "rejected";
  reason: string;
  requestedAt: string;
  resolvedAt: string | null;
  requesterName: string | null;
  reviewerName: string | null;
  resolutionReason: string | null;
  expectedRevision: number;
  items: SupplyChangeLine[];
  replacementOrderId: string | null;
};

type SupplyQuantities = {
  requestedQuantity: number;
  acceptedQuantity: number | null;
  effectiveQuantity?: number;
  deliveries: { receivedQuantity: number | null; quantity: number }[];
};

export function supplyAccountedQuantity(item: Pick<SupplyQuantities, "deliveries">) {
  return item.deliveries.reduce((total, delivery) => total + (delivery.receivedQuantity ?? delivery.quantity), 0);
}

export function supplyReceiptProgress(items: ReadonlyArray<Pick<SupplyQuantities, "deliveries">>) {
  let pendingBatches = 0;
  let confirmedBatches = 0;
  let hasShortReceipt = false;
  for (const item of items) {
    for (const delivery of item.deliveries) {
      if (delivery.receivedQuantity === null) pendingBatches++;
      else {
        confirmedBatches++;
        if (delivery.receivedQuantity < delivery.quantity) hasShortReceipt = true;
      }
    }
  }
  if (pendingBatches) {
    return { pendingBatches, label: confirmedBatches ? "一部確認済み・残りは店舗受領待ち" : "店舗受領待ち" };
  }
  if (hasShortReceipt) return { pendingBatches, label: "店舗確認済み（数量差異あり）" };
  return { pendingBatches, label: confirmedBatches ? "交付分は店舗確認済み" : null };
}

export function supplyReceivedQuantity(item: Pick<SupplyQuantities, "deliveries">) {
  return item.deliveries.reduce((total, delivery) => total + (delivery.receivedQuantity ?? 0), 0);
}

export function supplyHandoverLabel(items: ReadonlyArray<SupplyQuantities>, pickup: boolean) {
  if (items.some(item => supplyRemainingQuantity(item) > 0)) return pickup ? "引渡待ち" : "未発送";
  return pickup ? "引渡済み" : "発送済み";
}

export function supplyCancelledOrderLabel(items: ReadonlyArray<Pick<SupplyQuantities, "deliveries">>) {
  return items.some(item => supplyAccountedQuantity(item) > 0) ? "変更済み" : "キャンセル済み";
}

export function supplyRemainingQuantity(item: SupplyQuantities) {
  const quantity = item.effectiveQuantity ?? item.acceptedQuantity ?? item.requestedQuantity;
  return Math.max(0, quantity - supplyAccountedQuantity(item));
}

export function supplyRemainingPlans(item: SupplyQuantities & { planBatches?: SupplyPlanBatch[] }, order: {
  revision?: number;
  replacesOrderId?: string | null;
  status: string;
  preferredAt?: string | null;
  scheduledAt?: string | null;
}) {
  const plans = item.planBatches ?? [];
  const unplanned = supplyRemainingQuantity(item) - plans.reduce((total, plan) => total + plan.quantity, 0);
  if (unplanned <= 0) return plans;
  const legacyDate = !order.revision && !order.replacesOrderId
    ? order.scheduledAt ?? (order.status === "requested" ? order.preferredAt : null) : null;
  return [...plans, { scheduledAt: legacyDate ?? null, quantity: unplanned }];
}

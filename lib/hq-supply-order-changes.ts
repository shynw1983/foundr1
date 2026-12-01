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

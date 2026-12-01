type OrderRule = {
  kind: string;
  uberId: string;
  parentUberId: string;
  ids: string[];
  blocked: boolean;
  blockReason?: string;
  retirement?: boolean;
};

export function sameDemaeOrderMembers(current: unknown, desired: unknown): boolean;
export function preserveDemaeOrderSlots(current: unknown, desired: unknown): string[] | null;

export function planDemaeGroupOrder(config: {
  selectionPolicy: string;
  orderOnlyGroups: {uberId: string; nativeId: string; memberReferences: {uberId: string; nativeId: string}[]}[];
  rows: OrderRule[];
}, sourceGroup: {id: string; members: unknown[]}): {groupId: string; order: string[]};

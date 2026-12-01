import { authorityPhysicalId } from '../desktop-bridge/src/uber-authority-parents.mjs';
import { resolveUberOptionPlacement, type PlacementNode } from './uber-option-placement.ts';
import type { UberSourceCatalog } from './uber-menu-authority.ts';

export const rocketMenuOrderScope = {
  sourceId: '87e2dfe2-a0a8-4a1a-b6ab-29d552e155ff',
  storeId: 'ed6c3b1f-e68a-4cbd-92e2-06a800eb7183',
  uberStoreId: 'd6205da2-b809-531c-a7b2-d9cf505cf1c0',
  merchantId: '118575',
} as const;

export const rocketMenuOrderKinds = ['categories', 'category_items', 'item_groups', 'options'] as const;
type Kind = typeof rocketMenuOrderKinds[number];
type Target = { kind: Kind; nativeId?: string; order: string[]; sameRank?: string[][]; name?: string; sourceKey?: string };
export type RocketMenuOrderPayload = {
  version: 1; sourceId: string; storeId: string; revision: number;
  merchantId: string; captureCommandId: string; targets: Target[];
};

type Mapping = { kind: string; targetId: string; externalId: string; externalParentId: string | null };
type Input = {
  sourceId: string; storeId: string; uberStoreId: string; merchantId: string;
  revision: number; captureCommandId: string; catalog: UberSourceCatalog;
  nodes: PlacementNode[]; mappings: Mapping[]; excludedSourceKeys?: string[]; quarantinedSourceKeys?: string[];
};

function physicalId(value: string | null) {
  try { return value === null ? '' : authorityPhysicalId('rocket_now', 'option', value, rocketMenuOrderScope.merchantId); }
  catch { return ''; }
}

export function buildRocketMenuOrderPayload(input: Input) {
  const targets: Target[] = [];
  const summary = rocketMenuOrderKinds.map(kind => ({ kind, planned: 0, blocked: 0, partial: 0 }));
  if (Object.entries(rocketMenuOrderScope).some(([key, value]) => input[key as keyof typeof rocketMenuOrderScope] !== value)
    || input.catalog.storeUuid !== input.uberStoreId || !input.captureCommandId || input.revision < 1) {
    return { payload: null, summary };
  }

  const excluded = new Set(input.excludedSourceKeys ?? []);
  const quarantined = new Set(input.quarantinedSourceKeys ?? []);
  const aliases = resolveUberOptionPlacement(input.nodes.filter(node => !quarantined.has(node.sourceKey)), input.mappings);
  for (const alias of aliases) excluded.add(alias.sourceKey);

  const nodes = new Map<string, PlacementNode[]>();
  for (const node of input.nodes) {
    if (node.archived) continue;
    const peers = nodes.get(node.sourceKey) ?? [];
    peers.push(node);
    nodes.set(node.sourceKey, peers);
  }
  const byTarget = new Map<string, Array<{ id: string; parent: string }>>();
  const byPhysical = new Map<string, Set<string>>();
  for (const mapping of input.mappings) {
    const key = `${mapping.kind}:${mapping.targetId}`;
    const rows = byTarget.get(key) ?? [];
    for (const externalId of mapping.externalId.split(',')) {
      const id = physicalId(externalId.trim());
      rows.push({ id, parent: physicalId(mapping.externalParentId) });
      if (!id) continue;
      const physicalKey = `${mapping.kind}:${id}`;
      const owners = byPhysical.get(physicalKey) ?? new Set<string>();
      owners.add(mapping.targetId);
      byPhysical.set(physicalKey, owners);
    }
    byTarget.set(key, rows);
  }

  function binding(key: string, kind: string, parent?: string) {
    const entries = nodes.get(key) ?? [];
    if (entries.length !== 1 || entries[0].kind !== kind || quarantined.has(key)) return [];
    const { targetId } = entries[0];
    const rows = byTarget.get(`${kind}:${targetId}`) ?? [];
    if ((kind !== 'option' && rows.length !== 1) || !rows.length || rows.some(row => !row.id
      || (parent !== undefined && row.parent !== parent) || byPhysical.get(`${kind}:${row.id}`)?.size !== 1)) return [];
    const ids = rows.map(row => row.id);
    return new Set(ids).size === ids.length ? ids.sort() : [];
  }

  function add(kind: Kind, sourceKey: string, name: string, nativeId: string, keys: string[], memberKind: string, parent?: string) {
    const wanted = keys.filter(key => !excluded.has(key));
    if (wanted.length < 2) return;
    const stat = summary.find(row => row.kind === kind)!;
    const resolved = wanted.map(key => binding(key, memberKind, parent));
    const order = resolved.flat();
    if ((kind !== 'categories' && !nativeId) || resolved.filter(ids => ids.length).length < 2 || new Set(order).size !== order.length) {
      stat.blocked++;
      return;
    }
    if (resolved.some(ids => !ids.length)) stat.partial++;
    stat.planned++;
    // A single Uber option can have several verified physical occurrences.
    // They share one source rank, so their internal merchant order is retained.
    const sameRank = resolved.filter(ids => ids.length > 1);
    targets.push({ kind, ...(nativeId ? { nativeId } : {}), order, ...(sameRank.length ? { sameRank } : {}), name, sourceKey });
  }

  const { sections, categories, entities, groups } = input.catalog;
  const categoryIds = [...new Set(sections.flatMap(section => section.categoryIds))];
  const positions = new Map(categoryIds.map((id, index) => [id, index]));
  const activeCategories = categories.filter(category => positions.has(category.id) && !excluded.has(`category:${category.id}`));
  // Two Uber sections can share a category. Conflicting precedence cannot be
  // projected onto one Rocket sequence, but individual category contents can.
  if (sections.every(section => section.categoryIds.every((id, index, ids) =>
    !index || positions.get(ids[index - 1])! < positions.get(id)!))) {
    add('categories', 'catalog', '', '', categoryIds.map(id => `category:${id}`), 'category');
  } else {
    summary[0].blocked++;
  }

  const attachedItems = new Set<string>();
  for (const category of activeCategories) {
    const key = `category:${category.id}`;
    const items = category.itemIds.filter(id => !excluded.has(`item:${id}`));
    for (const id of items) attachedItems.add(id);
    add('category_items', key, category.name, binding(key, 'category')[0], items.map(id => `item:${id}`), 'item');
  }
  for (const item of entities) {
    if (!attachedItems.has(item.id) || excluded.has(`item:${item.id}`)) continue;
    const key = `item:${item.id}`;
    add('item_groups', key, item.name, binding(key, 'item')[0], item.groupIds.map(id => `option_group:${id}`), 'option_group');
  }
  for (const group of groups) {
    const key = `option_group:${group.id}`;
    if (excluded.has(key)) continue;
    const id = binding(key, 'option_group')[0];
    add('options', key, group.name, id, group.optionIds.map(option => `option:${group.id}:${option}`), 'option', id);
  }
  const payload: RocketMenuOrderPayload | null = targets.length ? {
    version: 1, sourceId: input.sourceId, storeId: input.storeId, merchantId: input.merchantId,
    revision: input.revision, captureCommandId: input.captureCommandId, targets,
  } : null;
  return { payload, summary };
}

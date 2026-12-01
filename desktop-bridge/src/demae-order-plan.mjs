const sourceId = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value);
const nativeId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(value);
const unique = values => new Set(values).size === values.length;

export function sameDemaeOrderMembers(current, desired) {
  return Array.isArray(current) && Array.isArray(desired)
    && current.length === desired.length && unique(current) && unique(desired)
    && current.every(id => desired.includes(id));
}

export function preserveDemaeOrderSlots(current, desired) {
  if (!Array.isArray(current) || !Array.isArray(desired) || !desired.length
    || !current.every(nativeId) || !desired.every(nativeId) || !unique(current) || !unique(desired)) return null;
  const known = new Set(desired);
  if (current.filter(id => known.has(id)).length !== desired.length) return null;
  let index = 0;
  return current.map(id => known.has(id) ? desired[index++] : id);
}

/** An order-only reference never supplies a content, availability or creation identity. */
export function planDemaeGroupOrder(config, sourceGroup) {
  if (config.selectionPolicy !== 'preserve_native' || !Array.isArray(config.orderOnlyGroups)
      || !Array.isArray(config.rows) || !sourceId(sourceGroup?.id)) throw Error('demae_order_rules_unavailable');
  const policies = config.orderOnlyGroups.filter(row => row?.uberId === sourceGroup.id);
  if (policies.length !== 1) throw Error('demae_order_rules_unavailable');
  const policy = policies[0];
  if (!nativeId(policy.nativeId) || !Array.isArray(policy.memberReferences)
      || !Array.isArray(sourceGroup.members) || !sourceGroup.members.length
      || !sourceGroup.members.every(sourceId) || !unique(sourceGroup.members)) throw Error('demae_order_source_unverified');

  const groupRules = config.rows.filter(row => row.kind === 'option_group' && row.uberId === sourceGroup.id);
  const groupRule = groupRules[0];
  const nativeOwners = (kind, id) => config.rows.filter(row => row.kind === kind && row.ids.includes(id));
  if (groupRules.length !== 1 || groupRule.blocked !== false || groupRule.retirement === true
      || groupRule.ids.length !== 1 || groupRule.ids[0] !== policy.nativeId
      || nativeOwners('option_group', policy.nativeId).length !== 1) throw Error('demae_order_group_unverified');

  const refIds = policy.memberReferences.map(row => row?.nativeId);
  const refSources = policy.memberReferences.map(row => row?.uberId);
  if (!unique(refIds) || !unique(refSources) || !refIds.every(nativeId)
      || !refSources.every(id => sourceGroup.members.includes(id))) throw Error('demae_order_member_unverified');
  const refs = new Map(policy.memberReferences.map(row => [row.uberId, row.nativeId]));
  const order = sourceGroup.members.map(member => {
    const rows = config.rows.filter(row => row.kind === 'option' && row.uberId === member && row.parentUberId === sourceGroup.id);
    const row = rows[0];
    if (rows.length !== 1 || row.retirement === true
        || !(row.blocked === false || row.blocked === true && row.blockReason === 'staged_option_mapping')) {
      throw Error('demae_order_member_unverified');
    }
    if (refs.has(member)) {
      const id = refs.get(member);
      if (row.blocked || row.ids.length || nativeOwners('option', id).length) throw Error('demae_order_member_unverified');
      return id;
    }
    const id = row.ids[0];
    if (row.ids.length !== 1 || !nativeId(id) || nativeOwners('option', id).length !== 1) throw Error('demae_order_member_unverified');
    return id;
  });
  if (!unique(order)) throw Error('demae_order_member_unverified');
  return { groupId: policy.nativeId, order };
}

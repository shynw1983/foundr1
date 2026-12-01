import { sql } from './db';
import { getPosOptionSelectionRules } from './dine-in-option-selection';
import { readDineInMenus } from './store-dine-in-menu';
import type { PosBowlTicketSettings, PosKitchenTicketTemplateSettings } from './pos-printer';

export const invalidKitchenEmphasis = '現在の店舗メニューから、標準スープと数量を強調するグループを選んでください。';
export const staleKitchenEmphasisEditor = '厨房伝票の強調設定を保護するため、画面を更新してください。';
export const kitchenEmphasisJsonPath = '$.bowlTickets.kitchen.** ? (@.standardSoup.type() == "object" || @.quantityHighlightGroupIds.size() > 0)';

function byBrand(settings?: PosBowlTicketSettings) {
  return new Map([['', settings?.template], ...(settings?.templateVariants ?? []).map(variant => [variant.brandId, variant.template] as const)]);
}

export function hasKitchenEmphasis(settings: PosBowlTicketSettings) {
  return [...byBrand(settings).values()].some(template => template?.standardSoup || template?.quantityHighlightGroupIds?.length);
}

export function omitKitchenEmphasis(settings: PosBowlTicketSettings): PosBowlTicketSettings {
  const omit = (template: PosKitchenTicketTemplateSettings) => {
    const next = { ...template };
    delete next.standardSoup;
    delete next.quantityHighlightGroupIds;
    return next;
  };
  return { ...settings, template: settings.template ? omit(settings.template) : null,
    templateVariants: settings.templateVariants.map(variant => ({ ...variant, template: omit(variant.template) })) };
}

export async function validateKitchenEmphasisSelection(storeId: string, next: PosBowlTicketSettings, previous?: PosBowlTicketSettings) {
  const previousByBrand = byBrand(previous);
  const changes = [...byBrand(next)].flatMap(([brandId, template]) => {
    const old = previousByBrand.get(brandId);
    const soup = template?.standardSoup;
    const standardSoup = soup && (old?.standardSoup?.groupId !== soup.groupId || old.standardSoup.optionId !== soup.optionId) ? soup : null;
    const quantities = (template?.quantityHighlightGroupIds ?? []).filter(id => !old?.quantityHighlightGroupIds?.includes(id));
    return standardSoup || quantities.length ? [{ brandId, standardSoup, quantities }] : [];
  });
  if (!changes.length) return null;

  const groupIds = [...new Set(changes.flatMap(change => [...change.quantities, ...(change.standardSoup ? [change.standardSoup.groupId] : [])]))];
  const [storeMenus, assigned, sharedGroups] = await Promise.all([
    readDineInMenus(storeId),
    sql`select b.id::text from store_brands sb
      join brands b on b.id=sb.brand_id and b.status='active'
      where sb.store_id::text=${storeId}`,
    sql`select g.id::text, g.brand_id::text as "brandId", g.group_key as "groupKey",
        g.selection_type as "selectionType", g.rule_json as "ruleJson",
        coalesce(array_agg(o.id::text) filter (where o.id is not null), '{}'::text[]) as "optionIds"
      from menu_option_groups g
      join store_brands sb on sb.brand_id=g.brand_id and sb.store_id::text=${storeId}
      join brands b on b.id=g.brand_id and b.status='active'
      left join menu_options o on o.option_group_id=g.id and o.is_active
      where g.id::text=any(${groupIds}::text[]) and g.is_active
      group by g.id`
  ]);
  const assignedBrands = new Set(assigned.map(row => String(row.id)));
  const localMenus = storeMenus.menus.filter(menu => menu.enabled && assignedBrands.has(menu.brandId));
  const independentBrands = new Set(localMenus.map(menu => menu.brandId));
  const localGroups = localMenus.flatMap(menu => menu.catalog.optionGroups.filter(group => group.visible
    && group.brandId === menu.brandId && groupIds.includes(group.id)));
  const allowedGroups = new Map([
    ...sharedGroups.filter(row => !independentBrands.has(String(row.brandId))).map(row => {
      const group = {
        id: String(row.id), brandId: String(row.brandId), groupKey: String(row.groupKey),
        selectionType: String(row.selectionType), ruleJson: row.ruleJson as Record<string, unknown>, optionIds: row.optionIds as string[]
      };
      return [group.id, group] as const;
    }),
    ...localGroups.map(group => [group.id, { ...group, optionIds: group.options.filter(option => option.visible).map(option => option.id) }] as const)
  ]);
  for (const { brandId, standardSoup, quantities } of changes) {
    const isAllowed = (group: { brandId: string } | undefined) => group && (!brandId || group.brandId === brandId);
    if (standardSoup) {
      const group = allowedGroups.get(standardSoup.groupId);
      if (!group || !isAllowed(group) || getPosOptionSelectionRules(group).type !== 'single' || !group.optionIds.includes(standardSoup.optionId)) {
        return invalidKitchenEmphasis;
      }
    }
    for (const id of quantities) {
      const group = allowedGroups.get(id);
      if (!group || !isAllowed(group) || getPosOptionSelectionRules(group).perOptionMax <= 1) return invalidKitchenEmphasis;
    }
  }
  return null;
}

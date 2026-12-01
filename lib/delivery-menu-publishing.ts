export type DeliveryMenuPlatformKey = "uber_eats" | "rocket_now" | "demae_can";

export type MenuPlatformTargetSetting = {
  isEnabled?: boolean;
  nameOverride?: string;
  descriptionOverride?: string;
  priceOverride?: number | null;
  emojiMode?: "follow" | "show" | "hide";
  placementConfig?: Record<string, unknown>;
};

export type MenuProjectionItem = {
  id: string;
  externalId: string;
  name: string;
  category?: string;
  displayNames?: Record<string, string>;
  basePrice: number | null;
  isActive: boolean;
  platformSettings?: Partial<Record<DeliveryMenuPlatformKey, MenuPlatformTargetSetting>>;
};

export type MenuProjectionOption = {
  id: string;
  groupKey: string;
  optionKey: string;
  name: string;
  groupLabel?: string;
  displayNames?: Record<string, string>;
  priceDelta: number | null;
  isActive: boolean;
  platformSettings?: Partial<Record<DeliveryMenuPlatformKey, MenuPlatformTargetSetting>>;
};

export type UberMenuBaselineItem = {
  websiteId: string;
  name: string;
  uberPrice: number | null;
  websitePrice?: number | null;
};

export type UberMenuBaselineOption = {
  groupKey: string;
  optionKey: string;
  name: string;
  uberName: string;
  websitePrice: number | null;
  uberPrice: number | null;
};

export type MenuPlatformBaselineEntry = {
  targetId?: string;
  externalId?: string;
  externalParentId?: string;
  groupKey?: string;
  optionKey?: string;
  name: string;
  price: number | null;
  sourceBasePrice?: number | null;
  isActive?: boolean;
  metadata?: Record<string, unknown>;
};

export type MenuPlatformBaseline = {
  capturedAt: string | null;
  items: MenuPlatformBaselineEntry[];
  options: MenuPlatformBaselineEntry[];
  complete?: boolean;
  missingTargets?: string[];
};

export type DeliveryPlatformRule = {
  name: string;
  ruleVersion: string;
  nameMode: "multilingual_join" | "japanese" | "japanese_chinese_parentheses";
  optionParenthesesStyle?: "fullwidth" | "ascii";
  emojiMode: "preserve" | "strip";
  priceMode: "base" | "high_tier" | "uber_exact";
  priceMultiplier: number;
  roundingMode: "nearest" | "ceil" | "floor";
  roundingUnit: number;
  requiredLanguages: readonly string[];
  groupLimits: Record<string, number>;
};

export type MenuPublishChangeKind = "create" | "rename" | "reprice" | "update" | "move" | "disable" | "delete";

export type MenuPublishPreviewChange = {
  id: string;
  targetType: "item" | "option" | "category" | "option_group" | "other";
  targetId?: string;
  targetLabel: string;
  locationLabel?: string;
  kind: MenuPublishChangeKind;
  summary: string;
  currentValue?: string;
  projectedValue?: string;
  currentState?: Record<string, unknown>;
  projectedState?: Record<string, unknown>;
  confidence: "confirmed" | "provisional";
  requiresExplicitConfirmation?: boolean;
};

export type MenuPlatformReconciliationIssue = {
  id: string;
  targetType: "item" | "option";
  targetId: string;
  targetLabel: string;
  locationLabel: string;
  issueKind: "missing" | "multiple";
  candidates: Array<{
    externalId: string;
    name: string;
    price: number | null;
  }>;
};

export type MenuPublishPreviewPlatform = {
  platformKey: DeliveryMenuPlatformKey;
  platformName: string;
  ruleVersion: string;
  baselineStatus: "ready" | "confirmed" | "missing";
  baselineCapturedAt: string | null;
  changes: MenuPublishPreviewChange[];
  reconciliationIssues: MenuPlatformReconciliationIssue[];
  warnings: string[];
  blockers: string[];
};

const multilingualOrder = ["zh", "ko", "en"] as const;
const emojiPattern = /[\p{Extended_Pictographic}\u{13000}-\u{1342F}\uFE0F\u200D\u20E3]/gu;

export const deliveryPlatformRules: Record<DeliveryMenuPlatformKey, DeliveryPlatformRule> = {
  uber_eats: {
    name: "Uber Eats",
    ruleVersion: "uber-v2",
    nameMode: "multilingual_join",
    emojiMode: "preserve",
    priceMode: "high_tier",
    priceMultiplier: 1.25,
    roundingMode: "nearest",
    roundingUnit: 1,
    requiredLanguages: multilingualOrder,
    groupLimits: {}
  },
  rocket_now: {
    name: "Rocket Now",
    ruleVersion: "rocket-v5",
    nameMode: "japanese_chinese_parentheses",
    optionParenthesesStyle: "ascii",
    emojiMode: "strip",
    priceMode: "uber_exact",
    priceMultiplier: 1,
    roundingMode: "nearest",
    roundingUnit: 1,
    requiredLanguages: ["zh"],
    groupLimits: { standard: 35, basic: 24, premium: 20, vip: 3, noodles: 2, "noodle-replacement": 2, "cold-noodles": 1 }
  },
  demae_can: {
    name: "出前館",
    ruleVersion: "demae-v2",
    nameMode: "multilingual_join",
    emojiMode: "strip",
    priceMode: "base",
    priceMultiplier: 1,
    roundingMode: "nearest",
    roundingUnit: 1,
    requiredLanguages: multilingualOrder,
    groupLimits: {}
  }
};

function stripEmoji(value: string) {
  return value.replace(emojiPattern, "").replace(/\s{2,}/g, " ").trim();
}

function applyEmojiRule(value: string, rule: DeliveryPlatformRule, setting?: MenuPlatformTargetSetting) {
  const mode = setting?.emojiMode === "show"
    ? "preserve"
    : setting?.emojiMode === "hide"
      ? "strip"
      : rule.emojiMode;
  return mode === "strip" ? stripEmoji(value) : value.trim();
}

function uberAuthoritativeJapaneseName(
  platformKey: DeliveryMenuPlatformKey,
  fallbackName: string,
  platformSettings?: MenuProjectionItem["platformSettings"] | MenuProjectionOption["platformSettings"]
) {
  if (platformKey !== "rocket_now") return fallbackName;
  const uberName = String(platformSettings?.uber_eats?.nameOverride ?? "").trim();
  return uberName ? (uberName.split(/[|｜]/u)[0]?.trim() || fallbackName) : fallbackName;
}

function nativeDeliveryText(platformKey: DeliveryMenuPlatformKey, value: string) {
  return platformKey === "demae_can"
    ? value.replace(/[Ａ-Ｚａ-ｚ０-９]/gu, char => char.normalize("NFKC"))
      .replace(/[\uFF66-\uFF9F]+/gu, chars => chars.normalize("NFKC"))
      .replace(/[!"#$&'~^@{}`;\[\]?_,()]/gu, char => String.fromCharCode(char.charCodeAt(0) + 0xFEE0))
      .replace(/[ \u3000]{2,}/gu, " ")
    : platformKey === "rocket_now" ? value.replace(/[Ａ-Ｚａ-ｚ０-９]/gu, char => char.normalize("NFKC")).replaceAll("＆", "・").replaceAll("！", "!").replaceAll("（", "(").replaceAll("）", ")").replace(/[%％]/gu, "pct").replace(/[？]/gu, "") : value;
}

export function projectDeliveryDescription(platformKey: DeliveryMenuPlatformKey, value: string) {
  // Demae applies the same prohibited-character validator to descriptions,
  // with at most two consecutive line breaks. Keep every word and paragraph.
  if(platformKey!=="demae_can")return value;
  return nativeDeliveryText(platformKey,value.replace(emojiPattern, "")).replaceAll("─", "-").replace(/\n{3,}/gu,"\n\n");
}

export function projectDeliveryName(
  platformKey: DeliveryMenuPlatformKey,
  name: string,
  displayNames: Record<string, string> = {},
  setting?: MenuPlatformTargetSetting,
  rule: DeliveryPlatformRule = deliveryPlatformRules[platformKey],
  targetType: "item" | "option" = "item"
) {
  // Demae's native option-name validator rejects ASCII parentheses, including
  // those in translated names. Preserve their meaning with full-width forms.
  const nativeName = (value: string) => nativeDeliveryText(platformKey,value);
  const sourceName = String(setting?.nameOverride ?? "").trim() || name.trim();
  if (setting?.nameOverride && setting.placementConfig?.useExactNameOverride === true) {
    return nativeName(applyEmojiRule(sourceName, rule, setting));
  }
  if (rule.nameMode === "japanese") return nativeName(applyEmojiRule(sourceName, rule, setting));
  if (rule.nameMode === "japanese_chinese_parentheses") {
    const japanese = nativeName(applyEmojiRule(sourceName, rule, setting));
    const chinese = nativeName(applyEmojiRule(String(displayNames.zh ?? ""), rule, setting));
    if (!chinese || chinese === japanese) return japanese;
    return platformKey === "rocket_now" || targetType === "option" && rule.optionParenthesesStyle === "ascii"
      ? `${japanese}(${chinese})`
      : `${japanese}（${chinese}）`;
  }
  return [sourceName, ...multilingualOrder.map((language) => displayNames[language])]
    .map((value) => nativeName(applyEmojiRule(String(value ?? ""), rule, setting)))
    .filter(Boolean)
    .join("｜");
}

export function projectNewHighTierPrice(basePrice: number) {
  return Math.round(basePrice * 1.25);
}

export function projectDeliveryPrice(
  platformKey: DeliveryMenuPlatformKey,
  basePrice: number | null,
  setting?: MenuPlatformTargetSetting,
  rule: DeliveryPlatformRule = deliveryPlatformRules[platformKey]
) {
  if (setting?.priceOverride !== undefined && setting.priceOverride !== null) return Number(setting.priceOverride);
  if (basePrice === null || !Number.isFinite(basePrice)) return null;
  const raw = Number(basePrice) * Number(rule.priceMultiplier || 1);
  const unit = Math.max(1, Number(rule.roundingUnit || 1));
  const scaled = raw / unit;
  const rounded = rule.roundingMode === "ceil" ? Math.ceil(scaled) : rule.roundingMode === "floor" ? Math.floor(scaled) : Math.round(scaled);
  return rounded * unit;
}

function yen(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "未設定";
  return `¥${Math.round(value).toLocaleString("ja-JP")}`;
}

function comparableDeliveryName(value: string) {
  return String(value ?? "")
    .split(/[|｜]/u)
    .map((part) => part.trim().replace(/\s+/gu, " "))
    .join("｜");
}

function missingRequiredTranslations(
  entries: Array<{ isActive: boolean; displayNames?: Record<string, string> }>,
  requiredLanguages: readonly string[]
) {
  return entries.filter((entry) => entry.isActive).reduce((total, entry) => (
    total + requiredLanguages.filter((language) => !String(entry.displayNames?.[language] ?? "").trim()).length
  ), 0);
}

type BuildPreviewInput = {
  uberAuthority?: boolean;
  items: MenuProjectionItem[];
  options: MenuProjectionOption[];
  platformBaselines?: Partial<Record<DeliveryMenuPlatformKey, MenuPlatformBaseline>>;
  platformRules?: Partial<Record<DeliveryMenuPlatformKey, DeliveryPlatformRule>>;
  uberBaselineItems?: UberMenuBaselineItem[];
  uberBaselineOptions?: UberMenuBaselineOption[];
  uberBaselineCapturedAt?: string | null;
};

function normalizedBaseline(input: BuildPreviewInput): Partial<Record<DeliveryMenuPlatformKey, MenuPlatformBaseline>> {
  const supplied = input.platformBaselines ?? {};
  if (supplied.uber_eats) return supplied;
  const legacyItems = input.uberBaselineItems ?? [];
  const legacyOptions = input.uberBaselineOptions ?? [];
  if (!legacyItems.length && !legacyOptions.length) return supplied;
  return {
    ...supplied,
    uber_eats: {
      capturedAt: input.uberBaselineCapturedAt ?? null,
      items: legacyItems.map((item): MenuPlatformBaselineEntry => ({
        externalId: item.websiteId,
        name: item.name,
        price: item.uberPrice,
        sourceBasePrice: item.websitePrice ?? (
          item.uberPrice === null ? null : Math.round((item.uberPrice * 0.8) / 10) * 10
        ),
        isActive: true
      })),
      options: legacyOptions.map((option): MenuPlatformBaselineEntry => ({
        groupKey: option.groupKey,
        optionKey: option.optionKey,
        name: option.uberName,
        price: option.uberPrice,
        sourceBasePrice: option.websitePrice,
        isActive: true
      }))
    }
  };
}

function findItemBaseline(item: MenuProjectionItem, entries: MenuPlatformBaselineEntry[]) {
  return entries.find((entry) => entry.targetId === item.id)
    ?? entries.find((entry) => entry.externalId && entry.externalId === item.externalId);
}

function findOptionBaseline(option: MenuProjectionOption, entries: MenuPlatformBaselineEntry[]) {
  return entries.find((entry) => entry.targetId === option.id)
    ?? entries.find((entry) => entry.groupKey === option.groupKey && entry.optionKey === option.optionKey);
}

function compareTarget(input: {
  platform: MenuPublishPreviewPlatform;
  platformKey: DeliveryMenuPlatformKey;
  rule: DeliveryPlatformRule;
  targetType: "item" | "option";
  target: MenuProjectionItem | MenuProjectionOption;
  baseline?: MenuPlatformBaselineEntry;
  basePrice: number | null;
  setting?: MenuPlatformTargetSetting;
  sharedHighTierPrice?: number | null;
}) {
  const { platform, platformKey, rule, targetType, target, baseline, basePrice, setting, sharedHighTierPrice } = input;
  const sourceOwned = target.platformSettings?.uber_eats?.placementConfig?.authoritativeSource === 'uber_eats';
  if (sourceOwned && platformKey === 'uber_eats') return;
  const enabled = target.isActive && setting?.isEnabled !== false;
  const createHidden = !baseline && (sourceOwned || setting?.placementConfig?.createHidden === true);
  const locationLabel = targetType === "item"
    ? `分類: ${(target as MenuProjectionItem).category || "未分類"}`
    : `選択グループ: ${(target as MenuProjectionOption).groupLabel || (target as MenuProjectionOption).groupKey || "未設定"}`;
  const authoritativeName = uberAuthoritativeJapaneseName(platformKey, target.name, target.platformSettings);
  const projectedName = projectDeliveryName(platformKey, authoritativeName, target.displayNames, sourceOwned?undefined:setting, rule, targetType);
  const hasPlatformPriceOverride = setting?.priceOverride !== undefined && setting.priceOverride !== null;
  const uberExactPrice = target.platformSettings?.uber_eats?.priceOverride;
  const inheritedHighTierPrice = !hasPlatformPriceOverride && rule.priceMode === "uber_exact" && uberExactPrice !== null && uberExactPrice !== undefined
    ? Number(uberExactPrice)
    : !hasPlatformPriceOverride && rule.priceMode === "high_tier" && sharedHighTierPrice !== null && sharedHighTierPrice !== undefined
      ? Number(sharedHighTierPrice)
      : null;
  const authoritativePrice = platformKey === 'rocket_now' ? uberExactPrice : basePrice;
  if (sourceOwned && (authoritativePrice === null || authoritativePrice === undefined || !Number.isSafeInteger(Number(authoritativePrice)) || Number(authoritativePrice) < 0)) {
    platform.blockers.push(`${target.name}: 同期元の確定価格がありません。推定価格では配信しません。`);
    return;
  }
  const projectedPrice = sourceOwned ? Number(authoritativePrice) : inheritedHighTierPrice ?? projectDeliveryPrice(platformKey, basePrice, setting, rule);
  const projectedState = { name: projectedName, price: projectedPrice, sourceBasePrice: basePrice, isActive: enabled && !createHidden && (!sourceOwned || baseline?.isActive!==false) };
  if (!baseline) {
    if (!enabled) return;
    platform.changes.push({
      id: `${platformKey}:${targetType}:${target.id}:create`,
      targetType,
      targetId: target.id,
      targetLabel: target.name,
      locationLabel,
      kind: "create",
      summary: `${platform.platformName} に対応する${targetType === "item" ? "商品" : "選択肢"}がありません。`,
      projectedValue: `${projectedName} / ${yen(projectedPrice)}`,
      projectedState,
      confidence: setting?.placementConfig?.confirmedPlatformCreate === true
        ? "confirmed"
        : platform.baselineStatus === "missing" ? "provisional" : "confirmed"
    });
    return;
  }
  const currentState = { name: baseline.name, price: baseline.price, isActive: baseline.isActive !== false, externalId: baseline.externalId ?? "" };
  if (!enabled && baseline.isActive !== false) {
    platform.changes.push({
      id: `${platformKey}:${targetType}:${target.id}:disable`,
      targetType,
      targetId: target.id,
      targetLabel: target.name,
      locationLabel,
      kind: "disable",
      summary: `${platform.platformName} では販売停止にします。`,
      currentValue: baseline.name,
      projectedValue: "販売停止",
      currentState,
      projectedState,
      confidence: "confirmed",
      requiresExplicitConfirmation: true
    });
    return;
  }
  if (!enabled) return;
  if (baseline.isActive === false && !sourceOwned) {
    platform.changes.push({
      id: `${platformKey}:${targetType}:${target.id}:update`,
      targetType,
      targetId: target.id,
      targetLabel: target.name,
      locationLabel,
      kind: "update",
      summary: `${platform.platformName} で販売を再開します。`,
      currentValue: "販売停止",
      projectedValue: projectedName,
      currentState,
      projectedState,
      confidence: "confirmed"
    });
  }
  if (comparableDeliveryName(projectedName) !== comparableDeliveryName(baseline.name)) {
    platform.changes.push({
      id: `${platformKey}:${targetType}:${target.id}:rename`,
      targetType,
      targetId: target.id,
      targetLabel: target.name,
      locationLabel,
      kind: "rename",
      summary: `${platform.platformName} の名称を更新します。`,
      currentValue: baseline.name,
      projectedValue: projectedName,
      currentState,
      projectedState,
      confidence: "confirmed"
    });
  }
  // Always compare the platform price with the current authoritative projection.
  // A price edited directly in a platform keeps the same OS sourceBasePrice, so gating
  // this comparison on a source-price change would incorrectly hide that edit.
  if (projectedPrice !== null && Number(projectedPrice) !== Number(baseline.price)) {
    platform.changes.push({
      id: `${platformKey}:${targetType}:${target.id}:reprice`,
      targetType,
      targetId: target.id,
      targetLabel: target.name,
      locationLabel,
      kind: "reprice",
      summary: sourceOwned
        ? platformKey==='rocket_now'?'Uber Eats の実価格と完全一致させます。':'OS 基準価格と完全一致させます。'
        : inheritedHighTierPrice !== null
        ? "Uber Eats の確定済み配達価格を共通価格として反映します。"
        : hasPlatformPriceOverride
          ? "プラットフォーム個別価格を反映します。"
        : `基礎価格から ${rule.priceMultiplier} 倍で算出した価格です。`,
      currentValue: yen(baseline.price),
      projectedValue: yen(projectedPrice),
      currentState,
      projectedState,
      confidence: sourceOwned || hasPlatformPriceOverride || inheritedHighTierPrice !== null ? "confirmed" : "provisional"
    });
  }
}

export function buildDeliveryMenuPublishPreview(input: BuildPreviewInput) {
  const baselines = normalizedBaseline(input);
  const rules = { ...deliveryPlatformRules, ...(input.platformRules ?? {}) };
  const activeEntries = [...input.items, ...input.options].filter((entry) => entry.isActive);
  const platforms = (Object.keys(deliveryPlatformRules) as DeliveryMenuPlatformKey[]).map((platformKey) => {
    const rule = rules[platformKey];
    const baseline = baselines[platformKey];
    const platform: MenuPublishPreviewPlatform = {
      platformKey,
      platformName: rule.name,
      ruleVersion: rule.ruleVersion,
      baselineStatus: baseline && baseline.complete !== false ? "ready" : "missing",
      baselineCapturedAt: baseline?.capturedAt ?? null,
      changes: [],
      reconciliationIssues: [],
      warnings: [],
      blockers: []
    };
    if(input.uberAuthority && platformKey==='uber_eats') {
      platform.warnings.push('Uber はメニュー原本です。OS から名称・価格・構成を上書きしません。');
      return platform;
    }
    let unresolvedBaselineTargets = baseline?.missingTargets?.length ?? 0;
    if (baseline?.missingTargets?.length) {
      const unhandledMissingLabels = [...baseline.missingTargets];
      const addIssue = (targetType: "item" | "option", target: MenuProjectionItem | MenuProjectionOption) => {
        const setting = target.platformSettings?.[platformKey];
        if (setting?.isEnabled === false) return;
        const candidates = (targetType === "item" ? baseline.items : baseline.options).filter((entry) => entry.targetId === target.id);
        // The Bridge currently reports missing targets by label. When an item and
        // an option share that label, a uniquely captured item must not consume
        // the option's missing marker (or vice versa).
        if (candidates.length === 1) return;
        const missingIndex = unhandledMissingLabels.findIndex((label) => label === target.name);
        if (missingIndex < 0) return;
        unhandledMissingLabels.splice(missingIndex, 1);
        if (candidates.length === 0 && setting?.placementConfig?.confirmedPlatformCreate === true) return;
        platform.reconciliationIssues.push({
          id: `${platformKey}:${targetType}:${target.id}`,
          targetType,
          targetId: target.id,
          targetLabel: target.name,
          locationLabel: targetType === "item"
            ? `分類: ${(target as MenuProjectionItem).category || "未分類"}`
            : `選択グループ: ${(target as MenuProjectionOption).groupLabel || (target as MenuProjectionOption).groupKey || "未設定"}`,
          issueKind: candidates.length > 1 ? "multiple" : "missing",
          candidates: candidates.map((entry) => ({ externalId: entry.externalId ?? "", name: entry.name, price: entry.price }))
        });
      };
      for (const target of input.items) addIssue("item", target);
      for (const target of input.options) addIssue("option", target);
      unresolvedBaselineTargets = unhandledMissingLabels.length + platform.reconciliationIssues.length;
    }
    if (baseline && baseline.complete === false && unresolvedBaselineTargets === 0) platform.baselineStatus = "confirmed";

    for (const item of input.items) {
      compareTarget({
        platform,
        platformKey,
        rule,
        targetType: "item",
        target: item,
        baseline: findItemBaseline(item, baseline?.items ?? []),
        basePrice: item.basePrice,
        setting: item.platformSettings?.[platformKey],
        sharedHighTierPrice: null
      });
    }
    for (const option of input.options) {
      compareTarget({
        platform,
        platformKey,
        rule,
        targetType: "option",
        target: option,
        baseline: findOptionBaseline(option, baseline?.options ?? []),
        basePrice: option.priceDelta,
        setting: option.platformSettings?.[platformKey],
        sharedHighTierPrice: null
      });
    }

    // A target without a captured platform counterpart needs an explicit choice.
    // Keep it out of the passive diff list until the operator confirms creation
    // or disables it for this platform. This also catches targets omitted from a
    // Bridge missingTargets list, which previously appeared as non-actionable
    // provisional create rows.
    if (baseline) {
      const targetsByKey = new Map<string, MenuProjectionItem | MenuProjectionOption>();
      for (const item of input.items) targetsByKey.set(`item:${item.id}`, item);
      for (const option of input.options) targetsByKey.set(`option:${option.id}`, option);

      for (const change of platform.changes) {
        if (change.kind !== "create" || !change.targetId || (change.targetType !== "item" && change.targetType !== "option")) continue;
        const target = targetsByKey.get(`${change.targetType}:${change.targetId}`);
        if (!target) continue;
        const setting = target.platformSettings?.[platformKey];
        if (setting?.placementConfig?.confirmedPlatformCreate === true) continue;
        const issueId = `${platformKey}:${change.targetType}:${change.targetId}`;
        if (platform.reconciliationIssues.some((issue) => issue.id === issueId)) continue;
        platform.reconciliationIssues.push({
          id: issueId,
          targetType: change.targetType,
          targetId: change.targetId,
          targetLabel: change.targetLabel,
          locationLabel: change.locationLabel ?? (change.targetType === "item" ? "分類: 未分類" : "選択グループ: 未設定"),
          issueKind: "missing",
          candidates: []
        });
      }

      const unresolvedIssueIds = new Set(platform.reconciliationIssues.map((issue) => issue.id));
      platform.changes = platform.changes.filter((change) => (
        change.kind !== "create"
        || !change.targetId
        || (change.targetType !== "item" && change.targetType !== "option")
        || !unresolvedIssueIds.has(`${platformKey}:${change.targetType}:${change.targetId}`)
      ));
      unresolvedBaselineTargets = Math.max(unresolvedBaselineTargets, platform.reconciliationIssues.length);
      if (platform.reconciliationIssues.length > 0) platform.baselineStatus = "missing";
    }

    const missingTranslations = missingRequiredTranslations(activeEntries, rule.requiredLanguages);
    if (missingTranslations > 0) platform.blockers.push(`商品・選択肢に必須翻訳の未入力が ${missingTranslations} 欄あります。`);
    if (!baseline) platform.blockers.push("現在のプラットフォームメニュー基準が未取込のため、正確な差分を確定できません。");
    else if (unresolvedBaselineTargets > 0) {
      const missingCount = platform.reconciliationIssues.filter((issue) => issue.issueKind === "missing").length;
      const multipleCount = platform.reconciliationIssues.filter((issue) => issue.issueKind === "multiple").length;
      platform.blockers.push(platform.reconciliationIssues.length
        ? `対応未確認の未検出 ${missingCount}件・候補重複 ${multipleCount}件があります。下の「対応確認」を開いて処理してください。`
        : `基準取込で一致しない対象が ${unresolvedBaselineTargets}件あります。再取込して確認してください。`);
    }

    if (baseline) {
      for (const entry of baseline.items) {
        if (!input.items.some((item) => entry.targetId === item.id || (entry.externalId && entry.externalId === item.externalId))) {
          platform.changes.push({
            id: `${platformKey}:orphan:item:${entry.externalId ?? entry.name}`,
            targetType: "item",
            targetLabel: entry.name,
            locationLabel: "Uber 側の商品一覧",
            kind: "delete",
            summary: "OS に対応商品がないプラットフォーム既存商品です。自動削除しません。",
            currentValue: entry.name,
            currentState: {
              name: entry.name,
              price: entry.price,
              isActive: entry.isActive !== false,
              externalId: entry.externalId ?? ""
            },
            confidence: "confirmed",
            requiresExplicitConfirmation: true
          });
        }
      }
      for (const entry of baseline.options) {
        if (!input.options.some((option) => entry.targetId === option.id || (entry.groupKey === option.groupKey && entry.optionKey === option.optionKey))) {
          platform.changes.push({
            id: `${platformKey}:orphan:option:${entry.externalId ?? `${entry.groupKey}:${entry.optionKey}`}`,
            targetType: "option",
            targetLabel: entry.name,
            locationLabel: entry.groupKey ? `Uber 側グループ: ${entry.groupKey}` : "Uber 側の選択肢一覧",
            kind: "delete",
            summary: "OS に対応選択肢がないプラットフォーム既存データです。自動削除しません。",
            currentValue: entry.name,
            currentState: {
              name: entry.name,
              price: entry.price,
              isActive: entry.isActive !== false,
              externalId: entry.externalId ?? ""
            },
            confidence: "confirmed",
            requiresExplicitConfirmation: true
          });
        }
      }
    }

    if (platformKey === "rocket_now") {
      const standardCount = input.options.filter((option) => option.isActive && option.groupKey === "standard").length;
      if (standardCount > rule.groupLimits.standard) {
        platform.warnings.push(`Standard Topping は Rocket で ${rule.groupLimits.standard}件＋${standardCount - rule.groupLimits.standard}件に自動分割されます。`);
      }
    }
    if (platformKey === "demae_can") {
      platform.warnings.push("商品種別に応じて「選択面・変更面・選択冷面」を変換し、調味の直後に配置します。");
    }
    platform.changes.sort((left, right) => left.kind.localeCompare(right.kind) || left.targetLabel.localeCompare(right.targetLabel, "ja"));
    return platform;
  });

  return {
    generatedAt: new Date().toISOString(),
    mode: "read_only" as const,
    platforms
  };
}

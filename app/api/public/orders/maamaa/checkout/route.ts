import { createCustomerOrder, createPickupCode, updateCustomerOrder } from "../../../../../../lib/customer-orders";
import { calculateCouponDiscount, getUsableMemberCoupon, resolveMemberForOrder } from "../../../../../../lib/loyalty";
import { getMaamaaCompatibleMenu, type MaamaaMenuSection, type MaamaaPricedOption } from "../../../../../../lib/maamaa-compatible-menu";
import { getActiveStorePaymentAccount } from "../../../../../../lib/store-payment-accounts";
import { getStoreCashBusinessDayState, isPickupWithinBusinessHours } from "../../../../../../lib/store-business-hours";
import { getStoreReservationWindowsForDate } from "../../../../../../lib/store-reservation-windows";
import { getTemporaryClosureForPickup } from "../../../../../../lib/store-temporary-closures";
import { findUnderMinimumMaamaaBowls, maamaaMinimumBowlTotal, quoteMaamaa } from "../../../../../../lib/maamaa-order-policy";
import { maamaaSameDayReceptionStartTime } from "../../../../../../lib/maamaa-reception-policy";

export const dynamic = "force-dynamic";

function compareDateTime(dateA: string, timeA: string, dateB: string, timeB: string) {
  return `${dateA}T${timeA}`.localeCompare(`${dateB}T${timeB}`);
}

function normalizeMinimumPickupMinutes(value: unknown, fallback: number) {
  if (value === null || value === undefined || value === "") return fallback;
  const minutes = Math.round(Number(value));
  if (!Number.isFinite(minutes)) return fallback;
  return Math.max(0, Math.min(240, minutes));
}

function getTokyoMinimumPickup(leadMinutes: number) {
  const now = new Date();
  const minimum = new Date(now.getTime() + leadMinutes * 60 * 1000);
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
  const [date, time] = formatter.format(minimum).split(" ");
  return { date, time };
}

function getTokyoNow() {
  return getTokyoMinimumPickup(0);
}

function findChoice(items: MaamaaPricedOption[], id: string, required = true) {
  if (!id && !required) return null;
  return items.find((item) => item.id === id || item.name === id) ?? null;
}

function selectedIdsForSection(body: Record<string, unknown>, section: MaamaaMenuSection) {
  const selections = body.selections && typeof body.selections === "object" ? body.selections as Record<string, unknown> : {};
  const fromSelections = selections[section.id];
  const fromSections = body.sections && typeof body.sections === "object" ? (body.sections as Record<string, unknown>)[section.id] : undefined;
  const raw = fromSelections ?? fromSections ?? body[section.id] ?? [];
  return Array.isArray(raw) ? raw.map(String).filter(Boolean) : [];
}

function countChoices(items: MaamaaPricedOption[]) {
  const counts = new Map<string, { item: MaamaaPricedOption; quantity: number }>();
  for (const item of items) {
    const current = counts.get(item.id);
    counts.set(item.id, { item, quantity: (current?.quantity ?? 0) + 1 });
  }
  return Array.from(counts.values());
}

function quantityLabel(name: string, quantity: number) {
  return quantity > 1 ? `${name} x${quantity}` : name;
}

function komojuAuthHeader(secretKey: string) {
  return `Basic ${Buffer.from(`${secretKey}:`).toString("base64")}`;
}

function selectedFlavorIds(body: Record<string, unknown>) {
  const raw = body.specialFlavors ?? body.flavors ?? body.specialFlavor ?? [];
  return Array.isArray(raw) ? raw.map(String).filter(Boolean) : String(raw || "").trim() ? [String(raw)] : [];
}

function validateBuildableItem(rawItem: Record<string, unknown>, menu: Awaited<ReturnType<typeof getMaamaaCompatibleMenu>>["baseMenu"]) {
  const requestedProductId = String(rawItem.productId || rawItem.baseSoupId || menu.baseSoup.id);
  const selectedProduct = requestedProductId === menu.baseSoup.id
    ? menu.baseSoup
    : menu.presetSoups.find((item) => item.id === requestedProductId);
  if (!selectedProduct || selectedProduct.websiteEnabled === false || selectedProduct.isAvailable === false) {
    return { error: "Invalid menu item" };
  }
  const allowed = (key: string) => selectedProduct.customizationGroupKeys?.includes(key) ?? true;
  const allowReplacement = allowed("noodle-replacement");
  if (rawItem.selections && typeof rawItem.selections === "object" &&
      Object.keys(rawItem.selections).some(key => !allowed(key) || !menu.menuSections.some(s => s.id === key))) {
    return { error: "Invalid selection group" };
  }
  if ((!allowReplacement && Array.isArray(rawItem.noodleChanges) && rawItem.noodleChanges.length) ||
      (!allowed("special-flavor") && selectedFlavorIds(rawItem).length)) return { error: "Invalid selection" };
  const noodleChangeIds = allowReplacement && Array.isArray(rawItem.noodleChanges)
    ? rawItem.noodleChanges.map(String).filter(Boolean)
    : [];
  if (noodleChangeIds.length > menu.noodleReplacementRule.limit) {
    return { error: `麺の種類を変更するは${menu.noodleReplacementRule.limit}個まで選択できます。数量を減らしてから、もう一度お試しください。` };
  }
  const noodleChangeCounts = new Map<string, number>();
  noodleChangeIds.forEach((id) => noodleChangeCounts.set(id, (noodleChangeCounts.get(id) ?? 0) + 1));
  if ([...noodleChangeCounts.values()].some((quantity) => quantity > menu.noodleReplacementRule.perOptionMax)) {
    return { error: `同じ麺の種類は${menu.noodleReplacementRule.perOptionMax}個まで選択できます。` };
  }
  const noodleChanges = noodleChangeIds.map((id) => findChoice(menu.noodleReplacementOptions, id, true));
  if (noodleChanges.some((item) => !item)) return { error: "Invalid noodle replacement" };

  const medicinalSpice = allowed("medicinal-spice") ? findChoice(menu.medicinalSpiceOptions, String(rawItem.medicinalSpice || rawItem.medicinalSpiceOption || rawItem.spice || ""), menu.medicinalSpiceOptions.length > 0) : null;
  const heat = allowed("heat") ? findChoice(menu.heatLevels, String(rawItem.heat || rawItem.heatLevel || ""), menu.heatLevels.length > 0) : null;
  const numb = allowed("numb") ? findChoice(menu.numbLevels, String(rawItem.numb || rawItem.numbLevel || ""), menu.numbLevels.length > 0) : null;
  const specialFlavorItems = selectedFlavorIds(rawItem).map((id) => findChoice(menu.specialFlavors, id, true));

  if ((allowed("medicinal-spice") && menu.medicinalSpiceOptions.length && !medicinalSpice) || (allowed("heat") && menu.heatLevels.length && !heat) || (allowed("numb") && menu.numbLevels.length && !numb)) {
    return { error: "Invalid soup customization" };
  }
  if (specialFlavorItems.some((item) => !item)) {
    return { error: "Invalid special flavor" };
  }
  if (specialFlavorItems.length > 6 || new Set(selectedFlavorIds(rawItem)).size !== specialFlavorItems.length) {
    return { error: "味変・追加調味は6個まで、同じ項目は1個まで選択できます。" };
  }

  let selectionError = "";
  const selectedSections = menu.menuSections
    .filter((section) => allowed(section.id))
    .map((section) => {
    const ids = selectedIdsForSection(rawItem, section);
    if (ids.length > section.limit) {
      selectionError = `${section.title}は${section.limit}個まで選択できます。数量を減らしてから、もう一度お試しください。`;
      return { section, items: [] };
    }
    const counts = new Map<string, number>();
    ids.forEach((id) => counts.set(id, (counts.get(id) ?? 0) + 1));
    if ([...counts.values()].some((quantity) => quantity > section.perOptionMax)) {
      selectionError = `${section.title}の同じ項目は${section.perOptionMax}個まで選択できます。数量を減らしてから、もう一度お試しください。`;
      return { section, items: [] };
    }
    const items = ids.map((id) => findChoice(section.items, id, true));
    if (items.some((item) => !item)) {
      selectionError = `Invalid selection in ${section.title}`;
      return { section, items: [] };
    }
    return { section, items: items as MaamaaPricedOption[] };
  });
  if (selectionError) return { error: selectionError };

  const optionItems = [medicinalSpice, heat, numb, ...specialFlavorItems].filter(Boolean) as MaamaaPricedOption[];
  const toppingItems = selectedSections.flatMap((section) => section.items);
  const amount = selectedProduct.price +
    (noodleChanges.filter(Boolean) as MaamaaPricedOption[]).reduce((sum, item) => sum + item.price, 0) +
    optionItems.reduce((sum, item) => sum + item.price, 0) +
    toppingItems.reduce((sum, item) => sum + item.price, 0);
  if (amount <= 0) return { error: "Invalid amount" };

  const customizationLabels = [
    medicinalSpice?.name,
    heat ? `辛さ: ${heat.name}` : "",
    numb ? `痺れ: ${numb.name}` : "",
    ...((specialFlavorItems.filter(Boolean) as MaamaaPricedOption[]).map((item) => `味変: ${item.name}`)),
    ...countChoices(noodleChanges.filter(Boolean) as MaamaaPricedOption[])
      .map(({ item, quantity }) => `麺の変更: ${quantityLabel(item.name, quantity)}`)
  ].filter(Boolean);
  const sectionLabels = selectedSections
    .filter((section) => section.items.length)
    .map(({ section, items }) => `${section.title}: ${countChoices(items).map(({ item, quantity }) => quantityLabel(item.name, quantity)).join(", ")}`);
  const detailLabel = [...customizationLabels, ...sectionLabels].join("\n");

  return {
    amount,
    selectedProduct,
    noodleChanges: noodleChanges.filter(Boolean) as MaamaaPricedOption[],
    detailLabel,
    optionItems,
    toppingItems,
    selectedSections,
    medicinalSpice,
    heat,
    numb,
    specialFlavorItems: specialFlavorItems.filter(Boolean) as MaamaaPricedOption[],
    sectionLabels
  };
}

function buildMaamaaItemPayload(
  item: Exclude<ReturnType<typeof validateBuildableItem>, { error: string }>,
  index: number,
  baseSoup: Awaited<ReturnType<typeof getMaamaaCompatibleMenu>>["baseMenu"]["baseSoup"]
) {
  return {
    itemIndex: index + 1,
    baseSoup: {
      id: item.selectedProduct.id,
      menuCatalogItemId: item.selectedProduct.menuCatalogItemId || baseSoup.menuCatalogItemId,
      name: item.selectedProduct.name,
      price: item.selectedProduct.price
    },
    customization: {
      medicinalSpice: item.medicinalSpice ? { id: item.medicinalSpice.id, name: item.medicinalSpice.name, price: item.medicinalSpice.price } : null,
      heat: item.heat ? { id: item.heat.id, name: item.heat.name, price: item.heat.price } : null,
      numb: item.numb ? { id: item.numb.id, name: item.numb.name, price: item.numb.price } : null,
      specialFlavors: item.specialFlavorItems.map((flavor) => ({ id: flavor.id, name: flavor.name, price: flavor.price })),
      noodleChanges: countChoices(item.noodleChanges).map(({ item: noodle, quantity }) => ({
        id: noodle.id,
        name: noodle.name,
        price: noodle.price,
        quantity,
        linePrice: noodle.price * quantity
      }))
    },
    sections: item.selectedSections.map(({ section, items }) => ({
      sectionId: section.id,
      sectionTitle: section.title,
      items: countChoices(items).map(({ item: selectedItem, quantity }) => ({
        id: selectedItem.id,
        name: selectedItem.name,
        price: selectedItem.price,
        quantity,
        linePrice: selectedItem.price * quantity
      }))
    })),
    amount: item.amount,
    detailLabel: item.detailLabel
  };
}

function buildMaamaaProductionLabels(item: Exclude<ReturnType<typeof validateBuildableItem>, { error: string }>) {
  return [
    item.medicinalSpice?.name ?? "",
    item.heat ? `辛さ: ${item.heat.name}` : "",
    item.numb ? `痺れ: ${item.numb.name}` : "",
    ...countChoices(item.noodleChanges).map(({ item: noodle, quantity }) => `麺の変更: ${quantityLabel(noodle.name, quantity)}`),
    ...item.specialFlavorItems.map((flavor) => `味変: ${flavor.name}`),
    ...countChoices(item.toppingItems).map(({ item: topping, quantity }) => quantityLabel(topping.name, quantity))
  ].filter(Boolean);
}

function buildMaamaaStoredCustomizations(item: Exclude<ReturnType<typeof validateBuildableItem>, { error: string }>) {
  const coreOptions = [item.medicinalSpice, item.heat, item.numb, ...item.specialFlavorItems].filter(Boolean) as MaamaaPricedOption[];
  return [
    ...(item.noodleChanges.length ? [{
      groupId: "maamaa-noodle-changes",
      groupKey: "maamaa-noodle-changes",
      groupName: "麺の変更",
      selectionType: "multiple",
      optionIds: item.noodleChanges.map((option) => option.id),
      optionKeys: item.noodleChanges.map((option) => option.id),
      optionLabels: item.noodleChanges.map((option) => option.name),
      optionPrices: item.noodleChanges.map((option) => option.price)
    }] : []),
    ...(coreOptions.length ? [{
      groupId: "maamaa-core",
      groupKey: "maamaa-core",
      groupName: "スープ・辛さ・痺れ",
      selectionType: "multiple",
      optionIds: coreOptions.map((option) => option.id),
      optionKeys: coreOptions.map((option) => option.id),
      optionLabels: coreOptions.map((option) => option.name),
      optionPrices: coreOptions.map((option) => option.price)
    }] : []),
    ...item.selectedSections.map(({ section, items: selectedItems }) => ({
      groupId: section.id,
      groupKey: section.id,
      groupName: section.title,
      selectionType: "multiple",
      optionIds: selectedItems.map((option) => option.id),
      optionKeys: selectedItems.map((option) => option.id),
      optionLabels: selectedItems.map((option) => option.name),
      optionPrices: selectedItems.map((option) => option.price)
    }))
  ];
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return Response.json({ error: "Invalid request body" }, { status: 400 });

  const storeId = String(body.store || "");
  const pickupDate = String(body.pickupDate || "");
  const pickup = String(body.pickup || "");
  const completionUrl = String(body.completionUrl || "");
  const completionPath = String(body.completionPath || "/order-complete");
  const completionSummary = (body.completionSummary || {}) as Record<string, unknown>;
  const shortagePreference = String(body.shortagePreference || "");
  if (!['substitute_or_refund', 'refund'].includes(shortagePreference)) {
    return Response.json({ error: "Please select how shortages should be handled" }, { status: 400 });
  }

  const { brandId, baseMenu: menu } = await getMaamaaCompatibleMenu(storeId);
  const publicStore = menu.stores.find(store => store.id === storeId || store.osStoreId === storeId);
  if (!publicStore) return Response.json({ error: "Unknown store" }, { status: 400 });
  const paymentAccount = await getActiveStorePaymentAccount({
    storeId: publicStore.osStoreId,
    provider: "komoju",
    allowFallback: false
  });
  if (!paymentAccount?.secretKey) {
    return Response.json({ code: "STORE_PAYMENT_NOT_CONFIGURED", error: "KOMOJU is not configured for this store." }, { status: 500 });
  }

  const operation = menu.storeOperation;
  if (!operation.reservationsEnabled) {
    return Response.json({ error: "Reservations are temporarily paused for this store" }, { status: 409 });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(pickupDate) || !/^\d{2}:\d{2}$/.test(pickup)) {
    return Response.json({ error: "Invalid pickup time" }, { status: 400 });
  }
  const minimumPickupMinutes = normalizeMinimumPickupMinutes(operation.minimumPickupMinutes, 15);
  const tokyoNow = getTokyoNow();
  const minimumPickup = getTokyoMinimumPickup(minimumPickupMinutes);
  const businessDay = getStoreCashBusinessDayState(operation.businessHours);
  const isOvernightContinuation = businessDay.status === "business_open" && businessDay.businessDate !== tokyoNow.date;
  if (operation.acceptanceMode !== "force_open" && tokyoNow.time < maamaaSameDayReceptionStartTime && !isOvernightContinuation) {
    return Response.json({ error: `Maamaa web reservations are available from ${maamaaSameDayReceptionStartTime}` }, { status: 400 });
  }
  if (compareDateTime(pickupDate, pickup, minimumPickup.date, minimumPickup.time) < 0) {
    return Response.json({ error: `Pickup time must be at least ${minimumPickupMinutes} minutes from now` }, { status: 400 });
  }
  const pickupDateTime = `${pickupDate}T${pickup}`;
  const rollingWindow = operation.manual24Hours && operation.acceptanceMode === "force_open" && operation.reservationWindows;
  if (!rollingWindow && (!businessDay.openAt || !businessDay.closeAt || pickupDateTime < businessDay.openAt
    || (businessDay.closeExclusive ? pickupDateTime >= businessDay.closeAt : pickupDateTime > businessDay.closeAt))) {
    return Response.json({ error: "Pickup time is outside the current business day" }, { status: 409 });
  }
  if (!isPickupWithinBusinessHours(operation.businessHours, pickupDate, pickup)) {
    return Response.json({ error: "Pickup time is outside store business hours" }, { status: 409 });
  }
  const reservationWindows = rollingWindow ? rollingWindow.filter(w => w.date === pickupDate) : await getStoreReservationWindowsForDate({
    storeId: publicStore.osStoreId,
    pickupDate,
    businessHours: operation.businessHours,
    ignoreStaffSchedule: operation.acceptanceMode === "force_open"
  });
  if (rollingWindow && !reservationWindows.some(w => pickup >= w.start && pickup <= w.end)) {
    return Response.json({ code: "RESERVATION_CONFLICT", error: "Slot not available" }, { status: 409 });
  }
  if (!reservationWindows.some((window) => pickup >= window.start && pickup <= window.end)) {
    return Response.json({ error: "Pickup time is outside confirmed staff schedule" }, { status: 409 });
  }
  const temporaryClosure = await getTemporaryClosureForPickup(publicStore.osStoreId, pickupDate, pickup);
  if (temporaryClosure) {
    return Response.json({ error: temporaryClosure.publicMessage || temporaryClosure.reason || "Selected pickup time is temporarily unavailable" }, { status: 409 });
  }

  if (operation.reservationWindows && !operation.reservationWindows.some(w => w.date===pickupDate && pickup>=w.start && pickup<=w.end)) {
    return Response.json({ code: "RESERVATION_CONFLICT", error: "Slot not available" }, { status: 409 });
  }
  const requestedItems = Array.isArray(body.items) && body.items.length
    ? body.items.map((item) => item as Record<string, unknown>)
    : [body];
  if (!requestedItems.length || requestedItems.length > 12) {
    return Response.json({ error: "Invalid order items" }, { status: 400 });
  }
  if (requestedItems.some(item => !item || typeof item !== "object")) return Response.json({error:"Invalid menu item"}, {status:400});
  const validatedItems = requestedItems.map((item) => validateBuildableItem(item, menu));
  const invalidItem = validatedItems.find((item) => "error" in item);
  if (invalidItem && "error" in invalidItem) {
    return Response.json({ error: invalidItem.error }, { status: 400 });
  }
  const buildableItems = validatedItems as Array<Exclude<ReturnType<typeof validateBuildableItem>, { error: string }>>;
  const underMinimumItems = findUnderMinimumMaamaaBowls(
    buildableItems.map(({ amount, selectedProduct }) => ({
      amount,
      productId: selectedProduct.id,
      category: selectedProduct !== menu.baseSoup && "category" in selectedProduct &&
        Number.isSafeInteger(selectedProduct.price) && selectedProduct.price > 0
        ? selectedProduct.category : undefined
    })),
    publicStore.osStoreId
  );
  if (underMinimumItems.length) {
    return Response.json({
      code: "BOWL_TOTAL_TOO_LOW",
      error: "一杯あたり¥1,000以上になるように具材を追加してください。",
      minimumBowlTotal: maamaaMinimumBowlTotal,
      underMinimumItems
    }, { status: 400 });
  }
  const subtotalAmount = buildableItems.reduce((sum, item) => sum + item.amount, 0);

  const pricing = operation.webPricing;
  if ((body.pricingRevision ?? 0) !== (pricing?.revision ?? 0) ||
      (pricing && !Number.isSafeInteger(completionSummary.total))) {
    return Response.json({ code: "PRICE_CHANGED", error: "Menu price has changed" }, { status: 409 });
  }
  let pickupCode = createPickupCode("M");
  const hasMemberReference = Boolean(body.memberId || body.memberToken || body.memberEmail || body.identitySubject);
  const member = hasMemberReference ? await resolveMemberForOrder({
    memberId: body.memberId as string | undefined,
    memberToken: body.memberToken as string | undefined,
    phone: body.memberPhone as string | undefined,
    email: body.memberEmail as string | undefined,
    displayName: body.memberName as string | undefined,
    identityProvider: body.identityProvider as string | undefined,
    identitySubject: body.identitySubject as string | undefined,
    identityLabel: body.identityLabel as string | undefined,
    metadata: { source: "maamaa_web" }
  }) : null;
  const couponId = String(body.couponId || "");
  const requestedCoupon = couponId && member?.id ? await getUsableMemberCoupon(member.id, couponId, { brandId }) : null;
  if (couponId && !requestedCoupon) return Response.json({ code: "RESERVATION_CONFLICT", error: "Selected coupon is not available" }, { status: 409 });
  const candidate = requestedCoupon ? calculateCouponDiscount(requestedCoupon, subtotalAmount) : 0;
  if (requestedCoupon && candidate <= 0) return Response.json({ error: "Selected coupon cannot be applied to this order" }, { status: 400 });
  const { amount, webDiscountAmount, couponDiscountAmount } =
    quoteMaamaa(subtotalAmount, pricing?.discountPercent ?? 0, candidate);
  const coupon = couponDiscountAmount ? requestedCoupon : null;
  if (buildableItems.some((item, index) => {
    const summary = requestedItems[index].completionSummary as {total?: number} | undefined;
    return summary && summary.total !== item.amount;
  }) || (completionSummary.total != null && completionSummary.total !== amount)) {
    return Response.json({ code: "PRICE_CHANGED", error: "Menu price has changed" }, { status: 409 });
  }
  const minimumAllowedTime = pickupDate === minimumPickup.date ? minimumPickup.time : "00:00";
  const earliestAvailablePickupTime = reservationWindows
    .filter((window) => window.end >= minimumAllowedTime)
    .map((window) => window.start > minimumAllowedTime ? window.start : minimumAllowedTime)
    .at(0) ?? minimumAllowedTime;
  const pickupTiming = pickup === earliestAvailablePickupTime ? "earliest" : "scheduled";
  const itemSummaries = buildableItems.map((item, index) => ({
    name: `${item.selectedProduct.name}${buildableItems.length > 1 ? ` #${index + 1}` : ""}`,
    detailLabel: item.detailLabel || "カスタマイズなし",
    sectionLabel: item.sectionLabels.join("\n") || "トッピングなし"
  }));
  const detailLabel = itemSummaries.map((item, index) => `${index + 1}. ${item.name}\n${item.detailLabel}`).join("\n\n");

  const create = () => createCustomerOrder({
    brandId,
    storeId: publicStore.osStoreId,
    orderSource: "maamaa_web",
    paymentProvider: "komoju",
    paymentAccountId: paymentAccount.id || undefined,
    memberId: member?.id,
    pickupCode,
    pickupDate,
    pickupTime: pickup,
    amount,
    shortagePreference: shortagePreference as "substitute_or_refund" | "refund",
    customerSummary: {
      total: amount,
      brand: "maamaa",
      store: publicStore.label,
      paymentAccountName: paymentAccount.accountName,
      pickupTiming,
      minimumPickupMinutesAtOrder: minimumPickupMinutes,
      memberId: member?.id ?? "",
      memberNumber: member?.memberNumber ?? "",
      subtotalAmount,
      webPricing: pricing ?? null,
      webDiscountAmount,
      couponId: coupon?.id ?? "",
      couponCode: coupon?.couponCode ?? "",
      couponName: coupon?.name ?? "",
      couponDiscountAmount,
      shortagePreference,
      customer: {
        name: completionSummary.name ?? body.name ?? "",
        phone: completionSummary.phone ?? body.phone ?? ""
      },
      maamaa: {
        schema: "maamaa_buildable_v1",
        baseSoup: {
          id: buildableItems[0].selectedProduct.id,
          menuCatalogItemId: buildableItems[0].selectedProduct.menuCatalogItemId,
          name: buildableItems[0].selectedProduct.name,
          price: buildableItems[0].selectedProduct.price
        },
        items: buildableItems.map((item, index) => buildMaamaaItemPayload(item, index, menu.baseSoup))
      }
    },
    drink: buildableItems.length === 1 ? buildableItems[0].selectedProduct.name : itemSummaries.map((item) => item.name).join("\n"),
    size: detailLabel || "カスタマイズなし",
    temperature: "",
    sweetness: "",
    ice: "",
    option: "",
    toppings: itemSummaries.map((item, index) => `${index + 1}. ${item.sectionLabel}`).join("\n\n") || "トッピングなし",
    items: buildableItems.map((item) => ({
      menuCatalogItemId: item.selectedProduct.menuCatalogItemId,
      itemName: item.selectedProduct.name,
      sizeKey: "maamaa_buildable",
      sizeLabel: item.detailLabel || "カスタマイズなし",
      temperature: "",
      sweetness: "",
      ice: "",
      optionKey: item.specialFlavorItems.map((flavor) => flavor.id).join(","),
      optionLabel: item.specialFlavorItems.map((flavor) => `味変: ${flavor.name}`).join(", "),
      toppingKeys: [
        item.medicinalSpice?.id ?? "",
        item.heat?.id ?? "",
        item.numb?.id ?? "",
        ...item.specialFlavorItems.map((flavor) => flavor.id),
        ...item.toppingItems.map((topping) => topping.id)
      ].filter(Boolean),
      toppingLabels: buildMaamaaProductionLabels(item),
      customizations: buildMaamaaStoredCustomizations(item),
      amount: item.amount
    }))
  });
  let localOrder;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      localOrder = await create();
      break;
    } catch (error) {
      if ((error as {code?: string}).code !== "22012") throw error;
      if (attempt === 2) return Response.json({ code: "RESERVATION_CONFLICT", error: "Slot or coupon not available" }, { status: 409 });
      pickupCode = createPickupCode("M");
    }
  }
  if (!localOrder) return Response.json({ error: "Order could not be created" }, { status: 500 });

  const redirectBase = completionUrl || new URL(completionPath, request.url).toString();
  const redirectUrl = new URL(redirectBase);
  redirectUrl.searchParams.set("orderId", localOrder.id);
  redirectUrl.searchParams.set("pickupCode", pickupCode);
  redirectUrl.searchParams.set("pickupDate", pickupDate);
  redirectUrl.searchParams.set("pickupTime", pickup);
  redirectUrl.searchParams.set("drink", String(completionSummary.drink || menu.baseSoup.name));
  redirectUrl.searchParams.set("size", String(completionSummary.size || detailLabel || "カスタマイズなし"));
  redirectUrl.searchParams.set("total", String(amount));
  if (couponDiscountAmount) redirectUrl.searchParams.set("couponDiscount", String(couponDiscountAmount));

  const sessionPayload: Record<string, unknown> = {
    mode: "payment",
    amount,
    currency: "JPY",
    return_url: redirectUrl.toString(),
    default_locale: "ja",
    metadata: {
      orderId: localOrder.id,
      pickupCode,
      brand: "maamaa",
      storeId: publicStore.osStoreId,
      paymentAccountId: paymentAccount.id || ""
    },
    payment_data: {
      external_order_num: localOrder.id,
      capture: "auto"
    }
  };
  if (paymentAccount.paymentTypes.length) sessionPayload.payment_types = paymentAccount.paymentTypes;

  const komojuResponse = await fetch("https://komoju.com/api/v1/sessions", {
    method: "POST",
    headers: {
      Authorization: komojuAuthHeader(paymentAccount.secretKey),
      "X-KOMOJU-IDEMPOTENCY": `checkout-${localOrder.id}`,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify(sessionPayload),
    signal: AbortSignal.timeout(15000)
  }).catch(() => null);
  const komojuBody = await komojuResponse?.json().catch(() => null);
  if (!komojuResponse?.ok || !komojuBody?.session_url || !komojuBody.id) {
    await updateCustomerOrder(localOrder.id, { status: "checkout_failed", paymentStatus: "failed" });
    return Response.json({ code: "KOMOJU_SESSION_FAILED", error: "KOMOJU checkout could not be created", }, { status: 502 });
  }

  await updateCustomerOrder(localOrder.id, {
    paymentProvider: "komoju",
    paymentAccountId: paymentAccount.id || undefined,
    paymentSessionId: komojuBody.id || ""
  });

  return Response.json({
    amount,
    checkoutUrl: komojuBody.session_url,
    sessionId: komojuBody.id,
    localOrderId: localOrder.id,
    pickupCode
  }, { headers: { "Cache-Control": "no-store" } });
}

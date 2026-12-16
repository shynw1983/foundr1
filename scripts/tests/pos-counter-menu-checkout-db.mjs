// Exercise real POS GET/POST, order SQL and receipt persistence on isolated PostgreSQL.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDineInMenuFixture, fixtureUuid as uuid } from './store-dine-in-menu-fixture.mjs';

const f = await createDineInMenuFixture(process.cwd());
const { db, ids, state } = f;
const pos = f.reloadPos();
const json = async (response, status = 200) => {
  assert.equal(response.status, status, await response.clone().text());
  return response.json();
};
const readPos = async (suffix = '') => json(await pos.GET(f.request(`/api/store/pos?storeId=${ids.store}${suffix}`)));
const migration = readFileSync('db/migrations/20261107_pos_counter_menu_policy.sql', 'utf8');
let operation = 9900;
const edit = async (menu, change) => json(await f.mutateMenu({ revision: menu.revision, operationId: uuid(operation++), ...change }));
const checks = [];
const check = name => checks.push(name);
const savePolicy = policy => db.query('update pos_store_settings set counter_menu_policy=$1::jsonb where store_id=$2', [JSON.stringify(policy), ids.store]);
const selection = (group, option) => ({ groupId: group.id, optionIds: [option.id] });
const orderBody = async (orderType, items, patch = {}) => {
  const current = await readPos();
  return { ...f.baseBody, offlineClientOrderId: uuid(operation++), discountPresetKey: '', orderType,
    posFulfillmentPolicyVersion: 1, dineInAssociationVersion: 1, posMenuRevision: current.posMenuRevision,
    dineInMenuRevision: current.dineInMenuRevision, counterMenuPolicyRevision: current.counterMenuPolicyRevision,
    cashTenderedAmount: 5000, items, ...patch };
};
const writeOrder = async (orderType, items, patch = {}, status = 200) => {
  const body = await orderBody(orderType, items, patch);
  return { body, result: await json(await pos.POST(f.request('/api/store/pos', body)), status) };
};
const rows = async (id) => (await db.query(`select id::text,menu_catalog_item_id::text,measured_quantity::float,amount::int,customizations
  from store_customer_order_items where order_id=$1 order by sort_order`, [id])).rows;
const receipt = async (id) => (await db.query("select payload from pos_print_documents where order_id=$1 and kind='receipt'", [id])).rows[0].payload;

try {
  await f.installMigration();
  await db.exec('alter table pos_store_settings drop column if exists counter_menu_policy');
  assert.equal((await readPos()).posSettings.counterMenuPolicy.sharedMenuForTakeout, false);
  await db.exec(migration);
  await db.exec(migration);
  let menu = await edit({ revision: '' }, { action: 'initialize' });
  const bowl = menu.catalog.items.find(item => item.sourceItemId === ids.menu);
  const soup = menu.catalog.optionGroups.find(group => group.sourceGroupId === ids.optionGroup);
  const topping = menu.catalog.optionGroups.find(group => group.sourceGroupId === ids.premiumGroup);
  const beef = topping.options.find(option => option.sourceOptionId === ids.beef);
  const bowlLine = { menuCatalogItemId: bowl.id, quantity: 1, measuredQuantity: 250, weightMeasurement: { mode: 'manual_net' },
    selectedOptions: [selection(soup, soup.options[0]), selection(topping, beef)], preparationNote: '重量と食材を確認' };
  const before = await f.counts();
  await writeOrder('takeout', [bowlLine], {}, 400);
  assert.deepEqual(await f.counts(), before);
  check('existing separate policy and pre-migration read keep store-local item out of legacy takeout');

  menu = await edit(menu, { action: 'createCategory', name: '酒類' });
  const beerCategory = menu.catalog.categories.find(category => category.name === '酒類');
  menu = await edit(menu, { action: 'createItem', name: '缶ビール', categoryId: beerCategory.id, itemKind: 'drink', price: 550, pricingMode: 'fixed' });
  const beer = menu.catalog.items.find(item => item.category === '酒類');
  menu = await edit(menu, { action: 'setFulfillmentMode', kind: 'category', targetId: beerCategory.id, fulfillmentMode: 'immediate' });
  menu = await edit(menu, { action: 'createOptionGroup', itemId: bowl.id, name: '同時にお渡し', selectionType: 'single' });
  const group = menu.catalog.optionGroups.find(entry => entry.name === '同時にお渡し');
  menu = await edit(menu, { action: 'linkItemOptions', targetId: group.id, itemIds: [beer.id] });
  const option = menu.catalog.optionGroups.find(entry => entry.id === group.id).options[0];
  const withLinkedBeer = { ...bowlLine, selectedOptions: [...bowlLine.selectedOptions, selection(group, option)] };
  const beerLine = { menuCatalogItemId: beer.id, quantity: 1, selectedOptions: [] };
  const enabled = { sharedMenuForTakeout: true, standardTaxCategoryIds: [beerCategory.id], takeoutRestrictedCategoryIds: [] };
  let sourceBefore = await f.masterSnapshot();
  await savePolicy(enabled);
  const current = await readPos();
  assert.equal(current.posSettings.counterMenuPolicy.sharedMenuForTakeout, true);
  assert.equal(current.counterMenuPolicyRevision, (await readPos('&menuRevisionOnly=1')).counterMenuPolicyRevision);
  assert.equal(current.dineInMenu.items.find(item => item.id === beer.id).counterStandardTax, true);
  assert.equal(current.dineInMenu.optionGroups.find(entry => entry.id === group.id).options[0].counterStandardTax, true);
  assert.ok(current.dineInMenu.items.find(item => item.id === bowl.id));
  assert.ok(!current.dineInMenu.items.some(item => item.sourceItemId === ids.otherItem));
  const dine = (await writeOrder('eat_in', [withLinkedBeer])).result;
  const takeoutRequest = await writeOrder('takeout', [withLinkedBeer]);
  const takeaway = takeoutRequest.result;
  assert.equal(dine.amount, 2200);
  assert.equal(takeaway.amount, dine.amount);
  assert.deepEqual(dine.taxBreakdown, [{ rate: 10, grossAmount: 2200, taxAmount: 200 }]);
  assert.deepEqual(takeaway.taxBreakdown, [{ rate: 8, grossAmount: 1650, taxAmount: 123 }, { rate: 10, grossAmount: 550, taxAmount: 50 }]);
  assert.equal(takeaway.servingTickets.length, 1);
  const roundingMigration = readFileSync('db/migrations/20261110_pos_payment_rounding.sql', 'utf8');
  await db.exec('alter table pos_store_settings drop column payment_rounding');
  assert.deepEqual((await readPos()).posSettings.paymentRounding, { cash: false, qr: false, card: false });
  await db.exec(roundingMigration);
  await db.exec(roundingMigration);
  const settingsApi = f.reload('app/api/os/pos/settings/route.ts');
  const settingsBody = { section: 'general', storeId: ids.store, dineInEnabled: true, takeoutEnabled: true,
    dineInTaxRate: 10, takeoutTaxRate: 8, externalPaymentTerminalBrand: 'PayCAS', priceTaxMode: 'tax_included',
    posBrandSettings: [] };
  const saveRounding = (paymentRounding, storeId = ids.store) => settingsApi.POST(f.request('/api/os/pos/settings', {
    ...settingsBody, storeId, ...(paymentRounding ? { paymentRounding } : {})
  }));
  await json(await saveRounding({ cash: true }, ids.other), 403);
  const roundedLine = { ...withLinkedBeer, measuredQuantity: 251 };
  const quote = (paymentMethod, offlineExpectedAmount, paymentRoundingQuote) => ({
    paymentMethod, offlineExpectedAmount, paymentRoundingQuote
  });
  const beforeCashless = await f.counts();
  await writeOrder('takeout', [roundedLine], quote('cashless', 2204, 0), 400);
  assert.deepEqual(await f.counts(), beforeCashless);
  for (const method of ['cash', 'qr', 'card']) {
    const toggles = { cash: method === 'cash', qr: method === 'qr', card: method === 'card' };
    assert.deepEqual((await json(await saveRounding(toggles))).settings.paymentRounding, toggles);
    assert.deepEqual((await json(await saveRounding())).settings.paymentRounding, toggles);
    assert.deepEqual((await readPos()).posSettings.paymentRounding, toggles);
    const beforeWrongQuote = await f.counts();
    await writeOrder('takeout', [roundedLine], quote(method, 2204, 0), 409);
    assert.deepEqual(await f.counts(), beforeWrongQuote);
    const rounded = await writeOrder('takeout', [roundedLine], quote(method, 2200, 4));
    assert.equal(rounded.result.amount, 2200);
    assert.equal(rounded.result.paymentRoundingAmount, 4);
    assert.equal(rounded.result.cashChangeAmount, method === 'cash' ? 2800 : null);
    assert.equal(rounded.result.taxBreakdown.reduce((sum, bucket) => sum + bucket.grossAmount, 0), 2200);
    const ticket = await receipt(rounded.result.orderId);
    assert.equal(ticket.order.totalAmount, 2200);
    assert.match(ticket.order.note, /端数調整 -¥4/);
    const stored = (await db.query('select amount, payment_provider, customer_summary from store_customer_orders where id=$1', [rounded.result.orderId])).rows[0];
    assert.equal(Number(stored.amount), 2200);
    assert.equal(stored.payment_provider, method);
    assert.equal(stored.customer_summary.paymentRoundingAmount, 4);
    for (const otherMethod of ['cash', 'qr', 'card', 'other'].filter(value => value !== method)) {
      const { result } = await writeOrder('takeout', [roundedLine], quote(otherMethod, 2204, 0));
      assert.equal(result.amount, 2204);
      assert.equal(result.paymentRoundingAmount, 0);
    }
    const retry = await json(await pos.POST(f.request('/api/store/pos', rounded.body)));
    assert.equal(retry.orderId, rounded.result.orderId);
    assert.equal(retry.paymentRoundingAmount, 4);
  }
  await json(await saveRounding({ cash: false, qr: false, card: false }));
  check('store-scoped rounding, exact quote rejection, three independent methods, cash change, saved tax and receipt');

  const takeoutLine = (await rows(takeaway.orderId))[0];
  assert.equal(takeoutLine.measured_quantity, 250);
  assert.equal(takeoutLine.menu_catalog_item_id, ids.menu);
  assert.ok(takeoutLine.customizations.some(choice => choice.linkedItemIds?.includes(beer.sourceItemId) || JSON.stringify(choice).includes(beer.sourceItemId)));
  const mixedReceipt = await receipt(takeaway.orderId);
  assert.deepEqual(mixedReceipt.order.taxBreakdown, takeaway.taxBreakdown);
  assert.equal(mixedReceipt.order.totalAmount, 2200);
  assert.match(mixedReceipt.order.note, /8%.*10%/);
  check('both channels use the same local weighed line and linked modifier, gross unchanged, immutable mixed tax receipt');

  const beerOnly = (await writeOrder('takeout', [beerLine])).result;
  assert.equal(beerOnly.amount, 550);
  assert.equal(beerOnly.hasPreparation, false);
  assert.equal(beerOnly.servingTickets.length, 0);
  assert.deepEqual(beerOnly.taxBreakdown, [{ rate: 10, grossAmount: 550, taxAmount: 50 }]);
  const reduced = (await writeOrder('takeout', [bowlLine])).result;
  assert.deepEqual(reduced.taxBreakdown, [{ rate: 8, grossAmount: 1650, taxAmount: 123 }]);
  check('food-only is reduced rate; alcohol-only is standard and retains immediate handoff');

  // An exchange ticket covers the fixed-price body, not its linked paid drink.
  menu = await edit(menu, { action: 'createItem', name: '固定価格の食事', categoryId: menu.catalog.categories.find(category => category.name === '麻辣湯').id,
    itemKind: 'fixed_product', price: 1000, pricingMode: 'fixed' });
  const meal = menu.catalog.items.find(item => item.name === '固定価格の食事');
  menu = await edit(menu, { action: 'createOptionGroup', itemId: meal.id, name: '食事と一緒に', selectionType: 'single' });
  const mealGroup = menu.catalog.optionGroups.find(entry => entry.name === '食事と一緒に');
  menu = await edit(menu, { action: 'linkItemOptions', targetId: mealGroup.id, itemIds: [beer.id] });
  const mealBeer = menu.catalog.optionGroups.find(entry => entry.id === mealGroup.id).options[0];
  sourceBefore = await f.masterSnapshot();
  const couponId = uuid(operation++), memberId = uuid(operation++);
  await db.query("insert into member_coupons(id,member_id,brand_id,name,issued_source) values($1,$2,$3,'無料券','stamp_campaign')", [couponId, memberId, ids.brand]);
  Object.assign(f.modules.loyalty, {
    resolveMemberForOrder: async input => input.memberId === memberId ? { id: memberId } : null,
    getUsableMemberCoupon: async () => ({ id: couponId, brandId: ids.brand, issuedSource: 'stamp_campaign', name: '無料券' }),
    isMemberExchangeCoupon: coupon => coupon.issuedSource === 'stamp_campaign',
    calculateCouponDiscount: (_coupon, _subtotal, eligible) => Math.max(0, ...eligible)
  });
  const exchange = (await writeOrder('takeout', [{ menuCatalogItemId: meal.id, quantity: 1, selectedOptions: [selection(mealGroup, mealBeer)] }], { couponId, memberId })).result;
  assert.equal(exchange.amount, 550);
  assert.equal(exchange.couponDiscountAmount, 1000);
  assert.deepEqual(exchange.taxBreakdown, [{ rate: 10, grossAmount: 550, taxAmount: 50 }]);
  assert.equal((await db.query('select used_order_id::text as id from member_coupons where id=$1', [couponId])).rows[0].id, exchange.orderId);
  check('exchange voucher covers the food base; paid alcohol retains its full standard-rate gross');

  await savePolicy({ ...enabled, takeoutRestrictedCategoryIds: [beerCategory.id] });
  const restrictedBefore = await f.counts();
  for (const items of [[beerLine], [withLinkedBeer]]) {
    const reject = (await writeOrder('takeout', items, {}, 400)).result;
    assert.equal(reject.code, 'POS_COUNTER_TAKEOUT_RESTRICTED');
  }
  const stale = (await writeOrder('takeout', [bowlLine], { counterMenuPolicyRevision: current.counterMenuPolicyRevision }, 409)).result;
  assert.equal(stale.code, 'POS_COUNTER_MENU_CHANGED');
  await writeOrder('takeout', [bowlLine], { counterMenuPolicyRevision: undefined }, 409);
  await writeOrder('takeout', [bowlLine], { dineInMenuRevision: 'stale' }, 409);
  await writeOrder('takeout', [{ ...bowlLine, menuCatalogItemId: ids.menu }], {}, 400);
  await writeOrder('takeout', [{ ...bowlLine, measuredQuantity: undefined }], {}, 400);
  await writeOrder('other', [bowlLine], {}, 400);
  await writeOrder('takeout', [bowlLine], { storeId: ids.other }, 403);
  assert.deepEqual(await f.counts(), restrictedBefore);
  assert.equal((await writeOrder('eat_in', [beerLine])).result.amount, 550);
  const replay = await json(await pos.POST(f.request('/api/store/pos', takeoutRequest.body)));
  assert.equal(replay.duplicate, true);
  assert.deepEqual(replay.taxBreakdown, takeaway.taxBreakdown);
  assert.deepEqual(await receipt(takeaway.orderId), mixedReceipt);
  check('restricted linked or standalone items and stale or forged requests write nothing; saved receipt replays unchanged');

  const transaction = f.sql.transaction;
  const raceBefore = await f.counts();
  f.sql.transaction = async statements => {
    await savePolicy({ ...enabled, sharedMenuForTakeout: false });
    return transaction(statements);
  };
  try { await writeOrder('takeout', [bowlLine], {}, 409); } finally { f.sql.transaction = transaction; }
  assert.deepEqual(await f.counts(), raceBefore);
  await writeOrder('takeout', [bowlLine], {}, 400);
  check('concurrent switch rolls back sale and disabling returns to legacy separate checkout');

  await savePolicy(enabled);
  const concurrentBody = await orderBody('takeout', [bowlLine]);
  const concurrentBefore = await f.counts();
  let committed;
  f.sql.transaction = async statements => {
    f.sql.transaction = transaction;
    committed = await json(await pos.POST(f.request('/api/store/pos', concurrentBody)));
    await savePolicy({ ...enabled, sharedMenuForTakeout: false });
    return transaction(statements);
  };
  try {
    const raced = await json(await pos.POST(f.request('/api/store/pos', concurrentBody)));
    assert.equal(raced.duplicate, true);
    assert.equal(raced.orderId, committed.orderId);
    assert.equal((await f.counts()).orders, concurrentBefore.orders + 1);
  } finally { f.sql.transaction = transaction; }
  check('a concurrent exact retry committed before the policy switch returns the saved sale instead of inviting a second payment');
  assert.deepEqual(await f.masterSnapshot(), sourceBefore);
  assert.equal(state.externalCalls, 0);
  check('master menu remains unchanged and fixtures use no external service');

  await savePolicy(enabled);
  menu = await edit(menu, { action: 'createOptionGroup', itemId: bowl.id, name: '麺の種類を選ぶ', selectionType: 'quantity' });
  const noodleGroup = menu.catalog.optionGroups.find(group => group.name === '麺の種類を選ぶ');
  menu = await edit(menu, { action: 'createOption', targetId: noodleGroup.id, name: '板春雨50g', price: 200, portionGrams: 50 });
  menu = await edit(menu, { action: 'createOption', targetId: noodleGroup.id, name: '白ご飯', price: 200 });
  const sourceOptions = menu.catalog.optionGroups.find(group => group.id === noodleGroup.id).options;
  async function addSide(name, category, initialPrice) {
    menu = await edit(menu, { action: 'createCategory', name: category });
    const categoryId = menu.catalog.categories.find(entry => entry.name === category).id;
    menu = await edit(menu, { action: 'createItem', name, categoryId, itemKind: 'fixed_product', price: initialPrice, pricingMode: 'fixed' });
    return menu.catalog.items.find(item => item.category === category);
  }
  const noodle = await addSide('板春雨50g', '麺類', 999);
  const rice = await addSide('白ご飯', 'ご飯', 888);
  const sauce = await addSide('沙茶醤', '調味料', 100);
  const configured = structuredClone(menu.catalog);
  configured.categories.find(category => category.name === '調味料').posProductGroup = 'seasonings';
  for (const [side, kind] of [[noodle, 'noodles'], [rice, 'rice']]) {
    configured.items.find(item => item.id === side.id).variableSchema.posStandaloneSide = {
      groupId: noodleGroup.id, optionId: sourceOptions.find(option => option.name === side.name).id, kind
    };
  }
  await db.query('update store_dine_in_menus set catalog=$1::jsonb,revision=revision+1 where store_id=$2 and brand_id=$3',
    [JSON.stringify(configured), ids.store, ids.brand]);
  await db.query(`update pos_store_settings set printer_settings='{"enabled":true,"receiptEnabled":true,"kitchenEnabled":false,"receiptPrinter":{"deviceType":"escpos_network","host":"192.0.2.10"}}' where store_id=$1`, [ids.store]);
  const resolvedSideMenu = (await readPos()).dineInMenu;
  const sides = resolvedSideMenu.items.filter(item => [noodle.id, rice.id, sauce.id].includes(item.id));
  const sideById = new Map(sides.map(item => [item.id, item]));
  assert.deepEqual([sideById.get(noodle.id).basePrice, sideById.get(rice.id).basePrice], [200, 200]);
  assert.equal(sideById.get(noodle.id).posProductGroup, 'noodles');
  assert.equal(sideById.get(noodle.id).posTicketMode, 'kitchen_only');
  assert.equal(sideById.get(rice.id).posProductGroup, undefined);
  assert.equal(sideById.get(rice.id).posTicketMode, undefined);
  assert.equal(sideById.get(rice.id).fulfillmentMode, 'immediate');
  const menuOptions = resolvedSideMenu.optionGroups.find(group => group.id === noodleGroup.id).options;
  assert.equal(menuOptions.find(option => option.name === '白ご飯').finishingTicketOnly, true);
  assert.equal(menuOptions.find(option => option.name === '板春雨50g').finishingTicketOnly, undefined);
  assert.equal(sideById.get(sauce.id).posProductGroup, 'seasonings');
  const line = (item, quantity = 1) => ({ menuCatalogItemId: item.id, quantity, selectedOptions: [] });
  const documents = async order => (await db.query('select kind,payload from pos_print_documents where order_id=$1 order by sequence', [order.orderId])).rows;
  const withNoodles = (await writeOrder('takeout', [line(noodle, 2), line(rice), line(sauce)])).result;
  assert.equal(withNoodles.amount, 700);
  assert.equal(withNoodles.servingTickets.length, 0);
  const noodleDocs = await documents(withNoodles);
  assert.deepEqual(noodleDocs.map(row => row.kind), ['kitchen', 'receipt']);
  assert.deepEqual(noodleDocs[0].payload.order.items.map(({name,quantity}) => ({name,quantity})), [{name:'板春雨50g',quantity:2}]);
  assert.equal(noodleDocs[0].payload.order.items[0].quantityAtStart,true);
  assert.deepEqual(noodleDocs[1].payload.order.items.map(item => item.name), ['※板春雨50g','※白ご飯','※沙茶醤']);
  const immediate = (await writeOrder('eat_in', [line(rice), line(sauce)])).result;
  assert.equal(immediate.hasPreparation, false);
  assert.deepEqual((await documents(immediate)).map(row => row.kind), ['receipt']);
  assert.equal(immediate.servingTickets.length, 0);
  check('standalone sides use modifier prices at checkout and route standalone noodles to kitchen and standalone rice only to receipt through actual checkout');
  const riceOption = sourceOptions.find(option => option.name === '白ご飯');
  const noodleOption = sourceOptions.find(option => option.name === '板春雨50g');
  const bowlWithRice = { ...bowlLine, selectedOptions: [...bowlLine.selectedOptions,
    { groupId: noodleGroup.id, optionIds: [riceOption.id, riceOption.id, noodleOption.id, noodleOption.id] }] };
  const mixedRiceOrder = (await writeOrder('eat_in', [bowlWithRice, line(rice)])).result;
  assert.equal(mixedRiceOrder.servingTickets.length, 1);
  const riceDocs = await documents(mixedRiceOrder);
  assert.deepEqual(riceDocs.map(row => row.kind), ['kitchen', 'finishing', 'pickup', 'receipt']);
  assert.ok(riceDocs[0].payload.order.items[0].options.includes('麺の種類を選ぶ: 2x 板春雨50g'));
  assert.ok(!riceDocs[0].payload.order.items[0].options.some(text => text.includes('白ご飯')));
  assert.ok(riceDocs[1].payload.order.items[0].options.includes('麺の種類を選ぶ: 2x 白ご飯'));
  assert.equal(riceDocs[3].payload.order.items[1].name, '白ご飯');
  check('mixed checkout keeps the standalone line on the receipt and sends bowl rice and leading counts to their configured tickets');
  menu = await json(await f.getMenu());
  menu = await edit(menu, { action: 'setOptionPrice', targetId: sourceOptions[0].id, price: 250 });
  const repriced = (await readPos()).dineInMenu.items.find(item => item.id === noodle.id);
  assert.equal(repriced.basePrice, 250);
  assert.equal((await writeOrder('eat_in', [line(noodle)])).result.amount, 250);
  menu = await edit(menu, { action: 'setVisibility', kind: 'option', targetId: sourceOptions[0].id, visible: false });
  assert.ok(!(await readPos()).dineInMenu.items.some(item => item.id === noodle.id));
  const hiddenBefore = await f.counts();
  await writeOrder('eat_in', [line(noodle)], {}, 400);
  assert.deepEqual(await f.counts(), hiddenBefore);
  check('option repricing updates the standalone price; a hidden option is rejected before recording payment');
  await savePolicy({ ...enabled, takeoutContainerFee: { enabled: true, unitAmount: 100 } });
  const feePolicy = (await readPos()).posSettings.counterMenuPolicy.takeoutContainerFee;
  assert.deepEqual(feePolicy, { enabled: true, unitAmount: 100 });
  const beforeFeeValidation = await f.counts();
  await writeOrder('takeout', [bowlLine], {}, 409);
  await writeOrder('takeout', [bowlLine], { packagingFeeQuote: 100, offlineExpectedAmount: 1650 }, 409);
  assert.deepEqual(await f.counts(), beforeFeeValidation);
  const withFee = (await writeOrder('takeout', [bowlLine, bowlLine], { packagingFeeQuote: 200, offlineExpectedAmount: 3500 })).result;
  assert.deepEqual(withFee.packagingFee, { quantity: 2, unitAmount: 100, amount: 200 });
  assert.equal(withFee.amount, 3500);
  assert.equal(withFee.cashChangeAmount, 1500);
  assert.equal(withFee.subtotalAmount, 3500);
  assert.equal(withFee.servingTickets.length, 2);
  assert.deepEqual(withFee.taxBreakdown, [{ rate: 8, grossAmount: 3300, taxAmount: 245 }, { rate: 10, grossAmount: 200, taxAmount: 19 }]);
  const savedFeeReceipt = (await receipt(withFee.orderId)).order;
  assert.deepEqual(savedFeeReceipt.items.map(({ quantity, amount }) => [quantity, amount]), [[1,1650],[1,1650],[2,200]]);
  assert.equal(savedFeeReceipt.items.at(-1).name, '持ち帰り容器代');
  assert.ok((await documents(withFee)).filter(d => d.kind !== 'receipt')
    .every(d => d.payload.order.items.every(item => item.name !== '持ち帰り容器代')));
  const { readPosRefundItems } = f.load('lib/pos-refunds.ts');
  const { planPosRefund } = f.load('lib/pos-refund-policy.ts');
  const booked = await readPosRefundItems(withFee.orderId);
  assert.deepEqual(Array.from(booked, row => [row.grossAmount, row.paidAmount, row.packagingFeeAmount]), [[1750,1750,100],[1750,1750,100]]);
  assert.equal(planPosRefund(booked, 3500, [booked[0].id], []).amount, 1750);
  assert.equal(planPosRefund(booked, 3500, booked.map(row => row.id), []).amount, 3500);
  const paidOption = planPosRefund(booked, 3500, [booked[0].id], []).updates[0].snapshot.options.find(row => row.paidAmount > 0);
  assert.ok(paidOption);
  assert.equal(planPosRefund(booked, 3500, [], [{ itemId: booked[0].id, key: paidOption.key }]).amount, paidOption.grossAmount);
  const noFeeDine = (await writeOrder('eat_in', [bowlLine])).result;
  const noFeeDrink = (await writeOrder('takeout', [beerLine])).result;
  assert.equal(noFeeDine.amount, 1650);
  assert.equal(noFeeDrink.amount, 550);
  assert.equal(noFeeDine.packagingFee, undefined);
  assert.equal(noFeeDrink.packagingFee, undefined);
  check('per-bowl container fee is server-quoted, persisted, taxed separately, receipt-only, and included in whole-bowl refunds');
  const sns = {
    key:'sns',name:'SNS評価キャンペーン',enabled:true,applicationMode:'campaign',campaignBasis:'bowl_choice',
    bowlBenefitMode:'gift_only',bowlDefaultChoice:'none',giftButtonLabel:'プレゼント',
    giftItemIds:[],giftCategories:[],giftOptionIds:[riceOption.id],giftOptionGroupIds:[],
    targetScope:'all',targetValue:'',minimumSubtotal:0,discountType:'percent',discountValue:0,
    takeoutPackagingDiscount:100,stampEligible:false,allowCouponCombination:false
  };
  await json(await settingsApi.POST(f.request('/api/os/pos/settings',{storeId:ids.store,section:'discount',discountCampaignVersion:6,discountPresets:[sns]})));
  await json(await settingsApi.POST(f.request('/api/os/pos/settings',{storeId:ids.store,section:'discount',discountCampaignVersion:5,discountPresets:[]})),409);
  assert.equal((await readPos()).posSettings.discountPresets[0].takeoutPackagingDiscount,100);
  const applied = { packagingCampaignKey:'sns', packagingFeeQuote:0,offlineExpectedAmount:1650 };
  const savedSns = (await writeOrder('takeout',[bowlLine],applied)).result;
  assert.equal(savedSns.amount,1650);
  assert.deepEqual(savedSns.packagingFee,{quantity:1,unitAmount:100,amount:0,discount:{campaignKey:'sns',name:sns.name,amount:100}});
  assert.deepEqual(savedSns.taxBreakdown,[{rate:8,grossAmount:1650,taxAmount:123}]);
  assert.equal((await receipt(savedSns.orderId)).order.items.at(-1).amount,0);
  assert.match((await receipt(savedSns.orderId)).order.items.at(-1).options[0],/SNS評価キャンペーン.*100/);
  const twoSns=(await writeOrder('takeout',[bowlLine,bowlLine],{...applied,packagingFeeQuote:100,offlineExpectedAmount:3400})).result;
  assert.equal(twoSns.amount,3400);
  assert.deepEqual(twoSns.taxBreakdown,[{rate:8,grossAmount:3300,taxAmount:245},{rate:10,grossAmount:100,taxAmount:10}]);
  const snsPaid=await readPosRefundItems(twoSns.orderId);
  assert.deepEqual(Array.from(snsPaid,row=>row.packagingFeeAmount).sort((a,b)=>a-b),[0,100]);
  assert.equal(snsPaid.reduce((sum,row)=>sum+row.paidAmount,0),3400);
  const noActivation=(await writeOrder('takeout',[bowlLine],{packagingFeeQuote:100,offlineExpectedAmount:1750})).result;
  assert.equal(noActivation.amount,1750);
  const giftChoice={campaignKey:sns.key,kind:'gift',giftItemId:'option:'+riceOption.id};
  const giftLine={...bowlLine,bowlBenefit:giftChoice};
  const giftQuote={version:2,appliedKey:'bowl:0:sns:gift:option:'+riceOption.id,amount:0,
    bowls:[{index:0,campaignKey:'sns',kind:'gift',giftItemId:'option:'+riceOption.id,giftPrice:riceOption.priceDelta,discountAmount:0,subtotal:1650}]};
  const dineGift=(await writeOrder('eat_in',[giftLine],{discountQuote:giftQuote})).result;
  assert.equal(dineGift.amount,1650);
  assert.ok((await documents(dineGift)).find(doc=>doc.kind==='finishing').payload.order.items[0].options.some(option=>option.includes('白ご飯')));
  const beforeWrongSns=await f.counts();
  await writeOrder('takeout',[giftLine],{discountQuote:giftQuote},409);
  await writeOrder('eat_in',[bowlLine],applied,409);
  await writeOrder('takeout',[beerLine],applied,409);
  await writeOrder('takeout',[bowlLine],{...applied,packagingFeeQuote:100},409);
  assert.deepEqual(await f.counts(),beforeWrongSns);
  const { eligiblePosPackagingCampaigns }=f.load('lib/pos-packaging-fee.ts');
  const dated={...sns,startsOn:'2026-12-01',endsOn:'2026-12-15'};
  const checkDates = ['2026-11-30T14:59:59Z','2026-11-30T15:00:00Z','2026-12-15T14:59:59Z','2026-12-15T15:00:00Z']
    .map(stamp=>eligiblePosPackagingCampaigns([dated],{quantity:1,unitAmount:100,amount:100},
      [{productionType:'bowl',quantity:1,amount:1650,brandId:'x',category:'bowl',itemKind:'buildable_product'}],new Date(stamp)).length);
  assert.deepEqual(checkDates,[0,1,1,0]);
  check('SNS choice gifts only in store, or waives up to 100 JPY of packaging for the checkout, with correct tax, receipts and inclusive JST dates');
  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
} finally {
  await db.close();
}

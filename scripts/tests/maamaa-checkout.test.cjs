const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const policy = require('../../lib/maamaa-order-policy.ts');
const source = fs.readFileSync(require.resolve('../../app/api/public/orders/maamaa/checkout/route.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

function checkoutWithPrices(prices) {
  let writes = 0;
  const products = prices.map((price, index) => ({ id: `bowl-${index}`, name: `Bowl ${index}`, price }));
  const menu = {
    baseSoup: products[0], presetSoups: products.slice(1),
    medicinalSpiceOptions: [], heatLevels: [], numbLevels: [], specialFlavors: [],
    noodleReplacementOptions: [], noodleReplacementRule: { limit: 1, perOptionMax: 1 }, menuSections: [],
    stores: [{ id: 'test-store', osStoreId: 'test-store' }],
    storeOperation: { reservationsEnabled: true, acceptanceMode: 'force_open', minimumPickupMinutes: 0, businessHours: {} },
  };
  const modules = {
    'maamaa-reception-policy': require('../../lib/maamaa-reception-policy.ts'),
    'maamaa-order-policy': policy,
    'maamaa-compatible-menu': { getMaamaaCompatibleMenu: async () => ({ brandId: 'test-brand', baseMenu: menu }) },
    'store-payment-accounts': { getActiveStorePaymentAccount: async () => ({ secretKey: 'unused-fixture-key' }) },
    'store-business-hours': {
      getStoreCashBusinessDayState: () => ({ status: 'business_open', businessDate: '2099-01-01', openAt: '2099-01-01T00:00', closeAt: '2099-01-01T23:59' }),
      isPickupWithinBusinessHours: () => true,
    },
    'store-reservation-windows': { getStoreReservationWindowsForDate: async () => [{ start: '00:00', end: '23:59' }] },
    'store-temporary-closures': { getTemporaryClosureForPickup: async () => null },
    loyalty: {},
    'customer-orders': {
      createPickupCode: () => 'fixture',
      createCustomerOrder: async () => { writes++; throw new Error('VALIDATION_PASSED'); },
    },
  };
  const context = {
    exports: {}, Response, Buffer,
    require: (name) => {
      const key = name.split('/').at(-1);
      assert.ok(modules[key], `Unexpected dependency ${name}`);
      return modules[key];
    },
  };
  vm.runInNewContext(compiled, context);
  return {
    writes: () => writes,
    submit: () => context.exports.POST({ json: async () => ({
      store: 'test-store', pickupDate: '2099-01-01', pickup: '12:00', shortagePreference: 'refund',
      items: products.map((product) => ({ productId: product.id, amount: 999999 })),
    }) }),
  };
}

test('OS rejects an under-minimum bowl before creating an order, regardless of total or client amounts', async () => {
  const checkout = checkoutWithPrices([999, 2000]);
  const response = await checkout.submit();
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.code, 'BOWL_TOTAL_TOO_LOW');
  assert.deepEqual(body.underMinimumItems, [{ itemIndex: 1, total: 999, minimumOrderAmount: 1000 }]);
  assert.equal(checkout.writes(), 0);
});

test('OS accepts the exact per-bowl boundary without another order-wide minimum', async () => {
  for (const prices of [[1000], [1000, 1000]]) {
    const checkout = checkoutWithPrices(prices);
    await assert.rejects(checkout.submit(), { message: 'VALIDATION_PASSED' });
    assert.equal(checkout.writes(), 1);
  }
});

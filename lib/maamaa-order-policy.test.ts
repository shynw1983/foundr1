import test from "node:test";
import assert from "node:assert/strict";
import { findUnderMinimumMaamaaBowls } from "./maamaa-order-policy.ts";

test("maamaa checks every bowl at the ¥1,000 boundary", () => {
  assert.deepEqual(findUnderMinimumMaamaaBowls([999, 1000, 1001]), [
    { itemIndex: 1, total: 999, minimumOrderAmount: 1000 }
  ]);
});

test("a larger order does not offset a bowl below the minimum", () => {
  assert.deepEqual(findUnderMinimumMaamaaBowls([800, 2000]), [
    { itemIndex: 1, total: 800, minimumOrderAmount: 1000 }
  ]);
  assert.deepEqual(findUnderMinimumMaamaaBowls([1000]), []);
  assert.deepEqual(findUnderMinimumMaamaaBowls([1000, 1000]), []);
});

test("non-finite bowl amounts cannot bypass the minimum", () => {
  assert.equal(findUnderMinimumMaamaaBowls([NaN, Infinity, -100]).length, 3);
});

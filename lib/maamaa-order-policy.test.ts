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

const shimizu = "ed6c3b1f-e68a-4cbd-92e2-06a800eb7183";
const drink = { amount: 599, productId: "9e05b41d-3981-45ac-9bf1-7f671b9b78d9", category: "🥤 手づくりドリンク" };

test("only the six approved drink IDs qualify, including when names coincide", () => {
  for (const productId of [
    "883bbc45-a160-4d19-ad01-ad31b99ae6fe",
    "98f84a07-cd04-4a48-80fe-7d00d4ac51a1",
    "58ac3132-37dd-42dd-b7a9-5eea1b5f9953",
    "e757a8e5-9384-42a4-b9e9-0d1552617a62",
    "9e05b41d-3981-45ac-9bf1-7f671b9b78d9",
    "083b8516-ea4c-40a1-9cb9-b4f1e51142e5"
  ]) {
    assert.deepEqual(findUnderMinimumMaamaaBowls([{ ...drink, productId }], shimizu), []);
  }
  for (const productId of [undefined, "", "黒糖タピオカミルクティー", "手工饮品", "other",
    drink.productId.toUpperCase(), "uber:" + drink.productId, drink.productId + " "]) {
    assert.equal(findUnderMinimumMaamaaBowls([{ ...drink, productId }], shimizu).length, 1);
  }
});

test("Shimizu allows standalone drinks and preserves original mixed-cart error positions", () => {
  assert.deepEqual(findUnderMinimumMaamaaBowls([drink], shimizu), []);
  assert.deepEqual(findUnderMinimumMaamaaBowls([drink, { amount: 1000 }], shimizu), []);
  assert.deepEqual(findUnderMinimumMaamaaBowls([drink, { amount: 999 }, drink, 800], shimizu), [
    { itemIndex: 2, total: 999, minimumOrderAmount: 1000 },
    { itemIndex: 4, total: 800, minimumOrderAmount: 1000 }
  ]);
});

test("the drink exemption is limited to the trusted store and exact menu categories", () => {
  for (const category of ["手づくりドリンク", "手工饮品", "handcrafted_drinks", "handcrafted-drinks",
    "🥤 手づくりドリンク｜手工饮品｜수제 음료｜Handcrafted Drinks"]) {
    assert.deepEqual(findUnderMinimumMaamaaBowls([{ ...drink, amount: 499, category }], shimizu), []);
  }
  for (const category of ["", "ドリンク", "手工饮品套餐", "スープ｜手工饮品", "手工饮品｜套餐", "handcrafted-drinks-extra"]) {
    assert.equal(findUnderMinimumMaamaaBowls([{ ...drink, amount: 899, category }], shimizu).length, 1);
  }
  assert.equal(findUnderMinimumMaamaaBowls([drink], "other").length, 1);
  assert.equal(findUnderMinimumMaamaaBowls([drink]).length, 1);
  assert.equal(findUnderMinimumMaamaaBowls([899], shimizu).length, 1);
});

test("missing or invalid drink prices still fail checkout", () => {
  for (const amount of [0, -1, 599.5, NaN, Infinity, -Infinity]) {
    assert.equal(findUnderMinimumMaamaaBowls([{ ...drink, amount }], shimizu).length, 1);
  }
});

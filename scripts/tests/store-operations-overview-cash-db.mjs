// Execute the production summary queries against isolated PostgreSQL.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const { PGlite } = await import(process.env.FOUNDR1_PGLITE_MODULE || "@electric-sql/pglite");
const root = new URL("../../", import.meta.url);
const uuid = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const storeId = uuid(1);
const otherStoreId = uuid(2);

function load(path, modules = {}) {
  const source = readFileSync(new URL(path, root), "utf8");
  const exports = {};
  runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require: (name) => {
    assert.ok(modules[name], `Unexpected dependency ${name}`);
    return modules[name];
  } });
  return exports;
}

test("cash overview reconciles historical evidence without counting unconfirmed differences twice", async () => {
  const db = new PGlite();
  try {
    const schema = readFileSync(new URL("db/schema.sql", root), "utf8");
    for (const table of ["pos_cash_sessions", "pos_cash_movements", "pos_cash_session_corrections", "store_customer_orders"]) {
      const create = schema.match(new RegExp(`create table if not exists ${table} \\([\\s\\S]*?\\n\\);`))?.[0];
      assert.ok(create, table);
      await db.exec(create
        .replace(/references\s+[\w.]+\s*\([^)]*\)(?:\s+on\s+delete\s+(?:cascade|set\s+null|restrict|no\s+action))?/gi, "")
        .replace(/encode\(gen_random_bytes\(24\), 'hex'\)/g, "gen_random_uuid()::text"));
      if (table === "store_customer_orders") {
        await db.exec("alter table store_customer_orders add column if not exists pos_cash_session_id uuid");
      }
    }
    const sql = (parts, ...values) => ({
      text: parts.reduce((text, part, index) => text + part + (index < values.length ? `$${index + 1}` : ""), ""),
      values,
    });
    sql.transaction = (statements, options) => {
      assert.equal(options.readOnly, true);
      return db.transaction(async (connection) => {
        const results = [];
        for (const { text, values } of statements) results.push((await connection.query(text, values)).rows);
        return results;
      });
    };
    const { readStoreOverviewCash } = load("lib/store-operations-overview-cash.ts", {
      "./db": { sql },
      "./store-business-hours": load("lib/store-business-hours.ts"),
    });
    const readCash = async (overrides = {}) => JSON.parse(JSON.stringify(await readStoreOverviewCash({
      storeId,
      businessHours: {},
      startDate: "2026-10-19",
      endDate: "2026-11-17",
      asOf: new Date("2026-11-17T19:50:00+09:00"),
      ...overrides,
    })));
    async function putSession(id, date, opening, expected, counted, { openingNote = "", closingNote = "", store = storeId,
      openedAt = `${date}T12:00:00+09:00`, closedAt = `${date}T20:00:00+09:00` } = {}) {
      await db.query(`insert into pos_cash_sessions
        (id,store_id,business_date,status,opening_amount,expected_cash_amount,counted_cash_amount,difference_amount,opening_note,closing_note,opened_at,closed_at)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [uuid(id), store, date, counted === null ? "open" : "closed", opening, expected, counted, counted === null ? null : counted - expected,
        openingNote, closingNote, openedAt, counted === null ? null : closedAt]);
    }
    async function movement(id, sessionId, type, amount, date, store = storeId) {
      await db.query(`insert into pos_cash_movements (id,session_id,store_id,movement_type,amount,reason,created_at)
        values($1,$2,$3,$4,$5,'記録',$6)`, [uuid(id), uuid(sessionId), store, type, amount, date]);
    }
    await putSession(20, "2026-10-20", 80000, 84403, 84403);
    await putSession(21, "2026-10-21", 54403, 54403, 54403, { openingNote: "前日売上を回収" });
    await putSession(22, "2026-11-01", 54403, 128103, 128103);
    await putSession(23, "2026-11-02", 68103, 68103, 68103, { openingNote: "前日売上を回収" });
    await putSession(24, "2026-11-05", 68103, 104829, 44829, { closingNote: "六万円持って帰った" });
    await putSession(25, "2026-11-07", 44829, 87088, 47088, { closingNote: "出金" });
    await putSession(26, "2026-11-08", 47088, 68434, 58434, { closingNote: "出金" });
    await putSession(27, "2026-11-10", 58434, 92342, 42342, { closingNote: "五万円出金した。" });
    await putSession(28, "2026-11-13", 42342, 104342, 24342, { closingNote: "出金" });
    await putSession(29, "2026-11-15", 24342, 83996, 83996);
    await putSession(30, "2026-11-16", 33996, 33996, 33996, { openingNote: "前日売上を回収" });
    await putSession(31, "2026-11-17", 33996, 33996, null);
    await putSession(32, "2026-11-16", 100000, 100000, 50000, {
      store: otherStoreId, closedAt: "2026-11-16T23:00:00+09:00", closingNote: "出金",
    });
    await movement(33, 32, "cash_out", 50000, "2026-11-16T22:00:00+09:00", otherStoreId);

    const reconciled = await readCash();
    assert.deepEqual(reconciled.recovery.bySource, { movement: 0, opening: 140000, closing: 240000 });
    assert.equal(reconciled.recovery.amount, 380000);
    assert.equal(reconciled.recovery.count, 8);
    assert.deepEqual(reconciled.review, { count: 0, details: [] });
    assert.equal(reconciled.latestSession.countedAmount, null);
    assert.ok(reconciled.recovery.details.every((entry) => entry.recordedAt.endsWith("Z")));

    const day = await readCash({ startDate: "2026-11-16", endDate: "2026-11-16" });
    assert.equal(day.recovery.amount, 50000, "the matching close can precede the selected range");
    assert.equal(day.latestSession.expectedAmount, 33996, "keeps the saved close");

    await movement(34, 31, "cash_in", 200, "2026-11-17T15:00:00+09:00");
    await movement(35, 31, "cash_out", 100, "2026-11-17T16:00:00+09:00");
    await movement(36, 31, "cash_out", 900, "2026-11-17T21:00:00+09:00");
    for (const [id, amount, status, payment, orderStatus] of [
      [40, 4500, "partial_refunded", "cash", "completed"],
      [41, 9000, "paid", "card", "completed"],
      [42, 2000, "paid", "cash", "cancelled"],
    ]) {
      await db.query(`insert into store_customer_orders
        (id,store_id,pos_cash_session_id,order_source,amount,payment_status,payment_provider,status,created_at,
         pickup_code,pickup_date,pickup_time)
        values($1,$2,$3,'store_pos',$4,$5,$6,$7,'2026-11-17T13:00:00+09:00','001','2026-11-17','13:00')`,
      [uuid(id), storeId, uuid(31), amount, status, payment, orderStatus]);
    }
    const opened = await readCash();
    assert.equal(opened.latestSession.netCashSales, 4500);
    assert.equal(opened.latestSession.expectedAmount, 38596, "uses net cash sales without deducting refunds twice");
    assert.equal(opened.recovery.bySource.movement, 100, "excludes other stores and movements after the cutoff");

    await db.query(`update pos_cash_sessions set status='closed',closed_at='2026-11-17T20:00:00+09:00',
      expected_cash_amount=38596,counted_cash_amount=38496,difference_amount=-100,closing_note='100円出金' where id=$1`, [uuid(31)]);
    const beforeClose = await readCash();
    assert.equal(beforeClose.latestSession.status, "open");
    assert.equal(beforeClose.latestSession.countedAmount, null);
    assert.equal(beforeClose.review.count, 0);

    await putSession(50, "2026-11-18", 38496, 50000, 40000, { closingNote: "回収の可能性、要確認" });
    await putSession(51, "2026-11-19", 40000, 50000, 45000, { closingNote: "六千円出金" });
    await putSession(52, "2026-11-20", 45000, 45000, null);
    const review = await readCash({ endDate: "2026-11-21", asOf: new Date("2026-11-21T18:00:00+09:00") });
    assert.equal(review.recovery.bySource.movement, 1000);
    assert.equal(review.recovery.bySource.closing, 240000);
    assert.deepEqual(review.review.details.map(({ kind, amount }) => [kind, amount]), [
      ["unclosed", null], ["closing_difference", -5000], ["closing_difference", -10000], ["closing_difference", -100],
    ]);

    for (const [id, date, expected, previousCount, correctedCount] of [
      [25, "2026-11-07", 87088, 47088, 48088],
      [29, "2026-11-15", 83996, 83996, 87996],
    ]) {
      await db.query(`update pos_cash_sessions set counted_cash_amount=$1, difference_amount=$1-expected_cash_amount where id=$2`,
        [correctedCount, uuid(id)]);
      await db.query(`insert into pos_cash_session_corrections
        (store_id,session_id,business_date,expected_cash_amount,previous_counted_cash_amount,counted_cash_amount,reason,created_at)
        values($1,$2,$3,$4,$5,$6,'数え直し','2026-11-21T16:00:00+09:00')`,
        [storeId, uuid(id), date, expected, previousCount, correctedCount]);
    }
    const corrected = await readCash({ endDate: "2026-11-21", asOf: new Date("2026-11-21T18:00:00+09:00") });
    assert.deepEqual(corrected.recovery.bySource, { movement: 1000, opening: 90000, closing: 200000 });
    assert.ok(corrected.review.details.some((entry) => entry.id === `${uuid(25)}:closing` && entry.amount === -39000));
    assert.ok(corrected.review.details.some((entry) => entry.id === `${uuid(30)}:opening` && entry.amount === -54000));
  } finally {
    await db.close();
  }
});

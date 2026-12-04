// Run the invoice routes and migration on disposable Postgres. Only session and object storage are simulated.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { runInNewContext } from "node:vm";
const require = createRequire(import.meta.url);
const ts = require(process.env.FOUNDR1_TYPESCRIPT_MODULE || "typescript");
const { PGlite } = await import(process.env.FOUNDR1_PGLITE_MODULE || "@electric-sql/pglite");
const db = new PGlite();
const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const sql = async (parts, ...values) =>
  (
    await db.query(
      parts.reduce((q, s, i) => q + s + (i < values.length ? "$" + (i + 1) : ""), ""),
      values,
    )
  ).rows;
const blob = new Map();
const blobs = {
  put: async (key, bytes, opts) => {
    assert.equal(opts.access, "private");
    blob.set(key, bytes);
    return { pathname: key };
  },
  get: async (key, opts) => {
    assert.equal(opts.access, "private");
    return blob.has(key) ? { statusCode: 200, stream: blob.get(key) } : null;
  },
  del: async (key) => blob.delete(key),
};
const actor = randomUUID(),
  store = randomUUID(),
  other = randomUUID(),
  source = randomUUID(),
  item = randomUUID(),
  delivery = randomUUID(),
  order = randomUUID();
let session = { id: actor, role: "store_owner" },
  allowed = [store],
  disabled = "";
const modules = {
  db: { sql },
  "api-auth": {
    requireOsSession: async () => session,
    getSessionStoreScope: async () => ({ allStores: false, storeIds: allowed }),
  },
  "role-permissions": { roleHasPermission: async (_, key) => key !== disabled },
  "@vercel/blob": blobs,
  sharp: { default: require("sharp") },
};
function load(path) {
  const exports = {};
  const source = ts.transpileModule(read(path), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(source, {
    exports,
    URL,
    Response,
    Request,
    JSON,
    Error,
    SyntaxError,
    Date,
    File,
    Buffer,
    console,
    process,
    require: (name) => {
      if (name.startsWith("node:")) return require(name);
      const key = name.split("/").at(-1);
      if (name in modules) return modules[name];
      if (key in modules) return modules[key];
      throw Error("Unexpected module " + name);
    },
  });
  return exports;
}
modules["store-display-brand"] = load("lib/store-display-brand.ts");
modules["invoice-system-logos"] = load("lib/invoice-system-logos.ts");
modules["invoice-document"] = load("lib/invoice-document.ts");
modules["store-supply-order-policy"] = load("lib/store-supply-order-policy.ts");
modules["hq-supply-orders-data"] = load("lib/hq-supply-orders-data.ts");
modules["store-inventory-access"] = {
  assertStoreInventorySameOrigin: (req) =>
    req.headers.get("origin") === new URL(req.url).origin ? null : new Response(null, { status: 403 }),
};
const api = load("app/api/invoice-documents/route.ts");
const lib = modules["invoice-document"];
const profile = {
  ...lib.emptyInvoiceProfile,
  legalName: "中央店株式会社",
  brandName: "まぁ麻",
  registration: "T1234567890123",
  bank: "当初の銀行",
};
const draft = {
  ...lib.newInvoiceDraft(),
  customer: "架空会社 御中",
  issued: "2026-12-04",
  due: "2026-12-31",
  lines: [
    { date: "2026-12-03", name: "スープ", quantity: 3, price: 108, unit: "本", tax: "軽減8%" },
    { date: "2026-12-03", name: "配送費", quantity: 1, price: 110, unit: "件", tax: "標準10%" },
  ],
};
const query = "?scope=store&storeId=" + store,
  settings = query + "&settings=1",
  hq = "?scope=hq&storeId=" + store;
const picture = await require("sharp")({ create: { width: 2, height: 2, channels: 4, background: "#a60000" } })
  .png()
  .toBuffer();
async function request(method, query, body, origin = "https://fixture.test") {
  const h = { origin };
  if (body && !(body instanceof FormData)) h["content-type"] = "application/json";
  const req = new Request("https://fixture.test/api/invoice-documents" + query, {
    method,
    headers: h,
    body: body instanceof FormData ? body : JSON.stringify(body),
  });
  return api[method](req);
}
function form(rev, details, seal, remove = false) {
  const data = new FormData();
  data.set("revision", String(rev));
  data.set("details", JSON.stringify(details));
  data.set("employeeId", actor);
  if (seal) data.set("seal", new File([seal], "seal.png", { type: "image/png" }));
  if (remove) {
    data.set("removeSeal", "1");
    data.set("removeLogo", "1");
  }
  return data;
}
async function status(code, method, query, body, origin) {
  const response = await request(method, query, body, origin);
  assert.equal(response.status, code, response.status === code ? "" : await response.text());
  return response;
}
try {
  await db.exec(`create table employees(id uuid primary key);create table companies(id uuid primary key,name text,legal_name text,address text,phone text,invoice_registration_number text);
    create table brands(id uuid primary key,name text,status text);
    create table store_brands(store_id uuid,brand_id uuid);
    create table stores(id uuid primary key,name text,status text,address text,company_id uuid references companies(id));
    create table hq_supply_invoices(id uuid primary key, issued_at timestamptz,billing_month date,store_id uuid references stores(id));
    create table hq_supply_order_items(id uuid primary key,order_id uuid,name text,unit text,unit_price integer);
    create table hq_supply_deliveries(id uuid primary key,order_item_id uuid,received_quantity integer,received_at timestamptz);
    create table hq_supply_invoice_deliveries(invoice_id uuid,delivery_id uuid);`);
  const migration = read("db/migrations/20261204_invoice_documents.sql");
  await db.exec(migration);
  await db.exec(migration);
  await sql`insert into stores(id,name,status) values(${store},'中央店','active'),(${other},'他店','active')`;
  await sql`insert into employees values(${actor})`;
  assert.equal((await (await status(200, "GET", settings)).json()).details.storeName, "中央店");
  const brand = randomUUID(),
    secondBrand = randomUUID();
  const imageBytes = async (path) => Buffer.from(await (await status(200, "GET", path)).arrayBuffer());
  const settingsData = async () => (await status(200, "GET", settings)).json();
  assert.equal((await settingsData()).hasLogo, false);
  await sql`insert into brands values(${brand},'まぁ麻','active'),(${secondBrand},'nanacha','active')`;
  await sql`insert into store_brands values(${store},${brand})`;
  const initial = await settingsData();
  assert(initial.hasLogo && !initial.hasCustomLogo);
  assert.match(initial.defaultLogoUrl, /maamaa-/);
  const expected = readFileSync(new URL("public" + initial.defaultLogoUrl, root));
  assert(expected.equals(await imageBytes(settings + "&asset=logo&revision=0")));
  assert.equal(
    (await status(307, "GET", query + "&example=1")).headers.get("location"),
    "/templates/maamaa-invoice-example.pdf",
  );
  await status(403, "GET", "?scope=store&storeId=" + other + "&example=1");
  await status(403, "GET", hq + "&settings=1");
  await status(403, "GET", "?scope=store&storeId=" + other);
  await status(403, "PUT", settings, form(0, profile), "https://elsewhere.test");
  disabled = "invoices.manageIssuer";
  await status(403, "PUT", settings, form(0, profile));
  disabled = "";
  await status(400, "PUT", settings, form(0, profile, Buffer.from("not a picture")));
  const first = form(0, profile, picture);
  first.set("logo", new File([picture], "logo.png", { type: "image/png" }));
  assert((await (await status(200, "PUT", settings, first)).json()).hasCustomLogo);
  await status(409, "PUT", settings, form(0, profile));
  const body = { id: randomUUID(), employeeId: actor, revision: 1, draft };
  const issued = await (await status(200, "POST", query, body)).json();
  assert(issued.hasSeal);
  assert(issued.hasLogo);
  assert.equal(issued.profile.brandName, "まぁ麻");
  const logoQuery = query + "&documentId=" + issued.id + "&asset=logo";
  const originalLogo = Buffer.from(await (await status(200, "GET", logoQuery)).arrayBuffer());
  assert.equal((await require("sharp")(originalLogo).metadata()).width, 640);
  await status(403, "GET", "?scope=store&storeId=" + other + "&documentId=" + issued.id + "&asset=logo");
  assert.match(issued.number, /^F1-202612-/);
  await status(400, "POST", query, { ...body, draft: { ...draft, lines: [{ ...draft.lines[0], tax: "" }] } });
  await status(403, "POST", query, { ...body, employeeId: randomUUID() });
  const sealUrl = query + "&documentId=" + issued.id + "&asset=seal";
  const original = Buffer.from(await (await status(200, "GET", sealUrl)).arrayBuffer());
  await status(200, "PUT", settings, form(1, { ...profile, bank: "新しい銀行" }, null, true));
  await status(409, "GET", settings + "&asset=seal&revision=1");
  assert.equal((await (await status(200, "POST", query, body)).json()).id, issued.id);
  await status(409, "POST", query, { ...body, draft: { ...draft, customer: "別会社" } });
  await status(409, "POST", query, { ...body, id: randomUUID() });
  const historical = await (await status(200, "GET", query + "&documentId=" + issued.id)).json();
  assert.equal(historical.profile.bank, profile.bank);
  assert(original.equals(Buffer.from(await (await status(200, "GET", sealUrl)).arrayBuffer())));
  const next = await (await status(200, "POST", query, { ...body, id: randomUUID(), revision: 2 })).json();
  assert.notEqual(next.number, issued.number);
  assert(!next.hasSeal);
  assert(next.hasLogo && next.systemLogo);
  assert(!issued.systemLogo);
  const savedLogo = query + "&documentId=" + next.id + "&asset=logo";
  assert(expected.equals(await imageBytes(savedLogo)));
  await sql`insert into store_brands values(${store},${secondBrand})`;
  assert(!(await settingsData()).hasLogo);
  await sql`delete from store_brands where store_id=${store} and brand_id=${brand}`;
  assert(!(await settingsData()).hasLogo);
  const noLogo = await (await status(200, "POST", query, { ...body, id: randomUUID(), revision: 2 })).json();
  assert(!noLogo.hasLogo);
  await sql`update brands set status='inactive' where id=${secondBrand}`;
  await sql`insert into store_brands values(${store},${brand})`;
  assert((await settingsData()).hasLogo);
  await status(404, "GET", query + "&documentId=" + noLogo.id + "&asset=logo");
  assert(expected.equals(await imageBytes(savedLogo)));
  assert(originalLogo.equals(Buffer.from(await (await status(200, "GET", logoQuery)).arrayBuffer())));
  assert.equal(next.profile.bank, "新しい銀行");
  session.role = "owner";
  await status(200, "PUT", hq + "&settings=1", form(0, { ...profile, legalName: "本部" }, picture));
  await sql`insert into hq_supply_invoices values(${source},'2026-12-04T00:00:00Z','2026-12-01',${store})`;
  await sql`insert into hq_supply_order_items values(${item},${order},'スープ','本',108)`;
  await sql`insert into hq_supply_deliveries values(${delivery},${item},3,'2026-12-03T00:00:00Z')`;
  await sql`insert into hq_supply_invoice_deliveries values(${source},${delivery})`;
  const head = await (await status(200, "GET", hq + "&settings=1")).json();
  assert.match(head.defaultLogoUrl, /foundr1-/);
  const hqBytes = readFileSync(new URL("public" + head.defaultLogoUrl, root));
  assert(!expected.equals(hqBytes));
  const linked = {
    ...body,
    id: randomUUID(),
    sourceId: source,
    draft: { ...draft, lines: [{ ...draft.lines[0], reference: order }] },
  };
  await status(409, "POST", hq, {
    ...linked,
    draft: { ...linked.draft, lines: [{ ...linked.draft.lines[0], price: 109 }] },
  });
  const hqDoc = await (await status(200, "POST", hq, linked)).json();
  assert.equal((await (await status(200, "POST", hq, { ...linked, id: randomUUID() })).json()).id, hqDoc.id);
  const freeHq = await (await status(200, "POST", hq, { ...body, id: randomUUID() })).json();
  session.role = "store_manager";
  disabled = "invoices.issue";
  await status(403, "POST", query, body);
  const receive = query + "&recipient=1";
  assert.equal((await (await status(200, "GET", receive + "&sourceId=" + source)).json()).id, hqDoc.id);
  await status(200, "GET", receive + "&documentId=" + hqDoc.id + "&asset=seal");
  assert(hqBytes.equals(await imageBytes(receive + "&documentId=" + hqDoc.id + "&asset=logo")));
  await status(404, "GET", receive + "&documentId=" + freeHq.id);
  await status(403, "GET", receive);
  await status(403, "GET", "?scope=store&recipient=1&storeId=" + other + "&documentId=" + hqDoc.id);
  disabled = "module.orders";
  await status(403, "GET", receive + "&sourceId=" + source);
  session = null;
  await status(401, "GET", settings);
  console.log(
    "Validated scoped issuer settings, private seal history, tax and source integrity, retry deduplication and recipient downloads.",
  );
} finally {
  await db.close();
}

// Browser regression for cross-store state, failed reads and late replies.
// All browser requests are intercepted. No external APIs, login or persistent writes.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
import puppeteer from "puppeteer-core";

const output = process.env.FRONTEND_SCREENSHOTS;
if (output) await mkdir(output, { recursive: true });
const origin = "https://frontend.invalid";
const first = "10000000-0000-4000-8000-000000000001";
const second = "10000000-0000-4000-8000-000000000002";
const stores = [{ id: first, name: "青葉店" }, { id: second, name: "東町店" }];
const css = await Promise.all(["globals", "os/os-interface", "os/os-editorial", "store/store-responsive", "store/store-theme", "staff/staff-interface"]
  .map(file => readFile("app/" + file + ".css", "utf8")));
const entry = `
import { createRoot } from "react-dom/client";
import { OsTranslationProvider } from "./app/os/components/OsTranslationProvider";
import { OsDesktopFrame } from "./app/os/components/OsDesktopFrame";
import { OsMobileBottomNav } from "./app/os/components/OsMobileBottomNav";
import { StoreThemeProvider } from "./app/store/components/StoreThemeProvider";
import { StaffPortalClient } from "./app/staff/components/StaffPortalClient";
import { MemberSessionProvider } from "./components/member/MemberSessionProvider";
import { MemberLanguageProvider } from "./components/member/MemberLanguageProvider";
import Home from "./app/os/page";
import Store from "./app/store/page";
import Orders from "./app/member/orders/page";
import Points from "./app/member/points/page";
const [,app,view] = location.pathname.split("/");
const page = app === "os" ? <div className="os-interface os-editorial-root"><OsDesktopFrame><Home/></OsDesktopFrame><OsMobileBottomNav/></div>
  : app === "staff" ? <div className="staff-interface"><StaffPortalClient view={view}/></div>
  : app === "store" ? <StoreThemeProvider employeeId="test"><Store/></StoreThemeProvider>
  : <MemberLanguageProvider><MemberSessionProvider>{view === "points" ? <Points/> : <Orders/>}</MemberSessionProvider></MemberLanguageProvider>;
createRoot(document.getElementById("root")).render(<OsTranslationProvider>{page}</OsTranslationProvider>);`;
const bundle = await build({
  stdin: { contents: entry, resolveDir: process.cwd(), loader: "tsx" },
  bundle: true, write: false, outdir: "/virtual", jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  plugins: [{ name: "fixture", setup(builder) {
    builder.onResolve({ filter: /^next\/(link|navigation)$/ }, args => ({ path: args.path, namespace: "fixture" }));
    builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({
      resolveDir: process.cwd(), loader: "jsx",
      contents: args.path === "next/link" ? "export default props => <a {...props}/>;"
        : "export const usePathname=()=>location.pathname, useRouter=()=>({}), useSearchParams=()=>new URLSearchParams(location.search);"
    }));
  } }]
});
const js = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
const componentCss = bundle.outputFiles.find(file => file.path.endsWith(".css"))?.text ?? "";
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function check(browser, route, limited = false) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const app = route.split("/")[1];
  const errors = [], reads = [], punches = [];
  const employee = {
    id: "test", name: "検証担当", role: app === "staff" ? "staff" : limited && app === "os" ? "store_manager" : "owner",
    permissions: ["store.inventory", "module.orders"],
    permittedNavPaths: limited ? ["/os/inventory"] : ["/os/orders", "/os/history", "/os/pos", "/os/analytics/sales", "/os/timecard"]
  };
  let wrongStore = false;
  let store = first, failSwitch = false, failRead = false, failAuth = limited && app === "store";
  const activeCss = { os: [1,2], store: [3,4], staff: [5], member: [] }[app];
  page.on("pageerror", error => errors.push(error.message));
  await page.setRequestInterception(true);
  page.on("request", async request => {
    try {
      const url = new URL(request.url());
      const path = url.pathname;
      if (url.origin !== origin) return await request.abort();
      if (request.isNavigationRequest()) {
        const style = [0, ...activeCss].map(i => css[i]).join("\n") + componentCss;
        return await request.respond({ contentType: "text/html; charset=utf-8", body:
          `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${style}</style><body><div id="root"></div><script src="/bundle.js"></script></body></html>` });
      }
      if (path === "/bundle.js") return await request.respond({ contentType: "application/javascript", body: js });
      if (/^\/icons\/[a-z0-9-]+\.png$/.test(path)) {
        return await request.respond({ contentType: "image/png", body: await readFile("public" + path) });
      }
      const q = url.searchParams, selectedStoreId = q.get("storeId") || store;
      const json = (body, status = 200) => request.respond({ status, contentType: "application/json", body: JSON.stringify(body) });
      reads.push(path);
      switch (path) {
        case "/api/auth/me": return await json({ employee }, failAuth ? 503 : 200);
        case "/api/settings": return await json({ settings: { betaNavPaths: [], header: { showClock: true, showNotifications: true, showLanguagePicker: true, userDisplay: "avatar" } } });
        case "/api/sns": return await json({ stores: [] });
        case "/api/os/quick-dashboard": return await json({
          stores, selectedStoreId, staff: [], metrics: {}, operation: {},
          preferences: { widgets: ["web_reservation", "active_orders", "today_sales", "purchase_pending"].map(type => ({ id: type, type })) }
        });
        case "/api/inventory": return await json({ items: [], locations: [], stores, selectedStoreId });
        case "/api/notifications": return await json({ notifications: [], unreadCount: 0 });
        case "/api/os/store-context":
          if (request.method() === "POST") {
            if (failSwitch) return await json({}, 503);
            store = JSON.parse(request.postData()).storeId;
          }
          return await json({ canSelectStore: true, stores, selectedStoreId: store });
        case "/api/os/home-overview": {
          const period = q.get("period");
          if (period === "yesterday") await wait(400);
          const todaySales = period === "yesterday" ? 1111 : period === "this_week" ? 7777 : selectedStoreId === first ? 12345 : 23456;
          return await json({ selectedStoreId, period, canViewSalesStats: true, canSelectAllStores: true, generatedAt: "2026-12-12T00:05:00Z",
            series: [0, 1, 2, 3].map(i => ({ key: String(i), label: String(i + 9), currentSales: 100 * i, previousSales: 50 * i, currentOrders: i, previousOrders: i })),
            summary: { todaySales, todayOrders: 3, avgOrderValue: Math.round(todaySales / 3), deltaPct: 2, deltaOrdersPct: 1, channelBreakdown: { web: 1 } },
            stores: stores.map(item => ({ ...item, todaySales: 100, workingStaff: 2 })) }, failRead ? 503 : 200);
        }
        case "/api/dashboard": return await json({ orders: stores.map(item => ({
          id: item.id === first ? "A-1" : "B-1", storeId: item.id, store: item.name, brand: "テスト", status: "購入待ち", items: 1
        })), purchaseOrderItems: [{ orderId: "A-1" }], supplierFulfillments: [] });
        case "/api/store/context": return await json({ selectedStoreId, access: { stores, role: "owner", canUseAllStoreView: true } });
        case "/api/store/theme": return await json({ target: q.get("target"), theme: { mode: "custom", primaryColor: "#175442", paletteVersion: 1 },
          storeId: first, storeName: stores[0].name, stores, brand: null, canManageTheme: true, updatedAt: null, revision: null });
        case "/api/timecard":
          if (request.method() === "POST") {
            punches.push(JSON.parse(request.postData()));
            if (punches.length === 1) return await request.abort("failed");
            return await json({ ok: true });
          }
          if (selectedStoreId === second) await wait(150);
          if (failSwitch && selectedStoreId === second) return await json({}, 503);
          if (failRead) return await json({}, 503);
          return await json({ employees: [employee], currentEmployeeId: employee.id, stores, selectedStoreId: wrongStore ? first : selectedStoreId,
            latestPunches: [{ employeeId: employee.id, punchType: selectedStoreId === second ? "break_start" : "clock_in", punchedAt: "2026-12-12T00:00:00Z" }], dailySummaries: [] });
        case "/api/timecard/shift-requests": {
          const month = q.get("month");
          return await json({ selectedStoreId, requests: [], myShiftsPeriod: { startDate: month + "-01", endDate: month + "-28" },
            myShifts: [{ id: "S-" + month, workDate: month + "-16", scheduledStart: "10:00", scheduledEnd: "18:00" }] }, failRead ? 503 : 200);
        }
        case "/api/public/members/auth/session": return await json({ authenticated: true, user: { memberId: "M1", displayName: "Test" } });
        case "/api/public/members/me": {
          const range = q.get("orderHistoryRange") ?? q.get("pointHistoryRange");
          if (range === "30d" || range === "90d") await wait(400);
          if (range === "90d") return await json({ error: "stale history" }, 503);
          return await json({ authenticated: true, member: { memberNumber: "M1" }, pointHistory: [{ id: "P", brandName: range, createdAt: "2026-12-12T00:00:00Z", eligibleAmount: 200, points: 2, movementType: "earn" }],
            orders: [{ id: "O", orderSource: "nanacha_web", status: "completed", storeName: "青葉店", pickupCode: range, pickupDate: "2026-12-12", items: [], amount: 100,
              itemDetails: [{ name: "麻辣湯", displayNames: { en: "Mala Soup" }, measuredQuantity: 320, measuredUnit: "g", detailDisplayNames: { ko: ["매운맛"] }, quantity: 1 },
                { name: "紅茶", detailDisplayNames: { en: ["Hot"], ko: [] }, quantity: 2 },
                { name: "野菜", measuredQuantity: 125, measuredUnit: "g", quantity: 1 }] }] });
        }
        default: return await json({}, 404);
      }
    } catch (error) {
      if (!page.isClosed() && !request.failure()) errors.push(error.message);
    }
  });
  const shot = async tag => {
    if (output) await page.screenshot({ path: join(output, route.slice(1).replace("/", "-") + (limited ? "-limited-" : "-") + tag + ".png") });
  };
  const text = selector => page.$eval(selector, node => node.innerText);
  const loaded = selector => page.waitForSelector(selector, { visible: true });
  const enabled = selector => page.waitForSelector(selector + ":enabled");
  try {
    await page.setViewport({ width: 390, height: 844 });
    await page.goto(origin + route + (app === "member" ? "?lang=ko" : ""));
    await loaded(({ os: ".os-ed-store-item", store: limited ? ".store-home-notice button" : ".store-home-section",
      staff: route.endsWith("shifts") ? ".staff-shift-row" : ".staff-store-select", member: route.endsWith("orders") ? ".member-order-row" : ".member-portal-list-row" })[app]);
    for (const width of limited ? [390] : [390, 768, 1440, 390]) {
      await page.setViewport({ width, height: width === 390 ? 844 : width === 768 ? 1024 : 960 });
      await wait(70);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await shot(width);
    }
    if (app === "os" && !limited) {
      assert.equal(reads.filter(path => path === "/api/os/home-overview").length, 1);
      assert.equal(reads.filter(path => path === "/api/sns").length, 1);
      const picker = '.os-f1-mobile-topbar select[aria-label="対象店舗"]';
      const stream = ".os-ed-stream";
      await loaded(stream);
      assert.match(await text(stream), /A-1/);
      assert.doesNotMatch(await text(stream), /B-1/);
      await page.click(".os-f1-period-pill:nth-child(4)");
      await loaded(".os-ed-store-item");
      await Promise.all([page.waitForNavigation(), page.select(picker, second)]);
      await page.waitForSelector(".os-f1-period-pill:nth-child(4).is-active");
      await loaded(stream);
      assert.match(await text(stream), /B-1/);
      assert.doesNotMatch(await text(stream), /A-1/);
      assert.match(await text("body"), /23,456/);
      failSwitch = true;
      await page.select(picker, first);
      await loaded('p[role="alert"]');
      assert.equal(await page.$eval(picker, el => el.value), second);
      assert.match(await text(stream), /B-1/);
      await page.select(picker, "all");
      await loaded(".os-f1-range-sub strong");
      assert.match(await text(".os-f1-range-sub strong"), /東町店/);
      const pill = ".os-f1-period-pill:nth-child";
      await page.click(pill + "(2)");
      await wait(40);
      await page.click(pill + "(3)");
      await wait(500);
      assert.match(await text("body"), /7,777/);
      assert.doesNotMatch(await text("body"), /1,111/);
      failRead = true;
      await page.click(pill + "(1)");
      await loaded(".os-f1-read-error");
      assert.doesNotMatch(await text("body"), /7,777/);
      await shot("error");
      await page.reload();
      await loaded(".os-f1-read-error");
      assert.equal(await page.$(".os-f1-metric-card"), null);
      failRead = false;
      await page.click(".os-f1-read-error button");
      await loaded(".os-f1-metric-card");
      assert.match(await text("body"), /23,456/);
    } else if (app === "os") {
      await page.click("button.os-f1-tab");
      await loaded(".os-f1-more-sheet");
      const links = await page.$$eval("a", list => list.map(link => link.getAttribute("href")));
      assert.ok(links.includes("/os/inventory"));
      for (const href of ["/os/orders", "/os/history", "/os/pos", "/os/timecard"]) assert.ok(!links.includes(href), href);
      assert.ok(!reads.includes("/api/dashboard"));
      await shot("menu");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.activeElement?.matches("button.os-f1-tab"));
      await page.click("button.os-f1-tab");
      await loaded(".os-f1-more-sheet");
      await page.setViewport({ width: 1300, height: 540 });
      await page.waitForFunction(() => !document.querySelector(".os-f1-more-sheet") && document.body.style.overflow !== "hidden");
      await page.waitForFunction(() => document.activeElement?.matches(".os-ed-brand"));
      await loaded(".os-quick-drawer-trigger");
      await page.click(".os-quick-drawer-trigger");
      await loaded(".os-quick-widget");
      assert.equal(await page.$(".os-quick-widget a"), null);
    } else if (app === "store") {
      assert.equal(reads.filter(path => path === "/api/auth/me").length, 1);
      if (limited) {
        assert.equal(await page.$$eval(".store-nav-tabs a", items => items.length), 0);
        assert.equal(await page.$(".store-nav-store-switch"), null);
        failAuth = false;
        await Promise.all([page.waitForNavigation(), page.click(".store-home-notice button")]);
        await loaded(".store-home-section");
      } else {
        await loaded(".store-nav-store-switch select");
        const global = ".account-menu .os-global-store-picker select";
        assert.equal(await page.$eval(".account-menu", el => el.open), false);
        assert.equal(await page.$(".store-user-tools > .user-panel > .os-global-store-picker"), null);
        await page.click(".account-menu > summary");
        await loaded(global);
        assert.ok(await page.$eval(global, el => {
          const box = el.getBoundingClientRect();
          return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
        }));
        await shot("account");
      }
    } else if (route === "/staff/timecard") {
      const picker = ".staff-store-select select", refresh = ".staff-status-card button";
      const punch = ".timecard-punch-button", alert = ".timecard-message[role=alert]";
      failSwitch = true;
      await page.select(picker, second);
      assert.equal(await page.$(punch + ":enabled"), null);
      await loaded(alert);
      assert.equal(await page.$eval(picker, el => el.value), first);
      assert.equal(await page.$(punch + ":enabled"), null);
      await shot("switch-error");
      failSwitch = false;
      wrongStore = true;
      await page.click(refresh);
      await enabled(punch);
      await page.select(picker, second);
      await loaded(alert);
      assert.equal(await page.$eval(picker, el => el.value), first);
      assert.equal(await page.$(punch + ":enabled"), null);
      wrongStore = false;
      await page.click(refresh);
      await enabled(punch);
      await page.select(picker, second);
      await page.waitForFunction(id => document.querySelector(".staff-store-select select").value === id, {}, second);
      await enabled(punch);
      await page.click(punch + ":enabled");
      await loaded(alert);
      assert.match(await text(alert), /打刻結果が不明/);
      assert.equal(punches.length, 1);
      assert.equal(punches[0].storeId, second);
      assert.equal(punches[0].punchType, "break_end");
      assert.equal(await page.$(punch + ":enabled"), null);
      await shot("unknown");
      failRead = true;
      await page.click(refresh);
      await page.waitForFunction(() => document.querySelectorAll(".timecard-message[role=alert]").length === 2);
      assert.equal(await page.$(punch + ":enabled"), null);
      failRead = false;
      await page.click(refresh);
      await enabled(punch);
      assert.equal(punches.length, 1);
      await page.click(punch + ":enabled");
      await page.waitForFunction(() => document.body.innerText.includes("打刻しました。"));
      assert.equal(punches.length, 2);
    } else if (route === "/staff/shifts") {
      const heading = ".timecard-month-heading", next = 'button[aria-label="翌月"]';
      const previous = await text(heading), row = await text(".staff-shift-row");
      const calendarLink = () => page.$eval(".staff-shift-row a", el => [el.href, el.download]);
      const oldLink = await calendarLink();
      failRead = true;
      await page.click(next);
      await loaded(".timecard-message[role=alert]");
      assert.equal(await text(heading), previous);
      assert.equal(await text(".staff-shift-row"), row);
      assert.deepEqual(await calendarLink(), oldLink);
      await shot("error");
      failRead = false;
      await page.click(next);
      await page.waitForFunction(old => document.querySelector(".timecard-month-heading").innerText !== old, {}, previous);
      assert.notEqual(await text(".staff-shift-row"), row);
      assert.notDeepEqual(await calendarLink(), oldLink);
    } else {
      const picker = ".member-history-period-select select";
      await page.select(picker, "30d");
      await wait(40);
      await page.select(picker, "1y");
      await wait(500);
      assert.match(await text("body"), /1y/);
      assert.doesNotMatch(await text("body"), /30d/);
      await page.select(picker, "90d");
      await wait(40);
      await page.select(picker, "1y");
      await wait(500);
      assert.match(await text("body"), /1y/);
      assert.doesNotMatch(await text("body"), /stale history/);
      if (route.endsWith("orders")) {
        await page.click(".member-order-row");
        await loaded(".member-order-modal-item");
        assert.match(await text("body"), /nanacha Web 예약/);
        const details = await text(".member-order-modal-item");
        for (const part of [/Mala Soup/, /매운맛/, /320\s*g/]) assert.match(details, part);
        const [, counted, plain] = await page.$$eval(".member-order-modal-item", items => items.map(el => el.innerText));
        assert.match(counted, /Hot/);
        assert.doesNotMatch(counted, /\d+\s*g/);
        assert.match(plain, /125\s*g/);
        await shot("details");
      } else {
        assert.match(await text(".member-portal-list-row"), /적립/);
        await page.select(picker, "custom");
        assert.doesNotMatch(await text("body"), /1y/);
        await page.click(".member-settings-grid button");
        await loaded(".member-portal-list-row");
        assert.match(await text(".member-portal-list-row"), /custom/);
      }
    }
    assert.deepEqual(errors, []);
    console.log("PASS", route, limited ? "(restricted or unavailable)" : "(390 / 768 / 1440)");
  } catch (error) {
    console.error(route, await page.evaluate(() => document.body.innerText.slice(0, 400)), errors);
    throw error;
  } finally {
    await page.close();
  }
}

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true, pipe: true, args: ["--disable-background-networking", "--no-first-run"]
});
try {
  for (const route of ["/os", "/store", "/staff/timecard", "/staff/shifts", "/member/orders", "/member/points"]) {
    await check(browser, route);
    if (route === "/os" || route === "/store") await check(browser, route, true);
  }
} finally {
  await browser.close();
}

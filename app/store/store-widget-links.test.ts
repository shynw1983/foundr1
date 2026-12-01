import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const stores = [{ id: "store-a", name: "A" }, { id: "store-b", name: "B" }];
const access = { role: "owner", canUseAllStoreView: false, stores };
const context = (selectedStoreId: string) => ({ selectedStoreId, access });
const response = (body: unknown, status = 200) => Response.json(body, { status });

function renderPage(page: "orders" | "devices", search: string, results: Response[]) {
  const effects: Array<() => void> = [];
  const pending: Promise<unknown>[] = [];
  const requests: string[] = [];
  const stored: string[] = [];
  const state: any[] = [];
  let stateIndex = 0;
  const request = async (url: string) => {
    if (url.startsWith("/api/store/orders?") || url.startsWith("/api/store/context")) {
      requests.push(url);
      const result = results.shift();
      assert.ok(result, `Unexpected ${url}`);
      return result;
    }
    return response({});
  };
  const createReadError = (result: Response) => Object.assign(new Error("read failed"), { status: result.status });
  const modules: Record<string, unknown> = {
    react: {
      useState(initial: unknown) {
        const index = stateIndex++;
        if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
        return [state[index], (value: unknown) => { state[index] = typeof value === "function" ? value(state[index]) : value; }];
      },
      useMemo: (make: () => unknown) => make(),
      useRef: (current: unknown) => ({ current }),
      useEffect: (effect: () => void) => effects.push(effect)
    },
    "react/jsx-runtime": {
      jsx: (type: string, props: unknown) => ({ type, props }),
      jsxs: (type: string, props: unknown) => ({ type, props })
    },
    "../../os/components/OsTranslationProvider": { useOsTranslation: () => ({ t: (text: string) => text }) },
    "../../../components/useReadRequest": {
      createReadError,
      async readJson(url: string) {
        const result = await request(url);
        if (!result.ok) throw createReadError(result);
        return result.json();
      },
      useReadRequest: () => ({
        async run(_key: string, read: (signal: AbortSignal) => Promise<unknown>, apply: (body: unknown) => void) {
          apply(await read(new AbortController().signal));
        },
        cancel() {}, reportFailure() {}
      })
    },
    "../../../components/useModalHistory": { useModalHistory() {} },
    "../components/useStoreDialog": { useStoreDialog() {} },
    "../../../lib/module-setting-defaults": { defaultStoreModuleSettings: { orderAlerts: {} } },
    "../../../lib/store-polling-client": {
      rememberStoreBusinessHours() {},
      createStoreRefreshCoordinator: (read: (signal: AbortSignal) => Promise<unknown>) => ({
        start: () => pending.push(read(new AbortController().signal)),
        setRealtimeHealthy() {}, stop() {}
      })
    },
    "../components/StoreNavTabs": { StoreNavTabs: "StoreNavTabs" },
    "./StoreDevicesPanel": { StoreDevicesPanel: "StoreDevicesPanel" },
    "./StoreCamerasPanel": { StoreCamerasPanel: "StoreCamerasPanel" }
  };
  const compile = (name: string) => {
    const exports: Record<string, any> = {};
    runInNewContext(ts.transpileModule(readFileSync(new URL(name, import.meta.url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 }
    }).outputText, {
      exports, URLSearchParams, Response, AbortController,
      require: (id: string) => modules[id] ?? {},
      fetch: request,
      window: { location: { search }, localStorage: { getItem: () => "store-b", setItem: (_key: string, id: string) => stored.push(id) }, dispatchEvent() {} },
      CustomEvent
    });
    return exports;
  };
  modules["../components/store-selection"] = compile("./components/store-selection.ts");
  const { default: Component } = compile(`./${page}/page.tsx`);
  function render() { stateIndex = 0; return Component(); }
  render();
  const mountEffects = effects.slice();
  for (const effect of mountEffects) effect();
  return {
    requests, stored, render,
    async settle() {
      const result = await Promise.allSettled(pending);
      await new Promise(setImmediate);
      return result;
    }
  };
}

function find(node: any, type: string): any {
  if (!node || typeof node !== "object") return undefined;
  if (Array.isArray(node)) return node.map(child => find(child, type)).find(Boolean);
  return node.type === type ? node : find(node.props?.children, type);
}

test("widget order links load the pinned store and leave the saved app store alone", async () => {
  const view = renderPage("orders", "?storeId=store-a", [response({ ...context("store-a"), orders: [] })]);
  assert.equal((await view.settle())[0].status, "fulfilled");
  assert.match(view.requests[0], /storeId=store-a/);
  assert.deepEqual(view.stored, []);
  assert.equal(find(view.render(), "StoreNavTabs").props.urlStoreContext.selectedStoreId, "store-a");
});

test("widget order links fail closed on denied, mismatched and empty stores", async () => {
  const cases = [
    [response({}, 403)],
    [response({ ...context("store-b"), orders: [] })],
    [response({ ...context("store-a"), orders: [], nextCursor: "next" }), response({ ...context("store-a"), orders: [{ storeId: "store-b" }] })]
  ];
  for (const results of cases) {
    const view = renderPage("orders", "?storeId=store-a", results);
    const [result] = await view.settle();
    assert.ok(result.status === "rejected" && result.reason.status === 403);
    assert.ok(view.requests.every(url => url.includes("storeId=store-a")));
    assert.deepEqual(view.stored, []);
  }
  const empty = renderPage("orders", "?storeId=", []);
  assert.equal((await empty.settle())[0].status, "rejected");
  assert.deepEqual(empty.requests, []);
});

test("widget device links mount controls only for an authorized matching store", async () => {
  const valid = renderPage("devices", "?storeId=store-a", [response(context("store-a"))]);
  await valid.settle();
  assert.deepEqual(valid.requests, ["/api/store/context?storeId=store-a"]);
  assert.equal(find(valid.render(), "StoreDevicesPanel").props.storeId, "store-a");
  assert.deepEqual(valid.stored, []);
  for (const result of [response({}, 403), response(context("store-b"))]) {
    const invalid = renderPage("devices", "?storeId=store-a", [result]);
    await invalid.settle();
    assert.deepEqual(invalid.requests, ["/api/store/context?storeId=store-a"]);
    assert.equal(find(invalid.render(), "StoreDevicesPanel"), undefined);
  }
});

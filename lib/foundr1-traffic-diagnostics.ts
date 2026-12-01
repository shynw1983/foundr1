import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { browserTrafficClientLabel } from "./browser-traffic-identity";

type TrafficRoute =
  | "pos_relay" | "agent_relay" | "online_orders_watch"
  | "bridge_events" | "bridge_commands" | "bridge_status"
  | "cron_order_push" | "cron_inventory_attention" | "cron_replenishment" | "menu_source_status";

type TrafficFields = {
  // Only supply the canonical ID after the existing store-scope checks succeed.
  storeId?: string;
  stationId?: string;
  shared?: boolean;
  action?: string;
  result?: string;
  trigger?: string;
  duty?: string;
  platform?: string;
  clientVersion?: number;
  jobs?: number;
  pushSubscribed?: boolean;
  commandCheckNeeded?: boolean;
};

const labels = {
  action: new Set([
    "status", "read", "heartbeat", "resume", "claim", "takeover", "release", "ack", "reading",
    "pair", "scaleStart", "scaleEnd", "scaleAdopt", "scaleTare", "print", "enqueue",
    "retry", "void", "complete", "reprint", "confirmSent", "voidRefunded", "other",
    "delivery_order", "delivery_event", "inventory_observation", "scan", "verify_transport", "fetch_orders",
  ]),
  result: new Set([
    "empty", "claimed", "sent", "uncertain", "work", "partial_failure", "disabled", "accepted", "rejected",
    "imported", "duplicate", "incomplete", "stale_snapshot", "invalid_store", "write_failed",
    "error", "raw", "ignored", "online", "offline", "processed", "not_ready", "scanned",
  ]),
  trigger: new Set(["timer", "renew_followup", "mutation", "resume", "scale_freshness", "manual", "initial", "other", "cron", "periodic", "after_write"]),
  duty: new Set(["closed", "open_idle", "weighing", "open", "no_station", "unknown"]),
  platform: new Set(["uber_eats", "rocket_now", "demae_can", "desktop", "desktop_vps", "android", "multi"]),
};

type StoreLabel = "store_a" | "store_b";
type Sample = {
  store: StoreLabel | "shared" | "unattributed";
  station?: "pilot" | "other";
  stores: Record<string, StoreLabel>;
  action?: string;
  result?: string;
  trigger?: string;
  duty?: string;
  platform?: string;
  clientVersion?: number;
  jobs?: number;
  pushSubscribed?: boolean;
  commandCheckNeeded?: boolean;
  neonHttp: number;
  neonHttpErrors: number;
  neonHttpMs: number;
  neonContentLengthBytes: number;
  neonContentLengthResponses: number;
  browserId?: string;
  pageId?: string;
  clientIdentity?: "reported" | "absent" | "invalid";
  clientLabel?: string;
  pageVisibility?: "visible" | "hidden";
  clientActiveJob?: boolean;
  operatorTag?: string;
  sessionTag?: string;
  authenticated?: boolean;
  finished: boolean;
};

const context = new AsyncLocalStorage<Sample>();
const wrappedFetch = Symbol.for("foundr1.traffic-diagnostics.neon-fetch");
const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const browserUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Browser labels are hints. Account labels require the caller's verified session. */
export function annotateBrowserTraffic(request: Request, session?: { id: string; sessionId?: string }): void {
  const sample = context.getStore();
  if (!sample || sample.finished) return;
  sample.authenticated = Boolean(session);
  const browserId = request.headers.get("x-foundr1-browser-id") ?? "";
  const pageId = request.headers.get("x-foundr1-page-id") ?? "";
  sample.clientIdentity = !browserId && !pageId ? "absent" : "invalid";
  if (browserUuid.test(browserId) && browserUuid.test(pageId)) {
    sample.browserId = browserId;
    sample.pageId = pageId;
    sample.clientIdentity = "reported";
  }
  sample.clientLabel = browserTrafficClientLabel(request.headers.get("user-agent") ?? "");
  const visibility = request.headers.get("x-foundr1-page-visibility");
  if (visibility === "visible" || visibility === "hidden") sample.pageVisibility = visibility;
  const active = request.headers.get("x-foundr1-active-job");
  if (active === "true" || active === "false") sample.clientActiveJob = active === "true";
  const trigger = request.headers.get("x-foundr1-refresh-trigger") ?? "";
  sample.trigger = ["initial", "periodic", "manual", "after_write", "resume"].includes(trigger) ? trigger : "other";
  if (session && uuid.test(session.id)) {
    sample.operatorTag = createHash("sha256").update("foundr1-traffic-operator:" + session.id).digest("hex").slice(0, 16);
  }
  if (session?.sessionId && uuid.test(session.sessionId)) {
    sample.sessionTag = createHash("sha256").update("foundr1-traffic-session:" + session.sessionId).digest("hex").slice(0, 16);
  }
}

function sampleRate(route: TrafficRoute): number {
  const now = Date.now();
  const until = process.env.FOUNDR1_TRAFFIC_DIAGNOSTICS_UNTIL ?? "";
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(until)) return 0;
  const expires = Date.parse(until);
  if (!Number.isFinite(expires) || expires <= now || expires - now > sevenDaysMs) return 0;
  const rate = Number(process.env.FOUNDR1_TRAFFIC_DIAGNOSTICS_RATE ?? "0.01");
  if (!Number.isFinite(rate) || rate <= 0 || rate > 0.05) return 0;
  // Actual deliveries are much less frequent than heartbeats and status reads.
  return route === "bridge_events" ? 0.1 : rate;
}

function storeLabels(): Record<string, StoreLabel> {
  const stores: Record<string, StoreLabel> = Object.create(null);
  try {
    const entries: [string, unknown][] = Object.entries(JSON.parse(process.env.FOUNDR1_TRAFFIC_DIAGNOSTICS_STORES ?? "{}"));
    if (entries.length > 2 || new Set(entries.map(([, alias]) => alias)).size !== entries.length) return stores;
    for (const [id, alias] of entries) {
      if (uuid.test(id) && (alias === "store_a" || alias === "store_b")) stores[id.toLowerCase()] = alias;
    }
  } catch {
    // Invalid diagnostics configuration must never affect a request.
  }
  return stores;
}

export function annotateTraffic(fields: TrafficFields): void {
  const sample = context.getStore();
  if (!sample || sample.finished) return;
  if (fields.shared === true) sample.store = "shared";
  if (typeof fields.storeId === "string") sample.store = sample.stores[fields.storeId.toLowerCase()] ?? "unattributed";
  if (typeof fields.stationId === "string") {
    sample.station = fields.stationId === process.env.STORE_RELAY_REALTIME_STATIONS ? "pilot" : "other";
  }
  for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
    const value = fields[key];
    if (value !== undefined) sample[key] = labels[key].has(value) ? value : "other";
  }
  if (typeof fields.clientVersion === "number" && Number.isInteger(fields.clientVersion) &&
      fields.clientVersion >= 0 && fields.clientVersion <= 1_000_000) sample.clientVersion = fields.clientVersion;
  if (typeof fields.pushSubscribed === "boolean") sample.pushSubscribed = fields.pushSubscribed;
  if (typeof fields.commandCheckNeeded === "boolean") sample.commandCheckNeeded = fields.commandCheckNeeded;
  if (typeof fields.jobs === "number" && Number.isSafeInteger(fields.jobs) && fields.jobs >= 0) sample.jobs = fields.jobs;
}

export function withTrafficDiagnostics(route: TrafficRoute, handler: (request: Request) => Promise<Response>) {
  return async (request: Request): Promise<Response> => {
    // The shared Bridge handlers can also be called through a platform-specific route.
    if (context.getStore()) return handler(request);
    const rate = sampleRate(route);
    if (rate === 0 || Math.random() >= rate) return handler(request);

    const sample: Sample = {
      store: route.startsWith("cron_") ? "shared" : "unattributed",
      stores: storeLabels(),
      neonHttp: 0, neonHttpErrors: 0, neonHttpMs: 0, finished: false,
      neonContentLengthBytes: 0, neonContentLengthResponses: 0,
    };
    return context.run(sample, async () => {
      const started = performance.now();
      let status = 500;
      try {
        const response = await handler(request);
        status = response.status;
        return response;
      } finally {
        sample.finished = true;
        const method = ["GET", "POST", "PATCH", "PUT", "DELETE", "HEAD"].includes(request.method) ? request.method : "OTHER";
        const { store, station, action, result, trigger, duty, platform, clientVersion, jobs, neonHttp, neonHttpErrors, neonHttpMs } = sample;
        const { browserId, pageId, clientIdentity, clientLabel, pageVisibility, clientActiveJob, operatorTag, sessionTag, authenticated,
          neonContentLengthBytes, neonContentLengthResponses } = sample;
        try {
          console.info(JSON.stringify({
            event: "foundr1_traffic_diagnostics", route, method, status, sampleRate: rate, store, station,
            action, result, trigger, duty, platform, clientVersion, jobs,
            pushSubscribed: sample.pushSubscribed, commandCheckNeeded: sample.commandCheckNeeded,
            browserId, pageId, clientIdentity, clientLabel, pageVisibility, clientActiveJob, operatorTag, sessionTag, authenticated,
            neonHttp, neonHttpErrors, neonHttpMs: Math.round(neonHttpMs),
            neonContentLengthBytes, neonContentLengthResponses,
            durationMs: Math.round(performance.now() - started),
          }));
        } catch {
          // Telemetry must not interrupt the handler or mask its own error.
        }
      }
    });
  };
}

export function instrumentNeonFetch(fetcher: typeof fetch): typeof fetch {
  if ((fetcher as typeof fetch & { [wrappedFetch]?: true })[wrappedFetch]) return fetcher;
  const wrapped: typeof fetch = (...args) => {
    const sample = context.getStore();
    if (!sample || sample.finished) return fetcher(...args);
    sample.neonHttp++;
    const started = performance.now();
    const record = (failed: boolean, response?: Response) => {
      if (sample.finished) return;
      sample.neonHttpMs += performance.now() - started;
      if (failed) sample.neonHttpErrors++;
      // Read transport metadata only. Keep the response stream and promise untouched.
      try {
        const length = response?.headers.get("content-length") ?? "";
        if (!/^\d{1,16}$/.test(length)) return;
        const bytes = Number(length);
        const total = sample.neonContentLengthBytes + bytes;
        if (!Number.isSafeInteger(bytes) || !Number.isSafeInteger(total)) return;
        sample.neonContentLengthBytes = total;
        sample.neonContentLengthResponses++;
      } catch {
        // Missing transport metadata does not change the request result.
      }
    };
    try {
      const pending = fetcher(...args);
      void pending.then(response => record(!response.ok, response), () => record(true));
      return pending;
    } catch (error) {
      record(true);
      throw error;
    }
  };
  Object.defineProperty(wrapped, wrappedFetch, { value: true });
  return wrapped;
}

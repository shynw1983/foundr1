export type OsPushAction = "status" | "enable" | "sync" | "disable" | "settings";

export type OsPushFirebase = {
  projectId: string;
  applicationId: string;
  apiKey: string;
  senderId: string;
};

export type OsPushStatus = {
  ok: boolean;
  enabled: boolean;
  permission: "granted" | "denied" | "prompt";
  installationId: string;
  storeId?: string | null;
  lastReceivedAt?: number | null;
  lastDisplayedAt?: number | null;
  lastTestDisplayedAt?: number | null;
  channelImportance?: number;
  bannersEnabled?: boolean;
  token?: string;
  error?: string;
};

declare global {
  interface Window {
    Foundr1OsPush?: {
      postMessage: (message: string) => void;
      onmessage: ((event: MessageEvent) => void) | null;
    };
  }
}

const pending = new Map<string, {
  resolve: (result: OsPushStatus) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}>();

export async function nativeOsSupplyPush(action: OsPushAction, configuration?: { firebase: OsPushFirebase; sessionId: string; storeId?: string | null }) {
  const bridge = window.Foundr1OsPush;
  if (!bridge) throw new Error("OS Android アプリで開いてください。");
  bridge.onmessage = event => {
    try {
      const result = JSON.parse(String(event.data)) as OsPushStatus & { id: string };
      const request = pending.get(result.id);
      if (!request) return;
      clearTimeout(request.timer);
      pending.delete(result.id);
      request.resolve(result);
    } catch { /* Ignore messages outside the request contract. */ }
  };

  const id = crypto.randomUUID();
  return new Promise<OsPushStatus>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("端末が応答しませんでした。"));
    }, action === "enable" ? 120_000 : 15_000);
    pending.set(id, { resolve, reject, timer });
    try {
      bridge.postMessage(JSON.stringify({ id, action, ...configuration }));
    } catch {
      clearTimeout(timer);
      pending.delete(id);
      reject(new Error("端末が応答しませんでした。"));
    }
  });
}

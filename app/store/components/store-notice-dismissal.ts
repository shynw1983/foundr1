// Dismissals belong to this tab, account and store. Never use the sound ledger
// here: automatic playback also writes to it, without a tap from the operator.
export function noticeScope(kind: "sync" | "print", employeeId: string, storeId: string) {
  return `foundr1:store:dismissed:v1:${kind}:${employeeId}:${storeId}`;
}

export function readDismissals(scope: string): Set<string> {
  try {
    const keys: unknown = JSON.parse(window.sessionStorage.getItem(scope) || "[]");
    if (Array.isArray(keys)) return new Set(keys.filter(key => typeof key === "string"));
  } catch { /* Storage can be unavailable in a WebView. */ }
  return new Set();
}

export function saveDismissals(scope: string, keys: Set<string>) {
  try {
    if (keys.size) window.sessionStorage.setItem(scope, JSON.stringify([...keys]));
    else window.sessionStorage.removeItem(scope);
  } catch { /* In-memory dismissal still works. */ }
}

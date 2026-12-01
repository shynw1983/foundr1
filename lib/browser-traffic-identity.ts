const storageKey = "foundr1.browser-traffic-id.v1";
const documentIdentityKey = Symbol.for("foundr1.browser-traffic-identity.v1");
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type BrowserTrafficIdentity = {
  browserId: string;
  pageId: string;
  browserLabel: string;
  pageLabel: string;
  clientLabel: string;
  persistent: boolean;
};

export function isBrowserTrafficId(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && uuidV4.test(value);
}

function createId() {
  try {
    const id = window.crypto.randomUUID();
    if (isBrowserTrafficId(id)) return id;
  } catch {
    // An opaque diagnostic ID is optional and never used for authentication.
  }
  const bytes = new Uint8Array(16);
  try {
    window.crypto.getRandomValues(bytes);
  } catch {
    for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function browserTrafficClientLabel(userAgent: string): string {
  const agent = userAgent.slice(0, 1024);
  const browser = /Edg(?:e|A|iOS)?\//.test(agent) ? "Edge"
    : /(?:Firefox|FxiOS)\//.test(agent) ? "Firefox"
    : /(?:Chrome|CriOS)\//.test(agent) ? "Chrome"
    : /Safari\//.test(agent) ? "Safari" : "Browser";
  const os = /iPad/.test(agent) ? "iPadOS"
    : /iPhone|iPod/.test(agent) ? "iOS"
    : /Android/.test(agent) ? "Android"
    : /Windows/.test(agent) ? "Windows"
    : /Macintosh|Mac OS X/.test(agent) ? "macOS"
    : /Linux/.test(agent) ? "Linux" : "Unknown OS";
  return `${browser} / ${os}`;
}

function clientLabel() {
  try {
    return browserTrafficClientLabel(window.navigator.userAgent);
  } catch {
    return "Browser";
  }
}

export function getBrowserTrafficIdentity(): BrowserTrafficIdentity | null {
  if (typeof window === "undefined") return null;
  const host = window as Window & { [documentIdentityKey]?: BrowserTrafficIdentity };
  const current = host[documentIdentityKey];
  if (current) {
    try {
      const stored = window.localStorage.getItem(storageKey);
      if (isBrowserTrafficId(stored) && (stored !== current.browserId || !current.persistent)) {
        // Two new tabs can initially read an empty store before either writes.
        // Adopt the last persisted browser ID while retaining this page's ID.
        host[documentIdentityKey] = Object.freeze({
          ...current, browserId: stored, browserLabel: stored.slice(0, 8), persistent: true
        });
      }
    } catch {
      // A later storage restriction must not interrupt an existing document.
    }
    return host[documentIdentityKey] ?? current;
  }

  let browserId = createId();
  let persistent = false;
  try {
    const stored = window.localStorage.getItem(storageKey);
    if (isBrowserTrafficId(stored)) browserId = stored;
    else window.localStorage.setItem(storageKey, browserId);
    persistent = true;
  } catch {
    // Restricted storage keeps this browser ID only for the current document.
  }
  const pageId = createId();
  const identity = Object.freeze({
    browserId, pageId, browserLabel: browserId.slice(0, 8), pageLabel: pageId.slice(0, 8),
    clientLabel: clientLabel(), persistent
  });
  host[documentIdentityKey] = identity;
  return identity;
}

export function browserTrafficHeaders(identity = getBrowserTrafficIdentity()): Record<string, string> {
  if (!identity || !isBrowserTrafficId(identity.browserId) || !isBrowserTrafficId(identity.pageId)) return {};
  return {
    "x-foundr1-browser-id": identity.browserId,
    "x-foundr1-page-id": identity.pageId
  };
}

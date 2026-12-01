const DAY_MS = 24 * 60 * 60 * 1000;
export const SCALE_DIAGNOSTICS_DAYS = 14;
export const SCALE_DIAGNOSTICS_RANGE_MS = SCALE_DIAGNOSTICS_DAYS * DAY_MS;
export const SCALE_DIAGNOSTICS_BATCH_LIMIT = 12;

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function scaleDiagnosticUuid(value: unknown): string | null {
  return typeof value === 'string' && uuid.test(value) ? value.toLowerCase() : null;
}

const androidCodes = new Set([
  ...[
    'disabled', 'tare_context_error', 'not_selected', 'disconnected', 'permission_required',
    'permission_denied', 'bluetooth_off', 'location_off', 'scanning', 'error', 'connecting',
    'discovering', 'authorization_expired', 'protocol_error', 'reconnect_required',
    'unsupported_properties', 'bonding', 'subscribing', 'connected', 'link_error',
    'connect_timeout', 'bond_timeout', 'discovery_timeout', 'subscription_timeout',
    'reading_timeout', 'tare_timeout', 'discovery_error', 'subscription_error', 'write_error',
  ].map(state => 'android_ble_' + state),
  'android_heartbeat_failure', 'android_heartbeat_recovered',
]);
export const scaleProgressStages = ['awaiting_sample', 'clock_wait', 'upload_failed', 'rejected', 'uploaded'] as const;
export type ScaleProgressStage = typeof scaleProgressStages[number];
export type ScaleProgress = { sessionId: string; stage: ScaleProgressStage };
export type ScaleWaitIssue = 'pos_relay_offline' | 'pos_ble_unavailable' | 'pos_scale_no_sample' | 'pos_scale_clock_wait'
  | 'pos_scale_upload_failed' | 'pos_scale_upload_rejected' | 'pos_no_fresh_reading' | 'pos_unstable' | 'pos_adopt_rejected';

export function normalizeScaleProgress(value: unknown): ScaleProgress | undefined {
  if (!value || typeof value !== 'object') return;
  const {sessionId, stage} = value as Partial<ScaleProgress>;
  const id = scaleDiagnosticUuid(sessionId);
  if (id && stage && scaleProgressStages.includes(stage)) return { sessionId: id, stage };
}

const progressIssues: Partial<Record<ScaleProgressStage, ScaleWaitIssue>> = {
  awaiting_sample: 'pos_scale_no_sample',
  clock_wait: 'pos_scale_clock_wait',
  upload_failed: 'pos_scale_upload_failed',
  rejected: 'pos_scale_upload_rejected',
};

export function diagnoseMissingScaleReading(sessionId: string, progress: unknown): ScaleWaitIssue {
  const current = normalizeScaleProgress(progress);
  return current?.sessionId === sessionId
    ? progressIssues[current.stage] ?? 'pos_no_fresh_reading'
    : 'pos_no_fresh_reading';
}

const posCodes = new Set([
  'pos_no_fresh_reading', 'pos_unstable', 'pos_adopt_rejected', 'pos_manual_fallback',
  'pos_recovered', 'pos_start_rejected', 'pos_relay_offline', 'pos_reading_recovered', 'pos_ble_unavailable',
  'pos_scale_no_sample', 'pos_scale_clock_wait', 'pos_scale_upload_failed', 'pos_scale_upload_rejected',
]);

export function isScaleIncident(code: string) {
  return posCodes.has(code) && !['pos_recovered', 'pos_reading_recovered', 'pos_manual_fallback'].includes(code);
}

type IncidentEvent = { id: string; code: string; occurredAt: string };
export type ScaleIncident = { id: string; code: string; from: string; last: string; count: number; recoveredAt?: string };
export function summarizeScaleIncidents(events: readonly IncidentEvent[]): ScaleIncident[] {
  const incidents: ScaleIncident[] = [];
  let current: ScaleIncident | undefined;
  const ordered = [...events].sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt)
    || Number(a.code === 'pos_recovered') - Number(b.code === 'pos_recovered'));
  for (const event of ordered) {
    if (event.code === 'pos_recovered') {
      if (current) current.recoveredAt = event.occurredAt;
      current = undefined;
    } else if (isScaleIncident(event.code)) {
      if (!current || Date.parse(event.occurredAt) - Date.parse(current.last) > 5 * 60_000) {
        current = { id: event.id, code: event.code, from: event.occurredAt, last: event.occurredAt, count: 0 };
        incidents.push(current);
      }
      current.code = event.code;
      current.last = event.occurredAt;
      current.count++;
    }
  }
  return incidents.reverse();
}

export type ScaleDiagnosticClient = 'android' | 'pos';
export type ScaleDiagnosticEvent = {
  id: string;
  occurredAt: string;
  code: string;
  sessionId: string | null;
  clientVersion: number | null;
  detail: number | null;
};

function asInteger(value: unknown, minimum: number, maximum: number): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum ? value : null;
}

export function normalizeScaleDiagnostics(value: unknown, source: ScaleDiagnosticClient, now = Date.now()) {
  const events: ScaleDiagnosticEvent[] = [];
  const expiredIds: string[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(value)) return {events, expiredIds};

  const codes = source === 'android' ? androidCodes : posCodes;
  for (const entry of value.slice(0, SCALE_DIAGNOSTICS_BATCH_LIMIT)) {
    if (!entry || typeof entry !== 'object') continue;
    const id = scaleDiagnosticUuid(entry.id);
    const at = asInteger(entry.at, 1, Number.MAX_SAFE_INTEGER);
    if (!id || seen.has(id) || typeof entry.code !== 'string' || !codes.has(entry.code) || at === null) continue;
    seen.add(id);
    if (at < now - SCALE_DIAGNOSTICS_RANGE_MS) {
      expiredIds.push(id);
      continue;
    }
    events.push({
      id,
      occurredAt: new Date(at > now + 60_000 ? now : at).toISOString(),
      code: entry.code,
      sessionId: scaleDiagnosticUuid(entry.sessionId),
      clientVersion: source === 'android' ? asInteger(entry.clientVersion, 1, 2_147_483_647) : null,
      detail: asInteger(entry.detail, 0, 3_600_000),
    });
  }
  return {events, expiredIds};
}

export function scaleDiagnosticsRange(from: string | null, until: string | null) {
  if (!from || !until) return null;
  const begin = Date.parse(from);
  const end = Date.parse(until);
  if (!Number.isFinite(begin) || !Number.isFinite(end) || end <= begin || end - begin > SCALE_DIAGNOSTICS_RANGE_MS) return null;
  return {from:new Date(begin).toISOString(),until:new Date(end).toISOString()};
}

'use client';

import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useOsTranslation } from '../../components/OsTranslationProvider';
import { diagnosticEventLabel, scaleDiagnosticsCopy } from './scaleDiagnosticsCopy';
import styles from './DeviceRelaySettings.module.css';
import { summarizeScaleIncidents } from '../../../../lib/store-relay-scale-diagnostics-policy';

type Station = { id: string; name: string };
type Range = { from: string; until: string };
type Filters = Range & { stationId: string };
type DiagnosticEvent = {
  id: string;
  source: 'android' | 'server' | 'pos';
  code: string;
  occurredAt: string;
  receivedAt: string;
  detail?: number;
  sessionId?: string;
  clientVersion?: number;
};
type Result =
  | { status: 'idle' | 'loading' }
  | { status: 'error'; reason: 'range' | 'access' | 'request' }
  | { status: 'loaded'; events: DiagnosticEvent[]; truncated: boolean };

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const MAX_RANGE_MS = 14 * 24 * 60 * 60 * 1000;

function todayInJapan(stationId: string): Filters {
  const date = new Date(Date.now() + JST_OFFSET_MS).toISOString().slice(0, 10);
  return { stationId, from: date + 'T00:00', until: date + 'T23:59' };
}

function dateRange(filters: Range) {
  const from = Date.parse(filters.from + ':00.000+09:00');
  const until = Date.parse(filters.until + ':59.999+09:00');
  if (!Number.isFinite(from) || !Number.isFinite(until) || until < from || until - from > MAX_RANGE_MS) return null;
  return { from: new Date(from).toISOString(), until: new Date(until).toISOString() };
}

export function ScaleDiagnosticsPanel({ storeId, stations, initialStationId }: {
  storeId: string;
  stations: Station[];
  initialStationId: string;
}) {
  const { language } = useOsTranslation();
  const copy = scaleDiagnosticsCopy[language];
  const [filters, setFilters] = useState<Filters>({ stationId: '', from: '', until: '' });
  const [result, setResult] = useState<Result>({ status: 'idle' });
  const opened = useRef(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const dateTime = new Intl.DateTimeFormat(language, {
    timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });

  async function load(next: Filters) {
    request.current?.abort();
    const range = dateRange(next);
    if (!range || !next.stationId) {
      setResult({ status: 'error', reason: 'range' });
      return;
    }

    const controller = new AbortController();
    request.current = controller;
    setResult({ status: 'loading' });
    const query = new URLSearchParams({ storeId, stationId: next.stationId, ...range });
    try {
      const response = await fetch('/api/os/stores/device-relay/diagnostics?' + query.toString(), {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setResult({ status: 'error', reason: response.status === 401 || response.status === 403 ? 'access' : 'request' });
        return;
      }
      const body = await response.json() as { events?: DiagnosticEvent[]; truncated?: boolean };
      if (!controller.signal.aborted) {
        setResult(Array.isArray(body.events)
          ? { status: 'loaded', events: body.events, truncated: body.truncated === true }
          : { status: 'error', reason: 'request' });
      }
    } catch {
      if (!controller.signal.aborted) setResult({ status: 'error', reason: 'request' });
    }
  }

  function updateFilters(changes: Partial<Filters>) {
    request.current?.abort();
    setFilters(current => ({ ...current, ...changes }));
    setResult({ status: 'idle' });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void load(filters);
  }

  const incidents = result.status === 'loaded' ? summarizeScaleIncidents(result.events) : [];

  return <details className={styles.details} data-i18n-ignore onToggle={event => {
    if (!event.currentTarget.open || opened.current) return;
    opened.current = true;
    const stationId = stations.find(station => station.id === initialStationId)?.id ?? stations[0]?.id ?? '';
    const today = todayInJapan(stationId);
    setFilters(today);
    void load(today);
  }}>
    <summary>{copy.title}</summary>
    <div className={styles.detailBody}>
      <p className={styles.note}>{stations.length === 1 ? stations[0].name + ' · ' : ''}{copy.timesAreJst}</p>
      <form className={styles.diagnosticFilters} onSubmit={submit}>
        {stations.length > 1
          ? <label className={styles.field}>
            {copy.station}
            <select value={filters.stationId} onChange={event => updateFilters({ stationId: event.target.value })}>
              {stations.map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
            </select>
          </label>
          : null}
        <label className={styles.field}>
          {copy.from}
          <input type="datetime-local" required value={filters.from} onChange={event => updateFilters({ from: event.target.value })} />
        </label>
        <label className={styles.field}>
          {copy.until}
          <input type="datetime-local" required value={filters.until} onChange={event => updateFilters({ until: event.target.value })} />
        </label>
        <button className="secondary-button" type="submit" disabled={result.status === 'loading'}>{copy.search}</button>
      </form>
      {result.status === 'idle' ? <p className={styles.note}>{copy.apply}</p> : null}
      {result.status === 'loading' ? <p className={styles.note} role="status">{copy.loading}</p> : null}
      {result.status === 'error' ? <p className={styles.error} role="alert">{copy.errors[result.reason]}</p> : null}
      {result.status === 'loaded' && (result.events.length > 0 ? <>
        {result.truncated ? <p className={styles.note} role="status">{copy.truncated}</p> : null}
        {incidents.length ? (
          <ul className={styles.diagnosticResults} aria-label={copy.incidents} data-scale-incidents>
            {incidents.map(incident => <li className={styles.diagnosticEvent} key={incident.id}>
              <time dateTime={incident.from}>{dateTime.format(new Date(incident.from))}</time>
              <div>
                <strong>{diagnosticEventLabel(incident.code, language)}</strong>
                <small>{copy.occurrences} {incident.count} · {incident.recoveredAt
                  ? copy.recovered + ' ' + dateTime.format(new Date(incident.recoveredAt))
                  : copy.recoveryUnknown}</small>
              </div>
            </li>)}
          </ul>
        ) : null}
        <ol className={styles.diagnosticResults} aria-label={copy.title} tabIndex={0}>
          {result.events.map(event => {
            const received = Date.parse(event.receivedAt) - Date.parse(event.occurredAt) >= 60_000;
            const detail = [
              received ? copy.received + ' ' + dateTime.format(new Date(event.receivedAt)) : '',
              typeof event.detail === 'number' ? copy.detail + ' ' + event.detail : '',
              event.clientVersion ? copy.version + ' ' + event.clientVersion : '',
              event.sessionId ? copy.session + ' ' + event.sessionId.slice(0, 8) : '',
            ].filter(Boolean).join(' · ');
            return <li className={styles.diagnosticEvent} key={event.id}>
              <time dateTime={event.occurredAt}>{dateTime.format(new Date(event.occurredAt))}</time>
              <div>
                <span className={styles.diagnosticSource}>{copy.sources[event.source]}</span>
                <strong>{diagnosticEventLabel(event.code, language)}</strong>
                {detail ? <small>{detail}</small> : null}
              </div>
            </li>;
          })}
        </ol>
      </> : <p className={styles.note} role="status">{copy.empty}</p>)}
    </div>
  </details>;
}

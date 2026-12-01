"use client";

import { ArrowRight, ClipboardCheck, RefreshCw, TriangleAlert, WalletCards } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { StoreOverviewCash } from "../../../../lib/store-operations-overview-cash";
import type { StoreOverviewSales } from "../../../../lib/store-operations-overview-sales";
import { storeOperationsChannels, type StoreOperationsChannel, type StoreOperationsOverview as OverviewResponse } from "../../../../lib/store-operations-overview";
import { useOsTranslation } from "../../components/OsTranslationProvider";
import { AnalyticsShell } from "./AnalyticsShell";
import styles from "./store-operations-overview.module.css";

const channelLabels = { all: "全チャネル", pos: "POS", web: "Web予約", delivery: "デリバリー", manual: "手動登録" } as const;
const recoveryLabels = { movement: "出金記録", opening: "開店時の回収", closing: "閉店時の回収" } as const;
const cashReviewLabels = { unclosed: "レジ締め未完了", opening_difference: "開店時の差額", closing_difference: "閉店時の差額" } as const;
const platformLabels: Record<string, string> = { uber_eats: "Uber Eats", rocket_now: "Rocket Now", demae_can: "出前館", wolt: "Wolt", table_qr: "卓上QR" };

type Channel = StoreOperationsChannel;
type Filters = { storeId: string; startDate: string; endDate: string; channel: Channel };
type ReviewView = "channels" | "daily" | "hourly" | "products" | "soups" | "options";
type Period = OverviewResponse["period"];
type Translation = ReturnType<typeof useOsTranslation>["t"];

const reviewViews: { value: ReviewView; label: string }[] = [
  { value: "channels", label: "販売チャネル" },
  { value: "daily", label: "日別" },
  { value: "hourly", label: "時間帯" },
  { value: "products", label: "商品" },
  { value: "soups", label: "スープ" },
  { value: "options", label: "オプション" }
];
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
const money = new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY", maximumFractionDigits: 0 });
const integer = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat("ja-JP", { signDisplay: "always", maximumFractionDigits: 1 });
const timestamp = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

function formatMoney(value: number | null | undefined) {
  return value == null ? "—" : money.format(value);
}

function formatTime(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : timestamp.format(date);
}

function readFilters(search: string): Filters {
  const query = new URLSearchParams(search);
  const startDate = query.get("startDate") ?? "";
  const endDate = query.get("endDate") ?? "";
  const channel = query.get("channel") as Channel;
  const validRange = isDate(startDate) && isDate(endDate) && startDate <= endDate;
  return {
    storeId: query.get("storeId") ?? "",
    startDate: validRange ? startDate : "",
    endDate: validRange ? endDate : "",
    channel: storeOperationsChannels.includes(channel) ? channel : "all"
  };
}

function scopedHref(path: string, storeId: string, params: Record<string, string> = {}) {
  const query = new URLSearchParams(params);
  if (storeId) query.set("storeId", storeId);
  const search = query.toString();
  return search ? `${path}?${search}` : path;
}

function updateAddress(filters: Filters) {
  const query = new URLSearchParams(window.location.search);
  for (const key of ["storeId", "startDate", "endDate", "channel"] as const) {
    if (filters[key] && !(key === "channel" && filters.channel === "all")) query.set(key, filters[key]);
    else query.delete(key);
  }
  const search = query.toString();
  const href = `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`;
  if (href !== `${window.location.pathname}${window.location.search}${window.location.hash}`) window.history.replaceState(null, "", href);
}

function sevenDaysThrough(date: string) {
  const first = new Date(`${date}T00:00:00Z`);
  first.setUTCDate(first.getUTCDate() - 6);
  return Number.isNaN(first.getTime()) ? date : first.toISOString().slice(0, 10);
}

function SectionHeading({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return <header className={styles.sectionHeading}><h3>{title}</h3>{children}</header>;
}

function DetailLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} className={styles.detailLink}>{children}<ArrowRight size={14} aria-hidden="true" /></a>;
}

function Metric({ name, value, note }: { name: string; value: ReactNode; note?: ReactNode }) {
  return <div className={styles.metric}><dt>{name}</dt><dd><strong>{value}</strong>{note ? <small>{note}</small> : null}</dd></div>;
}

function SalesHeadline({ sales, period, channel, today, t }: { sales: StoreOverviewSales; period: Period; channel: Channel; today: boolean; t: Translation }) {
  const current = today ? sales.today : sales.period;
  const previous = today ? sales.comparison : null;
  const includePos = channel === "all" || channel === "pos";
  const compare = (value: number | undefined, last: number | undefined) => {
    if (!previous || value == null || last == null || last <= 0) return null;
    const change = (value - last) / last * 100;
    return t("先週同時刻 {percent}%", { percent: percent.format(change) });
  };
  return (
    <section aria-labelledby="overview-sales">
      <header className={styles.sectionHeading}>
        <h3 id="overview-sales">{t(today ? "今日の営業" : "期間の営業")}</h3>
        <small data-i18n-ignore>{today ? period.businessDate : `${period.startDate} – ${period.endDate}`}</small>
      </header>
      <dl className={styles.metrics}>
        <Metric name={t("実収売上")} value={formatMoney(current?.total)} note={compare(current?.total, previous?.total)} />
        <Metric name={t("注文件数")} value={current ? t("{count}件", { count: integer.format(current.orderCount) }) : "—"} note={compare(current?.orderCount, previous?.orderCount)} />
        <Metric name={t("麻辣湯（POS）")} value={includePos ? t("{count}杯", { count: integer.format(current.bowls) }) : "—"} note={includePos ? compare(current.bowls, previous?.bowls) : null} />
        <Metric name={t("平均客単価")} value={formatMoney(current?.average)} note={compare(current?.average, previous?.average)} />
      </dl>
    </section>
  );
}

function PendingReview({ cash, sales, storeId, period, t }: { cash: StoreOverviewCash | null; sales: StoreOverviewSales | null; storeId: string; period: Period; t: Translation }) {
  const salesReview = sales?.review;
  const salesHref = scopedHref("/os/analytics/sales", storeId, { startDate: period.startDate, endDate: period.endDate });
  const cashDetails = cash?.review.details ?? [];
  const cashCount = cash?.review.count ?? 0;
  return (
    <section className={styles.panel}>
      <SectionHeading title={t("確認すること")} />
      {salesReview?.ordersWithoutItems || salesReview?.bowlsWithoutSoup || cashDetails.length ? (
        <ul className={styles.rows}>
          {cashDetails.map((row) => (
            <li className={styles.actionRow} key={row.id}>
              <TriangleAlert size={16} aria-hidden="true" />
              <div><strong>{t(cashReviewLabels[row.kind])}</strong><small data-i18n-ignore>{row.businessDate}{row.amount == null ? "" : ` · ${formatMoney(row.amount)}`}{row.reason ? ` · ${row.reason}` : ""}</small></div>
              <DetailLink href={scopedHref("/os/pos/reconciliation", storeId, { date: row.businessDate })}>{t("レジ締めを確認")}</DetailLink>
            </li>
          ))}
          {salesReview?.ordersWithoutItems ? <li className={styles.actionRow}><TriangleAlert size={16} aria-hidden="true" /><div><strong>{t("商品明細を取得できない注文")}</strong><small>{t("{count}件", { count: salesReview.ordersWithoutItems })}</small></div><DetailLink href={salesHref}>{t("売上分析を開く")}</DetailLink></li> : null}
          {salesReview?.bowlsWithoutSoup ? <li className={styles.actionRow}><TriangleAlert size={16} aria-hidden="true" /><div><strong>{t("スープが記録されていない麻辣湯")}</strong><small>{t("{count}杯", { count: salesReview.bowlsWithoutSoup })}</small></div><DetailLink href={salesHref}>{t("売上分析を開く")}</DetailLink></li> : null}
        </ul>
      ) : <div className={styles.restState}><ClipboardCheck size={17} aria-hidden="true" /><span>{t(cash && sales ? "この期間に確認が必要な記録はありません。" : "取得できた範囲に確認が必要な記録はありません。")}</span></div>}
      {cashCount > cashDetails.length ? <p className={styles.subtle}>{t("{total}件のうち{shown}件を表示", { total: cashCount, shown: cashDetails.length })}</p> : null}
    </section>
  );
}

function CashOverview({ cash, storeId, period, t }: { cash: StoreOverviewCash; storeId: string; period: Period; t: Translation }) {
  const session = cash.latestSession;
  const recovery = cash.recovery;
  const reconciliationHref = scopedHref("/os/pos/reconciliation", storeId, { date: session?.businessDate ?? period.endDate });
  return (
    <section className={styles.panel}>
      <SectionHeading title={t("レジ締め・現金回収")}><DetailLink href={reconciliationHref}>{t("日次レジ締めを開く")}</DetailLink></SectionHeading>
      {session ? (
        <div className={styles.cashLedger}>
          <div className={styles.cashDate}><time dateTime={session.businessDate}>{session.businessDate}</time><span>{t(session.status === "closed" ? "締め済み" : "営業中")}</span></div>
          <dl>
            <div><dt>{t("開始金額")}</dt><dd>{formatMoney(session.openingAmount)}</dd></div>
            <div><dt>{t("現金売上（返金後）")}</dt><dd>{formatMoney(session.netCashSales)}</dd></div>
            <div><dt>{t("入金")}</dt><dd>{formatMoney(session.cashIn)}</dd></div>
            <div><dt>{t("出金")}</dt><dd>{formatMoney(session.cashOut)}</dd></div>
            <div><dt>{t("レジ内の予定額")}</dt><dd>{formatMoney(session.expectedAmount)}</dd></div>
            <div><dt>{t("実際の現金")}</dt><dd>{formatMoney(session.countedAmount)}</dd></div>
            <div className={styles.difference} data-variance={Boolean(session.differenceAmount)}><dt>{t("差額")}</dt><dd>{formatMoney(session.differenceAmount)}</dd></div>
          </dl>
        </div>
      ) : <p className={styles.subtle}>{t("この期間のレジ締め記録はありません。")}</p>}
      <div className={styles.recovery}>
        <div className={styles.recoveryTotal}>
          <WalletCards size={20} aria-hidden="true" />
          <div><h4>{t("期間の現金回収・出金")}</h4><strong>{formatMoney(recovery.amount)}</strong> <span>{t("{count}件", { count: recovery.count })}</span></div>
        </div>
        <details className={styles.recordDetails}>
          <summary>{t("回収元・明細を確認")}</summary>
          <dl className={styles.recoveryBreakdown}>
            {Object.entries(recovery.bySource).map(([source, subtotal]) => (
              <div key={source}><dt>{t(recoveryLabels[source as keyof typeof recoveryLabels])}</dt><dd>{formatMoney(subtotal)}</dd></div>
            ))}
          </dl>
          <ul className={styles.rows}>
            {recovery.details.map((row) => <li className={styles.recordRow} key={row.id}>
              <div><strong>{t(recoveryLabels[row.source])}</strong><small data-i18n-ignore>{row.businessDate}{row.reason ? ` · ${row.reason}` : ""}</small></div>
              <b>{formatMoney(row.amount)}</b>
              <DetailLink href={scopedHref("/os/pos/reconciliation", storeId, { date: row.businessDate })}>{t("明細")}</DetailLink>
            </li>)}
          </ul>
          {recovery.count > recovery.details.length ? <p className={styles.subtle}>{t("{total}件のうち{shown}件を表示", { total: recovery.count, shown: recovery.details.length })}</p> : null}
        </details>
      </div>
    </section>
  );
}

function PeriodReview({ sales, storeId, period, channel, view, setView, t }: { sales: StoreOverviewSales; storeId: string; period: Period; channel: Channel; view: ReviewView; setView: (view: ReviewView) => void; t: Translation }) {
  const report = sales.period;
  const salesHref = scopedHref("/os/analytics/sales", storeId, { startDate: period.startDate, endDate: period.endDate });
  const totals = view === "hourly"
    ? report.hourly.map(row => ({ ...row, label: String(row.hour).padStart(2, "0") + ":00" }))
    : view === "daily" ? report.daily.map(row => ({ ...row, label: row.date })) : null;
  const peakCount = totals ? Math.max(1, ...totals.map(row => row.orderCount)) : 1;
  const items = view === "products" || view === "soups" || view === "options" ? report[view] : null;
  const posDetailsUnavailable = items && channel !== "all" && channel !== "pos";
  return (
    <section className={styles.panel}>
      <SectionHeading title={t("期間を振り返る")}><DetailLink href={salesHref}>{t("売上分析を開く")}</DetailLink></SectionHeading>
      <nav className={styles.switcher} aria-label={t("集計の切り替え")}>
        {reviewViews.map(item => <button type="button" key={item.value} aria-pressed={view === item.value} onClick={() => setView(item.value)}>{t(item.label)}</button>)}
      </nav>
      {view === "channels" ? (
        <ul className={styles.rows}>
          {report.channels.map(row => <li className={styles.channelRow} key={`${row.key}:${row.platform}`}>
            <div><strong>{t(platformLabels[row.platform] ?? channelLabels[row.key])}</strong><small>{t("{count}件", { count: row.orderCount })}{row.latestImportedAt ? ` · ${t("最終取込")} ${formatTime(row.latestImportedAt)}` : ""}</small></div>
            <div><b>{formatMoney(row.total)}</b>{row.estimatedDeposit != null ? <small>{t("入金見込み")} {formatMoney(row.estimatedDeposit)}</small> : null}</div>
          </li>)}
        </ul>
      ) : totals ? (
        <ul className={styles.rows}>
          {totals.map((row) => <li className={styles.hourRow} key={row.label}>
            <time>{row.label}</time>
            <div className={styles.hourBar} aria-hidden="true"><span style={{ width: `${row.orderCount / peakCount * 100}%` }} /></div>
            <span>{t("{count}件", { count: row.orderCount })}</span><b>{formatMoney(row.total)}</b>
          </li>)}
        </ul>
      ) : posDetailsUnavailable ? (
        <p className={styles.subtle}>{t("商品・スープ・オプションの明細は、全チャネルまたはPOSを選ぶと確認できます。")}</p>
      ) : items ? (
        <>
          <p className={styles.subtle}>{t(view === "options" ? "POSのオプション選択数を表示します。" : view === "soups" ? "POSで選ばれたスープ別に、杯数と対象商品の実収売上を表示します。" : "POSの商品明細を表示します。")}</p>
          {items.length ? <div className={styles.itemList}>
            {items.map(item => {
              const unit = view === "options" ? "{count}点" : item.isBowl ? "{count}杯" : "{count}点";
              return <details className={styles.recordDetails} key={item.key}>
                <summary>
                  <span>{item.groupName ? <small data-i18n-ignore>{item.groupName}</small> : null}<strong data-i18n-ignore>{item.name}</strong></span>
                  <span>{t(unit, { count: integer.format(item.quantity) })}{view === "soups" && report.bowls > 0 ? <small>{t("全体の{percent}%", { percent: new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 1 }).format(item.quantity / report.bowls * 100) })}</small> : null}</span>
                  <span>{item.total == null ? null : <b>{formatMoney(item.total)}</b>}{item.average == null ? null : <small>{t("平均 {amount}", { amount: formatMoney(item.average) })}</small>}</span>
                </summary>
                <ul className={styles.rows}>
                  {item.details.map((row, index) => <li className={styles.orderRow} key={`${row.businessDate}:${row.orderNo}:${row.orderedAt}:${index}`}>
                    <span data-i18n-ignore>{formatTime(row.orderedAt)} · {row.orderNo || row.pickupCode || "—"}</span>
                    <span>{t(unit, { count: integer.format(row.quantity) })}</span><b>{row.amount == null ? "" : formatMoney(row.amount)}</b>
                  </li>)}
                </ul>
                {item.details.length < item.orderCount ? <p className={styles.subtle}>{t("{total}件のうち{shown}件を表示", { total: item.orderCount, shown: item.details.length })}</p> : null}
              </details>;
            })}
          </div> : null}
        </>
      ) : null}
      {view === "channels" && report.channels.some(row => row.estimatedDeposit !== null) ? <p className={styles.subtle}>{t("デリバリーの入金見込みは手数料を差し引いた参考値です。")}</p> : null}
      {!posDetailsUnavailable && (view === "channels" && !report.channels.length || totals && !totals.length || items && !items.length) ? <p className={styles.subtle}>{t("この条件の売上データはありません。")}</p> : null}
    </section>
  );
}

export function StoreOperationsOverview({ initialSearch }: { initialSearch: string }) {
  const { t } = useOsTranslation();
  const [filters, setFilters] = useState(() => readFilters(initialSearch));
  const [startDraft, setStartDraft] = useState(filters.startDate);
  const [endDraft, setEndDraft] = useState(filters.endDate);
  const [stores, setStores] = useState<OverviewResponse["stores"]>([]);
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [businessDate, setBusinessDate] = useState("");
  const [reviewView, setReviewView] = useState<ReviewView>("channels");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const { storeId, startDate, endDate, channel } = filters;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setData(null);
    const params: Record<string, string> = { channel };
    if (startDate && endDate) Object.assign(params, { startDate, endDate });
    void (async () => {
      try {
        const response = await fetch(scopedHref("/api/os/store-operations-overview", storeId, params), { cache: "no-store", signal: controller.signal });
        if (controller.signal.aborted) return;
        if (!response.ok) {
          if (response.status === 400) setError("今日までの期間を93日以内で指定してください。");
          else if (response.status === 401 || response.status === 403) setError("店舗サマリーを閲覧する権限がありません。");
          else setError("店舗サマリーを読み込めませんでした。");
          return;
        }
        const body: OverviewResponse = await response.json();
        if (controller.signal.aborted) return;
        setStores(body.stores);
        setData(body);
        setBusinessDate(body.period.businessDate);
        setStartDraft(body.period.startDate);
        setEndDraft(body.period.endDate);
        updateAddress({ storeId: body.selectedStoreId, startDate, endDate, channel });
      } catch {
        if (!controller.signal.aborted) setError("店舗サマリーを読み込めませんでした。");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [storeId, startDate, endDate, channel, refresh]);

  const selectedStoreId = data?.selectedStoreId || storeId;
  const today = !startDate;
  const storeName = stores.find(store => store.id === selectedStoreId)?.name;
  const validRange = isDate(startDraft) && isDate(endDraft) && startDraft <= endDraft
    && (!businessDate || endDraft <= businessDate)
    && Date.parse(endDraft) - Date.parse(startDraft) < 93 * 86_400_000;
  const monthlyHref = scopedHref("/os/analytics", selectedStoreId, { view: "monthly", ...(startDate && endDate ? { startDate, endDate } : {}), channel });
  function setScope(changes: Partial<Filters>) {
    const next = { ...filters, storeId: selectedStoreId, ...changes };
    if (next.storeId === storeId && next.startDate === startDate && next.endDate === endDate && next.channel === channel) return;
    setData(null);
    setLoading(true);
    setFilters(next);
  }
  function applyPeriod(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validRange) {
      setError("今日までの期間を93日以内で指定してください。");
      return;
    }
    setError("");
    setScope({ startDate: startDraft, endDate: endDraft });
  }
  return (
    <AnalyticsShell eyebrow="Management Analytics" title={t("経営分析")} sourceLabel={storeName ?? t("店舗サマリー")} workspaceClassName="analytics-workspace">
      <div className={styles.overview} aria-busy={loading}>
        <div className={styles.intro}><h2>{t("店舗サマリー")}</h2><DetailLink href={monthlyHref}>{t("月次経営サマリー")}</DetailLink></div>
        <section className={styles.panel} aria-label={t("集計条件")}>
          <div className={styles.scope}>
            {stores.length > 1 ? (
              <label><span>{t("店舗")}</span><select aria-label={t("店舗")} value={selectedStoreId} disabled={!stores.length} onChange={event => setScope({ storeId: event.target.value })}>
                {stores.map(store => <option key={store.id} value={store.id} data-i18n-ignore>{store.name}</option>)}
              </select></label>
            ) : null}
            <label><span>{t("販売チャネル")}</span><select value={channel} aria-label={t("販売チャネル")} onChange={event => setScope({ channel: event.target.value as Channel })}>
              {storeOperationsChannels.map(key => <option key={key} value={key}>{t(channelLabels[key])}</option>)}
            </select></label>
            <div className={styles.scopeActions}><button type="button" className="secondary-button" onClick={() => setRefresh(value => value + 1)} disabled={loading}><RefreshCw size={15} aria-hidden="true" />{t("更新")}</button></div>
          </div>
          <div className={styles.periodControls}>
            <div className={styles.switcher} role="group" aria-label={t("期間を選択")}>
              <button type="button" aria-pressed={today} onClick={() => setScope({ startDate: "", endDate: "" })}>{t("今日")}</button>
              <button type="button" disabled={!businessDate} aria-pressed={Boolean(businessDate && endDate === businessDate && startDate === sevenDaysThrough(endDate))} onClick={() => setScope({ startDate: sevenDaysThrough(businessDate), endDate: businessDate })}>{t("過去7日")}</button>
            </div>
            <form className={styles.dateForm} onSubmit={applyPeriod}>
              <label><span>{t("開始日")}</span><input type="date" max={endDraft || businessDate || undefined} value={startDraft} onChange={event => setStartDraft(event.target.value)} /></label>
              <label><span>{t("終了日")}</span><input type="date" min={startDraft || undefined} max={businessDate || undefined} value={endDraft} onChange={event => setEndDraft(event.target.value)} /></label>
              <button className="secondary-button" type="submit" disabled={!startDraft || !endDraft || loading}>{t("適用")}</button>
            </form>
          </div>
          {data ? <p className={styles.cutoff}>{t("集計時点")} <time dateTime={data.period.asOf} data-i18n-ignore>{formatTime(data.period.asOf)} JST</time></p> : null}
        </section>
        {loading ? <p className={styles.subtle} role="status">{t("読み込み中")}</p> : null}
        {error ? <p className={styles.error} role="alert">{t(error)}</p> : null}
        {data && !data.available ? <section className={styles.panel}><SectionHeading title={t("この店舗のサマリーは準備中です。")} /><DetailLink href={scopedHref("/os/analytics/sales", selectedStoreId, { startDate: data.period.startDate, endDate: data.period.endDate })}>{t("売上分析を開く")}</DetailLink></section> : null}
        {data?.available ? (
          <>
            {data.warnings.sales ? <p className={styles.error} role="alert">{t(data.warnings.sales)}</p> : null}
            {data.warnings.cash ? <p className={styles.error} role="alert">{t(data.warnings.cash)}</p> : null}
            {data.sales ? <SalesHeadline sales={data.sales} today={today} period={data.period} channel={channel} t={t} /> : null}
            {data.sales || data.cash ? <PendingReview cash={data.cash} sales={data.sales} storeId={selectedStoreId} period={data.period} t={t} /> : null}
            {data.cash ? <CashOverview cash={data.cash} storeId={selectedStoreId} period={data.period} t={t} /> : null}
            {data.sales ? <PeriodReview sales={data.sales} storeId={selectedStoreId} period={data.period} channel={channel} view={reviewView} setView={setReviewView} t={t} /> : null}
          </>
        ) : null}
      </div>
    </AnalyticsShell>
  );
}

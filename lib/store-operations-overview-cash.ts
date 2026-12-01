import { sql } from "./db";
import { getStoreCashBusinessDayState } from "./store-business-hours";

type CashOverviewInput = {
  storeId: string;
  businessHours: unknown;
  startDate: string;
  endDate: string;
  asOf: Date;
};

type CashSession = {
  id: string;
  businessDate: string;
  status: "open" | "closed";
  openedAt: string;
  closedAt: string | null;
  openingAmount: number;
  openingNote: string;
  expectedAmount: number;
  countedAmount: number | null;
  differenceAmount: number | null;
  closingNote: string;
  closeCorrected: boolean;
  previousCounted: number | null;
  previousCountAlreadyUsed: boolean;
  previousCloseCorrectedAfterOpening: boolean;
  netCashSales: number;
};

type CashMovement = {
  id: string;
  sessionId: string;
  businessDate: string;
  recordedAt: string;
  movementType: "cash_in" | "cash_out";
  amount: number;
  reason: string;
};

type Evidence = {
  id: string;
  sessionId: string;
  businessDate: string;
  recordedAt: string;
  reason: string;
};

type RecoverySource = "movement" | "opening" | "closing";
type Recovery = Evidence & { source: RecoverySource; amount: number };
type Review = Evidence & {
  kind: "unclosed" | "opening_difference" | "closing_difference";
  amount: number | null;
};

const detailLimit = 100;
const openingFundsReasons = new Set(["釣銭準備金を補充", "予備金"]);
const withdrawalWords = /^(?:前日売上を回収|(?:前日)?売上(?:を)?回収|現金(?:を)?回収|回収|出金|持って帰った|持ち帰った)(?:した|しました)?$/u;
const withdrawalAmountAfter = /^((?:前日)?売上(?:を)?回収|現金(?:を)?回収|回収|出金)(?:[:：])?([0-9,一二三四五六七八九十百千万〇零]+円)(?:した|しました)?$/u;
const withdrawalAmountBefore = /^([0-9,一二三四五六七八九十百千万〇零]+円)を?((?:前日)?売上(?:を)?回収|現金(?:を)?回収|回収|出金|持って帰った|持ち帰った)(?:した|しました)?$/u;

const kanjiDigits = new Map([..."零一二三四五六七八九"].map((digit, value) => [digit, value]));
const kanjiUnits = new Map([["十", 10], ["百", 100], ["千", 1000]]);

function yenInNote(text: string): number | null {
  const parts = text.replace(/円$/u, "").replaceAll("〇", "零").split("万");
  if (parts.length > 2) return null;
  const amounts = parts.map((part) => {
    if (part === "") return 0;
    if (/^\d+$|^\d{1,3}(?:,\d{3})+$/u.test(part)) return Number(part.replaceAll(",", ""));
    let amount = 0;
    let digit: number | null = null;
    let previousUnit = Infinity;
    for (const character of part) {
      const unit = kanjiUnits.get(character);
      if (unit && unit < previousUnit) {
        amount += (digit ?? 1) * unit;
        digit = null;
        previousUnit = unit;
      } else if (digit === null && kanjiDigits.has(character)) {
        digit = kanjiDigits.get(character) ?? null;
      } else {
        return NaN;
      }
    }
    return amount + (digit ?? 0);
  });
  const value = amounts.length === 2 ? amounts[0] * 10_000 + amounts[1] : amounts[0];
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function readWithdrawalNote(note: string): { specifiedAmount: number | null } | null {
  const normalized = note.normalize("NFKC").replace(/\s+/gu, "").replace(/[。.!！]+$/u, "");
  if (withdrawalWords.test(normalized)) return { specifiedAmount: null };
  const amountText = normalized.match(withdrawalAmountBefore)?.[1] ?? normalized.match(withdrawalAmountAfter)?.[2];
  const amount = amountText ? yenInNote(amountText) : null;
  return amount === null ? null : { specifiedAmount: amount };
}

const newestFirst = (a: Evidence, b: Evidence) => b.recordedAt.localeCompare(a.recordedAt) || b.id.localeCompare(a.id);

function summarizeStoreOverviewCash(
  sessions: CashSession[],
  movements: CashMovement[],
  input: Pick<CashOverviewInput, "startDate" | "endDate">,
  businessState: ReturnType<typeof getStoreCashBusinessDayState>,
) {
  const inPeriod = (day: string) => day >= input.startDate && day <= input.endDate;
  const latest = sessions.find((session) => inPeriod(session.businessDate));
  const sessionMovements = new Map<string, CashMovement[]>();
  for (const movement of movements) {
    const registered = sessionMovements.get(movement.sessionId) ?? [];
    registered.push(movement);
    sessionMovements.set(movement.sessionId, registered);
  }

  const latestMovements = latest ? sessionMovements.get(latest.id) ?? [] : [];
  const cashIn = latestMovements.reduce((sum, movement) => sum + (movement.movementType === "cash_in" ? movement.amount : 0), 0);
  const cashOut = latestMovements.reduce((sum, movement) => sum + (movement.movementType === "cash_out" ? movement.amount : 0), 0);
  const latestSession = latest ? {
    id: latest.id,
    businessDate: latest.businessDate,
    status: latest.status,
    openingAmount: latest.openingAmount,
    netCashSales: latest.netCashSales,
    cashIn,
    cashOut,
    expectedAmount: latest.status === "closed" ? latest.expectedAmount : latest.openingAmount + latest.netCashSales + cashIn - cashOut,
    countedAmount: latest.countedAmount,
    differenceAmount: latest.differenceAmount,
  } : null;

  const recoveries: Recovery[] = movements.filter((movement) => inPeriod(movement.businessDate) &&
    movement.movementType === "cash_out" && movement.amount > 0).map((movement) => ({
    id: movement.id, sessionId: movement.sessionId, businessDate: movement.businessDate,
    recordedAt: movement.recordedAt, reason: movement.reason, amount: movement.amount, source: "movement",
  }));
  const review: Review[] = [];

  for (const session of sessions) {
    const base = { sessionId: session.id, businessDate: session.businessDate };
    const manualOut = sessionMovements.get(session.id)?.filter((movement) => movement.movementType === "cash_out") ?? [];
    const addDifference = (
      source: "opening" | "closing",
      amount: number | null,
      recordedAt: string,
      reason: string,
      usable: boolean,
      requiresAmountInNote: boolean,
    ) => {
      const note = readWithdrawalNote(reason);
      const evidence = { ...base, id: `${session.id}:${source}`, reason, recordedAt };
      // A matching formal withdrawal makes a memo-derived amount ambiguous.
      // Keep the formal ledger entry and surface the residual for review.
      if (usable && amount !== null && amount > 0 && note
        && (note.specifiedAmount === amount || (!requiresAmountInNote && note.specifiedAmount === null))
        && !manualOut.some((movement) => movement.amount === amount)) {
        recoveries.push({ ...evidence, source, amount });
      } else {
        review.push({ ...evidence, kind: source === "opening" ? "opening_difference" : "closing_difference",
          amount: amount === null ? null : -amount });
      }
    };

    const registerShouldBeClosed = session.businessDate < businessState.businessDate ||
      businessState.status === "after_close" || businessState.status === "closed_day";
    if (session.status === "open" && registerShouldBeClosed) {
      review.push({ ...base, id: `${session.id}:unclosed`, kind: "unclosed", recordedAt: session.openedAt, amount: null, reason: "" });
    }
    if (!inPeriod(session.businessDate)) continue;

    const openingDecrease = session.previousCounted === null ? null : session.previousCounted - session.openingAmount;
    const openingReason = session.openingNote.trim();
    const acknowledgedOpeningAdjustment = openingReason === "両替のため現金を調整" ||
      (openingDecrease !== null && openingDecrease < 0 && openingFundsReasons.has(openingReason));
    if ((openingDecrease !== null && openingDecrease !== 0 && !acknowledgedOpeningAdjustment) ||
        ((openingDecrease === null || session.previousCloseCorrectedAfterOpening) && readWithdrawalNote(session.openingNote))) {
      addDifference("opening", openingDecrease, session.openedAt, session.openingNote, !session.previousCountAlreadyUsed,
        session.previousCloseCorrectedAfterOpening);
    }
    if (session.status === "closed" && session.closedAt) {
      const closingDecrease = session.countedAmount === null ? null : session.expectedAmount - session.countedAmount;
      if (closingDecrease !== 0 || (session.differenceAmount !== null && session.differenceAmount !== 0)
        || (session.closeCorrected && readWithdrawalNote(session.closingNote))) {
        addDifference("closing", closingDecrease, session.closedAt, session.closingNote,
          session.differenceAmount === null || closingDecrease === -session.differenceAmount, session.closeCorrected);
      }
    }
  }

  const bySource = { movement: 0, opening: 0, closing: 0 };
  for (const entry of recoveries) bySource[entry.source] += entry.amount;
  return {
    latestSession,
    recovery: {
      amount: bySource.movement + bySource.opening + bySource.closing,
      count: recoveries.length,
      bySource,
      details: recoveries.sort(newestFirst).slice(0, detailLimit),
    },
    review: { count: review.length, details: review.sort(newestFirst).slice(0, detailLimit) },
  };
}

export type StoreOverviewCash = ReturnType<typeof summarizeStoreOverviewCash>;

export async function readStoreOverviewCash(input: CashOverviewInput): Promise<StoreOverviewCash> {
  const { storeId, startDate, endDate, asOf, businessHours } = input;
  const businessState = getStoreCashBusinessDayState(businessHours, asOf);
  const cutoff = asOf.toISOString();
  const includeOverdueOpen = endDate === businessState.businessDate;
  const [sessions, movements] = await sql.transaction([
    sql`with selected as materialized (
      select s.*
      from pos_cash_sessions s
      where s.store_id=${storeId}::uuid and s.opened_at<=${cutoff}::timestamptz
        and (s.business_date between ${startDate}::date and ${endDate}::date
          or (${includeOverdueOpen}::boolean and s.status='open' and s.business_date<=${endDate}::date))
    ), latest as (
      select id from selected where business_date between ${startDate}::date and ${endDate}::date
      order by business_date desc, opened_at desc, id desc limit 1
    )
    select s.id::text, s.business_date::text as "businessDate",
      case when s.closed_at>${cutoff}::timestamptz then 'open' else s.status end as status,
      to_char(s.opened_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "openedAt",
      case when s.closed_at<=${cutoff}::timestamptz
        then to_char(s.closed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end as "closedAt",
      s.opening_amount as "openingAmount", s.opening_note as "openingNote", s.expected_cash_amount as "expectedAmount",
      case when s.closed_at<=${cutoff}::timestamptz then s.counted_cash_amount end as "countedAmount",
      case when s.closed_at<=${cutoff}::timestamptz then s.difference_amount end as "differenceAmount",
      s.closing_note as "closingNote",
      exists(select 1 from pos_cash_session_corrections correction where correction.session_id=s.id
        and correction.created_at<=${cutoff}::timestamptz) as "closeCorrected",
      previous.counted_cash_amount as "previousCounted",
      exists(select 1 from pos_cash_session_corrections correction where correction.session_id=previous.id
        and correction.created_at>s.opened_at and correction.created_at<=${cutoff}::timestamptz) as "previousCloseCorrectedAfterOpening",
      exists(select 1 from pos_cash_sessions intervening where intervening.store_id=s.store_id
        and intervening.business_date between previous.business_date and s.business_date
        and (intervening.opened_at, intervening.id) < (s.opened_at, s.id)
        and intervening.opened_at>=previous.closed_at) as "previousCountAlreadyUsed",
      case when s.id=(select id from latest) then coalesce((
        select sum(o.amount) from store_customer_orders o where o.pos_cash_session_id=s.id and o.store_id=s.store_id
          and o.created_at<=${cutoff}::timestamptz
          and o.order_source in ('store_pos','table_qr') and o.payment_status in ('paid','partial_refunded')
          and o.payment_provider='cash' and o.status<>'cancelled'),0)::integer else 0 end as "netCashSales"
    from selected s
    left join lateral (
      select prior.id, prior.business_date, prior.counted_cash_amount, prior.closed_at
      from pos_cash_sessions prior
      where prior.store_id=s.store_id and prior.id<>s.id and prior.status='closed' and prior.business_date<=s.business_date
        and prior.counted_cash_amount is not null and prior.closed_at<=s.opened_at
      order by prior.closed_at desc, prior.id desc limit 1
    ) previous on true
    order by s.business_date desc, s.opened_at desc, s.id desc`,
    sql`select m.id::text, m.session_id::text as "sessionId", s.business_date::text as "businessDate",
      to_char(m.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "recordedAt",
      m.movement_type as "movementType", m.amount, m.reason
    from pos_cash_sessions s
    join pos_cash_movements m on m.session_id=s.id and m.store_id=s.store_id
    where s.store_id=${storeId}::uuid and s.business_date between ${startDate}::date and ${endDate}::date
      and m.created_at<=${cutoff}::timestamptz and m.movement_type in ('cash_in','cash_out')`,
  ], { readOnly: true, isolationLevel: "RepeatableRead" });
  return summarizeStoreOverviewCash(sessions as CashSession[], movements as CashMovement[], input, businessState);
}

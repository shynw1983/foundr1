"use client";

import { BadgePercent, CalendarDays, Home, Loader2, LogOut, RefreshCw, Settings, ShoppingBag } from "lucide-react";
import { useMemberHistory } from "../../../components/member/useMemberHistory";
import { MemberAccountMenu } from "../../../components/member/MemberAccountMenu";
import { MemberAuthPanel } from "../../../components/member/MemberAuthPanel";
import { MemberLanguageSwitcher, useMemberLanguage } from "../../../components/member/MemberLanguageProvider";
import { MemberSignOutButton, useMemberSession } from "../../../components/member/MemberSessionProvider";
import { localizedMemberStoreName } from "../../../components/member/memberDisplayLocalization";
import { memberText } from "../../../components/member/memberTranslations";

type MemberProfile = {
  memberNumber: string;
  displayName: string;
  email: string;
  preferredLanguage?: string;
};

type PointHistory = {
  id: string;
  brandName: string;
  storeName: string;
  movementType: string;
  points: number;
  eligibleAmount: number;
  createdAt: string;
};

type MemberPointsResponse = {
  configured?: boolean;
  authenticated?: boolean;
  member?: MemberProfile | null;
  pointHistory?: PointHistory[];
  error?: string;
};

function formatYen(value: number) {
  return `¥${Math.round(value || 0).toLocaleString("ja-JP")}`;
}

function formatDate(value: string, noExpiryLabel = "期限なし") {
  if (!value) return noExpiryLabel;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return noExpiryLabel;
  return new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function movementLabel(value: string, text: typeof memberText[keyof typeof memberText]) {
  if (value === "earn") return text.movementEarn;
  if (value === "redeem_return") return text.movementReturn;
  if (value === "refund_reversal" || value === "item_refund_reversal") return text.movementReversal;
  if (value === "redeem") return text.movementRedeem;
  return value || "-";
}

function getAccountDisplayName(member?: MemberProfile | null, user?: { displayName?: string; email?: string } | null, fallback = "会員") {
  return member?.displayName?.trim() || user?.displayName || user?.email || fallback;
}

export default function MemberPointsPage() {
  const { language } = useMemberLanguage();
  const text = memberText[language];
  const { isLoaded, isSignedIn, user } = useMemberSession();
  const {
    data: result, hasResult, loading, message, periodRange, fromDate, toDate,
    setFromDate, setToDate, changePeriodRange, clearFilter, load
  } = useMemberHistory<MemberPointsResponse>("pointHistory");
  const data = result ?? {};

  return (
    <main className="member-portal-page">
      <header className="member-portal-topbar">
        <a className="member-portal-brand" href="/member" aria-label="Foundr1 Members">
          <span><img src="/icons/foundr1-member-512.png" alt="Foundr1" /></span>
          <strong>Members</strong>
        </a>
        <div className="member-topbar-actions">
          <MemberLanguageSwitcher />
        {isSignedIn ? (
          <MemberAccountMenu
            label={text.memberMenu}
            signedInLabel={text.signedIn}
            displayName={getAccountDisplayName(data.member, user, text.member)}
            detail={data.member?.memberNumber || user?.email || text.signedIn}
            memberNumberLabel={text.memberNumber}
            memberNumber={data.member?.memberNumber}
          >
              <a className="member-account-menu-item" href="/member">
                <Home size={16} />
                {text.backToCard}
              </a>
              <a className="member-account-menu-item" href="/member/settings">
                <Settings size={16} />
                {text.editMemberInfo}
              </a>
              <a className="member-account-menu-item" href="/member/orders">
                <ShoppingBag size={16} />
                {text.ordersAndReceipts}
              </a>
              <MemberSignOutButton className="member-account-menu-item">
                <LogOut size={16} />
                {text.signOut}
              </MemberSignOutButton>
          </MemberAccountMenu>
        ) : null}
        </div>
      </header>

      <section className="member-portal-hero member-orders-hero">
        <div>
          <p className="eyebrow">{text.pointHistory}</p>
          <h1>{text.pointHistory}</h1>
          <span>{text.pointsCouponsNumber}</span>
        </div>
        {isLoaded && isSignedIn ? (
          <div className="member-history-hero-controls">
            <label className="member-history-period-select">
              <CalendarDays size={16} />
              <select value={periodRange} onChange={(event) => changePeriodRange(event.target.value)} aria-label={text.pointHistoryPeriod}>
                <option value="latest">{text.pointHistoryLatest}</option>
                <option value="30d">{text.pointHistoryLast30Days}</option>
                <option value="90d">{text.pointHistoryLast90Days}</option>
                <option value="1y">{text.pointHistoryLastYear}</option>
                <option value="custom">{text.pointHistoryCustom}</option>
              </select>
            </label>
            <button className="secondary-button" type="button" onClick={() => void load()} disabled={loading}>
              {loading ? <Loader2 size={16} /> : <RefreshCw size={16} />}
              {text.refresh}
            </button>
          </div>
        ) : null}
      </section>

      {isLoaded && !isSignedIn ? (
        <MemberAuthPanel
          title={text.pointHistory}
          afterAuthUrl="/member/points"
        />
      ) : null}

      {isLoaded && isSignedIn ? (
        <>
          {message ? <p className="member-orders-message">{message}</p> : null}
          <section className="member-orders-shell">
            {periodRange === "custom" ? (
              <article className="member-portal-panel">
                <div className="member-settings-grid">
                  <label>
                    <span>{text.pointHistoryStartDate}</span>
                    <input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} />
                  </label>
                  <label>
                    <span>{text.pointHistoryEndDate}</span>
                    <input type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} />
                  </label>
                  <div className="member-portal-toolbar member-settings-field-wide">
                    <button className="secondary-button" type="button" onClick={() => void load()} disabled={loading}>
                      {loading ? <Loader2 size={16} /> : <CalendarDays size={16} />}
                      {text.applyFilter}
                    </button>
                    <button className="secondary-button" type="button" onClick={clearFilter} disabled={loading}>
                      {text.clearFilter}
                    </button>
                  </div>
                </div>
              </article>
            ) : null}
            {loading && !hasResult ? (
              <section className="member-portal-login-panel">
                <Loader2 size={32} />
                <h2>{text.pointHistory}</h2>
                <p>{text.pleaseWait}</p>
              </section>
            ) : hasResult ? (
              <article className="member-portal-panel">
                <div className="member-portal-panel-title">
                  <BadgePercent size={18} />
                  <h3>{text.pointHistory}</h3>
                </div>
                <div className="member-portal-list">
                  {data.pointHistory?.length ? data.pointHistory.map((entry) => (
                    <div key={entry.id} className="member-portal-list-row">
                      <div>
                        <strong>{movementLabel(entry.movementType, text)} / {localizedMemberStoreName(entry.storeName, language) || entry.brandName || "-"}</strong>
                        <span>{formatDate(entry.createdAt, text.dateNoExpiry)} / {formatYen(entry.eligibleAmount)}</span>
                      </div>
                      <b className={entry.points < 0 ? "is-negative" : ""}>{entry.points.toLocaleString("ja-JP")} pt</b>
                    </div>
                  )) : <p>{text.noPointHistory}</p>}
                </div>
              </article>
            ) : null}
          </section>
        </>
      ) : null}
    </main>
  );
}

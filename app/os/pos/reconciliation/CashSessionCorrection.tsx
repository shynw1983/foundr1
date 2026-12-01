"use client";

import { useRef, useState, type FormEvent } from "react";
import { useOsTranslation } from "../../components/OsTranslationProvider";
import styles from "./cash-session-correction.module.css";

export type CashSessionCorrectionRecord = {
  id: string;
  sessionId: string;
  previousCountedCashAmount: number | null;
  countedCashAmount: number;
  reason: string;
  createdByName: string;
  createdAt: string;
};

export type CashSessionCorrectionInput = {
  sessionId: string;
  countedCashAmount: number;
  previousCountedCashAmount: number | null;
  reason: string;
};

type Props = {
  session: { id: string; businessDate: string; status: string; countedCashAmount: number | null };
  allowed: boolean;
  busy: boolean;
  records: CashSessionCorrectionRecord[];
  onSave: (input: CashSessionCorrectionInput) => Promise<void>;
};

const yen = new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY", maximumFractionDigits: 0 });
const dateTime = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
});
const amountLabel = (value: number | null) => value === null ? "—" : yen.format(value);

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : dateTime.format(date);
}

export function CashSessionCorrection({ session, allowed, busy, records, onSave }: Props) {
  const { t } = useOsTranslation();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const canEdit = allowed && session.status === "closed";
  const nextAmount = Number(amount);
  const valid = /^\d+$/.test(amount) && Number.isSafeInteger(nextAmount) && nextAmount >= 0 && nextAmount <= 99_999_999
    && nextAmount !== session.countedCashAmount && Boolean(reason.trim());

  function startEditing() {
    setAmount(session.countedCashAmount === null ? "" : String(session.countedCashAmount));
    setReason("");
    setError("");
    setOpen(true);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || !canEdit || busy || submitting.current) return;
    if (!window.confirm(t("{date} の点検金額を {before} から {after} に訂正しますか？", {
      date: session.businessDate, before: amountLabel(session.countedCashAmount), after: amountLabel(nextAmount)
    }))) return;
    submitting.current = true;
    setError("");
    try {
      await onSave({
        sessionId: session.id,
        countedCashAmount: nextAmount,
        previousCountedCashAmount: session.countedCashAmount,
        reason: reason.trim()
      });
      setOpen(false);
      setAmount("");
      setReason("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "点検金額の訂正を保存できませんでした。");
    } finally {
      submitting.current = false;
    }
  }

  if (!canEdit && records.length === 0) return null;
  return (
    <section className={styles.correction} aria-label={t("点検金額の訂正")}>
      {canEdit && !open ? (
        <button className="text-button" type="button" disabled={busy} onClick={startEditing}>
          {t("点検金額を訂正")}
        </button>
      ) : null}
      {canEdit && open ? (
        <form className={styles.form} onSubmit={save}>
          <p>{t("訂正前の点検金額")} <strong data-i18n-ignore>{amountLabel(session.countedCashAmount)}</strong></p>
          <div className={styles.fields}>
            <label>
              <span>{t("訂正後の点検金額（円）")}</span>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                required
                autoFocus
                value={amount}
                disabled={busy}
                onChange={event => setAmount(event.target.value)}
              />
            </label>
            <label>
              <span>{t("訂正理由")}</span>
              <input
                type="text"
                required
                maxLength={500}
                value={reason}
                disabled={busy}
                placeholder={t("例：点検金額の入力間違い")}
                onChange={event => setReason(event.target.value)}
              />
            </label>
          </div>
          <p className={styles.hint}>{t("合計金額を訂正し、変更前後の金額・理由・担当者を履歴に残します。")}</p>
          {error ? <p className={styles.error} role="alert">{t(error)}</p> : null}
          <div className={styles.actions}>
            <button className="primary-button" type="submit" disabled={!valid || busy}>
              {t(busy ? "保存中..." : "訂正を保存")}
            </button>
            <button className="secondary-button" type="button" disabled={busy} onClick={() => setOpen(false)}>
              {t("閉じる")}
            </button>
          </div>
        </form>
      ) : null}
      {records.length ? (
        <details className={styles.history}>
          <summary>{t("訂正履歴（{count}件）", { count: records.length })}</summary>
          <ul>
            {records.map(record => (
              <li key={record.id}>
                <div className={styles.historyHeading}>
                  <strong data-i18n-ignore>{amountLabel(record.previousCountedCashAmount)} → {amountLabel(record.countedCashAmount)}</strong>
                  <time dateTime={record.createdAt} data-i18n-ignore>{formatDate(record.createdAt)}</time>
                </div>
                <p data-i18n-ignore>{record.reason}</p>
                <small>{t("訂正者")} <span data-i18n-ignore>{record.createdByName || "—"}</span></small>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

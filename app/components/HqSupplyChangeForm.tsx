"use client";

import { useRef, useState, type FormEvent } from "react";
import {
  supplyAccountedQuantity, supplyChangeReasonLimit, supplyPlanBatchLimit, supplyRemainingPlans, supplyRemainingQuantity,
  type SupplyChangeLine, type SupplyChangeMode, type SupplyChangeOrderStatus, type SupplyChangePayload, type SupplyPlanBatch,
} from "../../lib/hq-supply-order-changes";
import { supplyOrderMaxQuantity } from "../../lib/store-supply-order-policy";
import { useOsTranslation } from "../os/components/OsTranslationProvider";
import styles from "./HqSupplyChangeForm.module.css";

export const hqSupplyChangeCopy: Record<string, [string, string]> = {
  "変更を依頼する": ["申请变更", "申請變更"],
  "電話で確認した変更を登録": ["登记电话确认的变更", "登記電話確認的變更"],
  "変更内容": ["变更内容", "變更內容"],
  "数量・予定を変更": ["修改数量或时间", "修改數量或時間"],
  "未引渡・未発送分を取り消す": ["取消尚未交付或发货的数量", "取消尚未交付或發貨的數量"],
  "残りを新しい発注に切り替える": ["将剩余部分换成新单", "將剩餘部分換成新單"],
  "変更理由": ["变更原因", "變更原因"],
  "変更理由（任意）": ["变更原因（选填）", "變更原因（選填）"],
  "引渡・発送済み（未確認分を含む）": ["已交付或发货（含待确认）", "已交付或發貨（含待確認）"],
  "変更後の残数": ["变更后待交数量", "變更後待交數量"],
  "変更後の合計": ["变更后合计", "變更後合計"],
  "受取・納品予定日時（日本時間・任意）": ["自提或送达时间（日本时间，可选）", "自取或送達時間（日本時間，選填）"],
  "予定数量": ["计划数量", "計劃數量"],
  "この予定を削除": ["删除此安排", "刪除此安排"],
  "予定を追加": ["添加一批", "新增一批"],
  "変更を確定する": ["确认变更", "確認變更"],
  "依頼を送信する": ["提交申请", "提交申請"],
  "発注を確認し直してから入力してください。": ["请重新查看订单后再填写。", "請重新查看訂單後再填寫。"],
  "数量・予定日時・変更理由を確認してください。": ["请检查数量、时间和变更原因。", "請檢查數量、時間和變更原因。"],
  "数量・予定日時を確認してください。": ["请检查数量和时间。", "請檢查數量和時間。"],
  "下書きを閉じる": ["关闭表单", "關閉表單"],
  "確認済みの受注内容は本部の承認後に更新されます。": ["总部批准后更新接单内容。", "總部批准後更新接單內容。"],
  "引渡・発送済みの記録と請求根拠は元の発注に残ります。": ["已交付或发货的记录和请款依据保留在原单。", "已交付或發貨的紀錄和請款依據保留在原單。"],
};

type Line = Parameters<typeof supplyRemainingQuantity>[0] & { id: string; name: string; unit: string; planBatches?: SupplyPlanBatch[] };
type Order = {
  id: string;
  status: string;
  revision?: number;
  replacesOrderId?: string | null;
  preferredAt?: string | null;
  scheduledAt?: string | null;
  items: Line[];
};
type BatchDraft = { id: string; scheduledAt: string; quantity: string };
type LineDraft = { itemId: string; accountedQuantity: number; batches: BatchDraft[] };

function startDraft(order: Order): LineDraft[] {
  return order.items.map(item => {
    const batches = supplyRemainingPlans(item, order);
    return {
      itemId: item.id, accountedQuantity: supplyAccountedQuantity(item),
      batches: batches.map(batch => ({ id: crypto.randomUUID(), quantity: String(batch.quantity), scheduledAt: batch.scheduledAt ?? "" })),
    };
  });
}

export function HqSupplyChangeForm({ order, role, t, disabled = false, onSubmit }: {
  order: Order;
  role: "store" | "headquarters";
  t: (key: string) => string;
  disabled?: boolean;
  onSubmit: (payload: SupplyChangePayload) => Promise<boolean>;
}) {
  const { language } = useOsTranslation();
  const tr = (key: string) => language === "ja" ? t(key) : hqSupplyChangeCopy[key]?.[language === "zh-Hant" ? 1 : 0] ?? t(key);
  const [draft, setDraft] = useState<LineDraft[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<SupplyChangeOrderStatus>("requested");
  const [mode, setMode] = useState<SupplyChangeMode>("amend");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const requestId = useRef<string | undefined>(undefined);
  const pending = useRef(false);
  const busy = disabled || submitting;
  const reasonRequired = role === "store";

  function edit() {
    requestId.current = undefined;
    setError("");
  }

  function updateBatches(itemId: string, update: (batches: BatchDraft[]) => BatchDraft[]) {
    edit();
    setDraft(current => current?.map(line => line.itemId === itemId ? { ...line, batches: update(line.batches) } : line) ?? null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || busy || pending.current) return;
    if (revision !== (order.revision ?? 0) || status !== order.status || draft.some(line => {
      const item = order.items.find(item => item.id === line.itemId);
      return !item || line.accountedQuantity !== supplyAccountedQuantity(item);
    })) {
      setError("発注を確認し直してから入力してください。");
      return;
    }
    const items: SupplyChangeLine[] = draft.map(({ itemId, accountedQuantity, batches }) => ({
      itemId, accountedQuantity, batches: mode === "cancel" ? [] : batches.map(batch => ({
        scheduledAt: batch.scheduledAt || null, quantity: Number(batch.quantity),
      })),
    }));
    const invalid = items.some(({ batches, accountedQuantity }) =>
      batches.length > supplyPlanBatchLimit || batches.some(({ quantity }) => !Number.isInteger(quantity) || quantity < 1 || quantity > supplyOrderMaxQuantity) ||
      batches.reduce((sum, batch) => sum + batch.quantity, mode === "replace" ? 0 : accountedQuantity) > supplyOrderMaxQuantity);
    if (invalid || (reasonRequired && !reason.trim()) || (mode !== "cancel" && items.every(line => line.batches.length === 0))) {
      setError(reasonRequired ? "数量・予定日時・変更理由を確認してください。" : "数量・予定日時を確認してください。");
      return;
    }
    requestId.current ??= crypto.randomUUID();
    pending.current = true;
    setSubmitting(true);
    try {
      if (await onSubmit({ orderId: order.id, requestId: requestId.current, mode, reason: reason.trim(), expectedRevision: revision,
        expectedStatus: status, items })) {
        setDraft(null);
      }
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  }

  if (!draft) return <button type="button" className="secondary-button" disabled={busy} onClick={() => {
    if (order.status !== "requested" && order.status !== "accepted") return;
    edit();
    setMode("amend");
    setReason("");
    setRevision(order.revision ?? 0);
    setStatus(order.status);
    setDraft(startDraft(order));
  }}>{tr(role === "store" ? "変更を依頼する" : "電話で確認した変更を登録")}</button>;

  return <form className={styles.form} onSubmit={submit}>
    <label>{tr("変更内容")}
      <select value={mode} disabled={busy} onChange={event => { edit(); setMode(event.target.value as SupplyChangeMode); }}>
        <option value="amend">{tr("数量・予定を変更")}</option>
        <option value="cancel">{tr("未引渡・未発送分を取り消す")}</option>
        <option value="replace">{tr("残りを新しい発注に切り替える")}</option>
      </select>
    </label>
    {draft.map(line => {
      const item = order.items.find(item => item.id === line.itemId);
      if (!item) return null;
      const remaining = mode === "cancel" ? 0 : line.batches.reduce((total, batch) => total + (Number(batch.quantity) || 0), 0);
      return <fieldset className={styles.line} key={line.itemId} disabled={busy}>
        <legend>{item.name}</legend>
        <p className={styles.summary}>{tr("引渡・発送済み（未確認分を含む）")} {line.accountedQuantity} {item.unit} · {tr("変更後の残数")} {remaining} {item.unit} · {tr("変更後の合計")} {line.accountedQuantity + remaining} {item.unit}</p>
        {mode !== "cancel" && <>
          {line.batches.map(batch => <div className={styles.batch} key={batch.id}>
            <label>{tr("受取・納品予定日時（日本時間・任意）")}
              <input type="datetime-local" value={batch.scheduledAt} onChange={event => {
                const scheduledAt = event.target.value;
                updateBatches(line.itemId, batches => batches.map(row => row.id === batch.id ? { ...row, scheduledAt } : row));
              }} />
            </label>
            <label>{tr("予定数量")}
              <input type="number" min={1} max={supplyOrderMaxQuantity} step={1} required value={batch.quantity} onChange={event => {
                const quantity = event.target.value;
                updateBatches(line.itemId, batches => batches.map(row => row.id === batch.id ? { ...row, quantity } : row));
              }} />
            </label>
            <button type="button" className="secondary-button" onClick={() => updateBatches(line.itemId, batches => batches.filter(row => row.id !== batch.id))}>{tr("この予定を削除")}</button>
          </div>)}
          <button type="button" className="secondary-button" disabled={line.batches.length >= supplyPlanBatchLimit}
            onClick={() => updateBatches(line.itemId, batches => [...batches, { id: crypto.randomUUID(), scheduledAt: "", quantity: "1" }])}>{tr("予定を追加")}</button>
        </>}
      </fieldset>;
    })}
    <label>{tr(reasonRequired ? "変更理由" : "変更理由（任意）")}
      <textarea maxLength={supplyChangeReasonLimit} rows={2} required={reasonRequired} disabled={busy} value={reason} onChange={event => { edit(); setReason(event.target.value); }} />
    </label>
    {role === "store" && <small>{tr("確認済みの受注内容は本部の承認後に更新されます。")}</small>}
    {mode !== "amend" && <small>{tr("引渡・発送済みの記録と請求根拠は元の発注に残ります。")}</small>}
    {error && <p role="alert">{tr(error)}</p>}
    <div className={styles.actions}>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => setDraft(null)}>{tr("下書きを閉じる")}</button>
      <button type="submit" className="primary-button" disabled={busy}>{tr(role === "store" ? "依頼を送信する" : "変更を確定する")}</button>
    </div>
  </form>;
}

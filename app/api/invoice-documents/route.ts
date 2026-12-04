import { createHash, randomUUID } from "node:crypto";
import { del, get, put } from "@vercel/blob";
import sharp from "sharp";
import { requireOsSession, getSessionStoreScope } from "../../../lib/api-auth";
import { sql } from "../../../lib/db";
import { roleHasPermission } from "../../../lib/role-permissions";
import { assertStoreInventorySameOrigin } from "../../../lib/store-inventory-access";
import { canOrderStoreSupply } from "../../../lib/store-supply-order-policy";
import { listHqSupplyStores } from "../../../lib/hq-supply-orders-data";
import {
  emptyInvoiceProfile,
  japanDay,
  newInvoiceDraft,
  readInvoiceProfile,
  validInvoiceDraft,
  type BillingSource,
  type InvoiceDraft,
} from "../../../lib/invoice-document";

import {
  defaultInvoiceLogo,
  isSystemInvoiceLogo,
  maamaaInvoiceLogo,
  readSystemInvoiceLogo,
} from "../../../lib/invoice-system-logos";

export const dynamic = "force-dynamic";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
class InvoiceError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const deny = () => new InvoiceError(403, "この請求情報を操作する権限がありません。");
async function access(req: Request) {
  const p = new URL(req.url).searchParams;
  const settings = p.get("settings") === "1";
  const session = await requireOsSession();
  if (!session) throw new InvoiceError(401, "ログインしてください。");
  const hq = p.get("scope") === "hq",
    storeId = p.get("storeId")?.toLowerCase() || null;
  if ((!hq && p.get("scope") !== "store") || (storeId && !uuid.test(storeId)))
    throw new InvoiceError(400, "入力内容を確認してください。");
  if (!canOrderStoreSupply(session.role) || (hq && !["owner", "manager"].includes(session.role))) throw deny();
  const recipient = p.get("recipient") === "1";
  if (recipient && (req.method !== "GET" || settings || hq || !storeId)) throw deny();
  const permission = settings
    ? hq
      ? "module.settings"
      : "module.storeSettings"
    : hq
      ? "module.hq_supply_orders"
      : "module.orders";
  if (!(await roleHasPermission(session.role, permission, { fresh: true }))) throw deny();
  if (!settings && !recipient && !(await roleHasPermission(session.role, "invoices.issue", { fresh: true })))
    throw deny();
  const scope = await getSessionStoreScope(session);
  const stores = await listHqSupplyStores(scope);
  if ((storeId && !stores.some((s) => s.id === storeId)) || (!storeId && !settings)) throw deny();
  const key = hq ? "hq" : storeId;
  const canEdit = settings && (await roleHasPermission(session.role, "invoices.manageIssuer", { fresh: true }));
  if (settings && !canEdit) throw deny();
  return { p, session, recipient, settings, hq, storeId, key, stores, canEdit };
}
function documentView(row: Record<string, any>) {
  return {
    id: row.id,
    number:
      "F1-" + row.document.issued.slice(0, 7).replace("-", "") + "-" + String(row.serial_no).padStart(6, "0"),
    profile: row.issuer_snapshot,
    draft: row.document,
    hasSeal: !!row.seal_path,
    hasLogo: !!row.logo_path,
    systemLogo: isSystemInvoiceLogo(row.logo_path),
  };
}
async function read(req: Request) {
  const a = await access(req);
  if (!a.key) return reply({ stores: a.stores, canEdit: a.canEdit });
  if (a.p.get("example") === "1") {
    if (a.recipient || a.settings) throw deny();
    const logo = await defaultInvoiceLogo(a.key);
    const name = logo === maamaaInvoiceLogo ? "maamaa" : "foundr1";
    return new Response(null, {
      status: 307,
      headers: { Location: "/templates/" + name + "-invoice-example.pdf", "Cache-Control": "private, no-store" },
    });
  }
  const sourceId = a.p.get("sourceId");
  if (sourceId) {
    if (a.settings || (!a.hq && !a.recipient) || !uuid.test(sourceId)) throw deny();
    const [already] =
      await sql`select * from issued_customer_invoices where supply_invoice_id=${sourceId}::uuid and store_id=${a.storeId}::uuid and issuer_key='hq'`;
    return reply(already ? documentView(already) : null);
  }
  const docId = a.p.get("documentId");
  if (a.recipient && !docId) throw deny();
  const issuerKey = a.recipient ? "hq" : a.key;
  const asset = a.p.get("asset");
  if (asset && asset !== "seal" && asset !== "logo") throw new InvoiceError(400, "入力内容を確認してください。");
  let assetPath: string | null = null;
  if (docId) {
    if (a.settings || !uuid.test(docId)) throw deny();
    const [row] =
      await sql`select * from issued_customer_invoices where id=${docId}::uuid and issuer_key=${issuerKey} and store_id=${a.storeId}::uuid
      and (not ${a.recipient}::boolean or supply_invoice_id is not null)`;
    if (!row) throw new InvoiceError(404, "請求書が見つかりません。");
    if (!asset) return reply(documentView(row));
    assetPath = asset === "logo" ? row.logo_path : row.seal_path;
  } else {
    const [profile] =
      await sql`select details, revision, seal_path, logo_path from invoice_issuer_profiles where issuer_key=${a.key}`;
    const defaultLogoUrl = asset === "seal" ? null : await defaultInvoiceLogo(a.key);
    if (!asset) {
      const details = { ...emptyInvoiceProfile, brandName: a.hq ? "Foundr1" : "", ...profile?.details };
      if (!profile && !a.hq) {
        const [master] =
          await sql`select s.name as "storeName", coalesce((select case when count(*)=1 then min(b.name) end
            from store_brands sb join brands b on b.id=sb.brand_id and b.status='active' where sb.store_id=s.id),s.name) as "brandName", coalesce(nullif(c.legal_name,''),c.name,'') as "legalName", coalesce(c.address,s.address,'') as address,
          coalesce(c.phone,'') as contact, coalesce(c.invoice_registration_number,'') as registration from stores s left join companies c on c.id=s.company_id where s.id=${a.storeId}::uuid`;
        Object.assign(details, master);
      }
      const before = a.p.get("before");
      if (before && !/^\d{1,18}$/.test(before)) throw new InvoiceError(400, "入力内容を確認してください。");
      const docs = a.settings
        ? []
        : await sql`select id, serial_no::text as cursor, document->>'customer' as customer, document->>'issued' as issued,
        supply_invoice_id as "sourceId" from issued_customer_invoices where issuer_key=${a.key} and store_id=${a.storeId}::uuid
        and (${before}::bigint is null or serial_no < ${before}::bigint) order by serial_no desc limit 50`;
      const canConfigure =
        a.settings ||
        ((await roleHasPermission(a.session.role, "invoices.manageIssuer", { fresh: true })) &&
          (await roleHasPermission(a.session.role, a.hq ? "module.settings" : "module.storeSettings", {
            fresh: true,
          })));
      return reply({
        details,
        canConfigure,
        revision: profile?.revision ?? 0,
        hasSeal: !!profile?.seal_path,
        hasLogo: !!(profile?.logo_path || defaultLogoUrl),
        hasCustomLogo: !!profile?.logo_path,
        defaultLogoUrl,
        stores: a.stores,
        canEdit: a.canEdit,
        employeeId: a.session.id,
        docs,
      });
    }
    assetPath = asset === "logo" ? (profile?.logo_path ?? defaultLogoUrl) : profile?.seal_path;
    if (a.p.get("revision") !== String(profile?.revision ?? 0))
      throw new InvoiceError(409, "発行者情報が更新されました。");
  }
  const missing = asset === "logo" ? "ロゴが見つかりません。" : "角印が見つかりません。";
  const headers = {
    "Cache-Control": "private, no-store",
    "Content-Type": "image/png",
    "X-Content-Type-Options": "nosniff",
  };
  if (asset === "logo" && isSystemInvoiceLogo(assetPath))
    return new Response(new Uint8Array(await readSystemInvoiceLogo(assetPath)), { headers });
  if (!assetPath || !assetPath.startsWith("invoice-" + asset + "s/" + issuerKey + "/"))
    throw new InvoiceError(404, missing);
  const image = await get(assetPath, { access: "private" });
  if (!image || image.statusCode !== 200) throw new InvoiceError(404, missing);
  return new Response(image.stream, { headers });
}
async function invoiceImage(file: FormDataEntryValue | null, logo: boolean) {
  if (!(file instanceof File)) return null;
  const invalid = logo
    ? "ロゴは2MB以内のPNGまたはJPEGを選択してください。"
    : "角印は2MB以内のPNGまたはJPEGを選択してください。";
  if (!file.size || file.size > 2 * 1024 * 1024) throw new InvoiceError(400, invalid);
  try {
    const pipeline = sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 16_000_000 });
    const meta = await pipeline.metadata();
    if (!["png", "jpeg"].includes(meta.format ?? "") || (meta.pages ?? 1) > 1) throw new Error();
    return await pipeline
      .rotate()
      .resize(logo ? 640 : 400, logo ? 160 : 400, {
        fit: "contain",
        position: logo ? "west" : "centre",
        background: { r: 255, g: 255, b: 255, alpha: 0 },
      })
      .png()
      .toBuffer();
  } catch {
    throw new InvoiceError(400, invalid);
  }
}
async function update(req: Request) {
  const origin = assertStoreInventorySameOrigin(req);
  if (origin) return origin;
  const a = await access(req);
  if (!a.canEdit || !a.key || !a.settings) throw deny();
  if (Number(req.headers.get("content-length")) > 4_400_000)
    throw new InvoiceError(413, "角印は2MB以内のPNGまたはJPEGを選択してください。");
  const f = await req.formData();
  if (f.get("employeeId") !== a.session.id) throw deny();
  const info = readInvoiceProfile(JSON.parse(String(f.get("details")))),
    revision = Number(f.get("revision"));
  if (!info || !f.has("revision") || !Number.isInteger(revision) || revision < 0)
    throw new InvoiceError(400, "発行者名と登録番号の形式を確認してください。");
  const [current] =
    await sql`select seal_path,logo_path,revision from invoice_issuer_profiles where issuer_key=${a.key}`;
  if ((current?.revision ?? 0) !== revision) throw new InvoiceError(409, "発行者情報が更新されました。");
  const defaultLogoUrl = await defaultInvoiceLogo(a.key);
  const seal = await invoiceImage(f.get("seal"), false),
    logo = await invoiceImage(f.get("logo"), true);
  let path = f.get("removeSeal") === "1" ? null : (current?.seal_path ?? null);
  let logoPath = f.get("removeLogo") === "1" ? null : (current?.logo_path ?? null);
  const uploaded: string[] = [];
  async function upload(kind: "seal" | "logo", bytes: Buffer) {
    const result = await put("invoice-" + kind + "s/" + a.key + "/" + randomUUID() + ".png", bytes, {
      access: "private",
      contentType: "image/png",
    });
    uploaded.push(result.pathname);
    return result.pathname;
  }
  try {
    if (seal) path = await upload("seal", seal);
    if (logo) logoPath = await upload("logo", logo);
  } catch (e) {
    if (uploaded.length) await del(uploaded).catch(() => {});
    throw e;
  }
  const rows =
    await sql`insert into invoice_issuer_profiles(issuer_key,store_id,details,seal_path,logo_path,updated_by)
    select ${a.key},${a.hq ? null : a.storeId}::uuid,${JSON.stringify(info)}::jsonb,${path}::text,${logoPath}::text,${a.session.id}::uuid
    where ${revision}::int=0 or exists(select 1 from invoice_issuer_profiles where issuer_key=${a.key} and revision=${revision})
    on conflict(issuer_key) do update set details=excluded.details,seal_path=excluded.seal_path,logo_path=excluded.logo_path,updated_by=excluded.updated_by,
    revision=invoice_issuer_profiles.revision+1,updated_at=now() where invoice_issuer_profiles.revision=${revision} returning revision`;
  if (!rows.length) {
    if (uploaded.length) await del(uploaded).catch(() => {});
    throw new InvoiceError(409, "発行者情報が更新されました。");
  }
  return reply({
    revision: rows[0].revision,
    hasSeal: !!path,
    hasLogo: !!(logoPath || defaultLogoUrl),
    hasCustomLogo: !!logoPath,
    defaultLogoUrl,
  });
}
async function issue(req: Request) {
  const origin = assertStoreInventorySameOrigin(req);
  if (origin) return origin;
  const a = await access(req);
  if (a.settings || !a.key || !a.storeId) throw deny();
  const b = await req.json(),
    draft: InvoiceDraft = b.draft;
  if (b.employeeId !== a.session.id) throw deny();
  if (!uuid.test(b.id) || !Number.isInteger(b.revision) || !validInvoiceDraft(draft))
    throw new InvoiceError(400, "請求先・日付・明細・税区分を確認してください。");
  const sourceId = b.sourceId ?? null;
  if (sourceId !== null && (!a.hq || !uuid.test(sourceId))) throw deny();
  // Canonicalize the public fields. Unrecognized input never enters the issued snapshot.
  const doc: InvoiceDraft = {
    customer: draft.customer.trim(),
    address: draft.address,
    attention: draft.attention,
    issued: draft.issued,
    due: draft.due,
    subject: draft.subject,
    note: draft.note,
    lines: draft.lines.map((l) => ({
      date: l.date,
      name: l.name,
      quantity: l.quantity,
      unit: l.unit,
      price: l.price,
      tax: l.tax,
      ...(l.reference ? { reference: l.reference } : {}),
    })),
  };
  const hash = createHash("sha256")
    .update(JSON.stringify([a.key, a.storeId, sourceId, b.revision, doc]))
    .digest("hex");
  if (sourceId) {
    const [src] = await sql`select b.id, b.issued_at as "issuedAt", to_char(b.billing_month,'YYYY-MM') as month,
      jsonb_agg(jsonb_build_object('orderId',i.order_id,'name',i.name,'unit',i.unit,'unitPrice',i.unit_price,'quantity',d.received_quantity,'receivedAt',d.received_at)
      order by d.received_at,i.name,d.id) as lines from hq_supply_invoices b join hq_supply_invoice_deliveries x on x.invoice_id=b.id
      join hq_supply_deliveries d on d.id=x.delivery_id join hq_supply_order_items i on i.id=d.order_item_id where b.id=${sourceId}::uuid and b.store_id=${a.storeId}::uuid group by b.id`;
    if (!src) throw deny();
    const key = (l: InvoiceDraft["lines"][number]) =>
      JSON.stringify([l.reference, l.date, l.name, l.unit, l.quantity, l.price]);
    const sourceLines = newInvoiceDraft(src as BillingSource).lines;
    if (
      doc.issued !== japanDay(src.issuedAt) ||
      JSON.stringify(doc.lines.map(key).sort()) !== JSON.stringify(sourceLines.map(key).sort())
    )
      throw new InvoiceError(409, "確定済みの請求明細が一致しません。");
  }
  const defaultLogoUrl = await defaultInvoiceLogo(a.key);
  const inserted =
    await sql`insert into issued_customer_invoices(id,issuer_key,store_id,supply_invoice_id,request_hash,issuer_snapshot,seal_path,logo_path,document,issued_by)
    select ${b.id}::uuid,p.issuer_key,${a.storeId}::uuid,${sourceId}::uuid,${hash},p.details,p.seal_path,coalesce(p.logo_path,${defaultLogoUrl}::text),${JSON.stringify(doc)}::jsonb,${a.session.id}::uuid
    from invoice_issuer_profiles p where issuer_key=${a.key} and revision=${b.revision} for share of p
    on conflict do nothing returning *`;
  if (inserted.length) return reply(documentView(inserted[0]));
  const [prior] =
    await sql`select * from issued_customer_invoices where issuer_key=${a.key} and store_id=${a.storeId}::uuid
    and (id=${b.id}::uuid or supply_invoice_id=${sourceId}::uuid)`;
  if (prior && (prior.request_hash === hash || (sourceId && prior.supply_invoice_id === sourceId)))
    return reply(documentView(prior));
  throw new InvoiceError(409, "発行者情報または発行履歴を再確認してください。");
}
function handle(fn: (r: Request) => Promise<Response>) {
  return async (r: Request) => {
    try {
      return await fn(r);
    } catch (e) {
      if (e instanceof InvoiceError) return reply({ error: e.message }, e.status);
      if (e instanceof SyntaxError) return reply({ error: "入力内容を確認してください。" }, 400);
      console.error("invoice_document_request_failed", e instanceof Error ? e.name : "unknown");
      return reply({ error: "請求情報を処理できませんでした。" }, 503);
    }
  };
}
export const GET = handle(read);
export const PUT = handle(update);
export const POST = handle(issue);

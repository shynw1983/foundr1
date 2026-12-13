import { after } from "next/server";
import { canAccessStore, requireMasterOsSession } from "../../../../lib/api-auth";
import { sql } from "../../../../lib/db";
import { roleHasPermission } from "../../../../lib/role-permissions";
import { publishPublicMenuUpdatedEvent } from "../../../../lib/order-realtime";
import { monthlyWebSales, readWebPrices, saveWebPrices } from "../../../../lib/maamaa-web-pricing";

const fail = (status: number) => Response.json({ error: status }, { status });
const ok = (data: unknown) => Response.json(data, { headers: { "Cache-Control": "private, no-store" } });

async function handle(request: Request, write: boolean) {
  const session = await requireMasterOsSession();
  const params = new URL(request.url).searchParams;
  const store = params.get("store") || "";
  const brand = params.get("brand") || "";
  const period = params.get("month");
  if (!session || !await roleHasPermission(session.role, "menus.edit") || !await canAccessStore(session, store)) return fail(403);
  const [scope] = await sql`select b.name from store_brands sb join brands b on b.id=sb.brand_id
    join stores s on s.id=sb.store_id where s.id::text=${store} and b.id::text=${brand}
    and b.status='active' and s.status='active'`;
  if (!scope || !/maamaa|まぁ麻/i.test(scope.name)) return fail(403);
  const body = write ? await request.json().catch(() => null) : null;
  if (write && (!body || body.confirmed !== true)) return fail(400);
  if (period !== null) {
    if (!await roleHasPermission(session.role, "module.analytics")) return fail(403);
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(period)) return fail(400);
    const month = period + "-01";
    const report = await monthlyWebSales(store, brand, month);
    if (!write) return ok(report);
    if (report.stamp !== body.stamp || report.fingerprint !== body.fingerprint) return fail(409);
    if (!report.orders || ![body.fees, body.net].every(n => Number.isSafeInteger(n) && Math.abs(n) <= 2147483647)
      || body.fees < 0) return fail(400);
    const saved = await sql`insert into maamaa_web_settlements(store_id,brand_id,order_month,fingerprint,fees,net,updated_by)
      values(${store},${brand},${month},${report.fingerprint},${body.fees},${body.net},${session.id})
      on conflict (store_id,brand_id,order_month) do update set fingerprint=excluded.fingerprint,fees=excluded.fees,
        net=excluded.net,updated_by=excluded.updated_by,updated_at=now()
        where maamaa_web_settlements.updated_at::text=${body.stamp}
      returning store_id`;
    return saved.length ? ok(await monthlyWebSales(store, brand, month)) : fail(409);
  }
  const current = await readWebPrices(store, brand);
  if (!write) return ok(current);
  if (body.fingerprint !== current.fingerprint || body.revision !== current.revision) return fail(409);
  const { percent, prices } = body;
  if (!Number.isInteger(percent) || percent < 0 || percent > 99 ||
      !prices || typeof prices !== "object" || Array.isArray(prices) ||
      !current.entries.some(row => row.key.startsWith("item:")) ||
      current.entries.length !== Object.keys(prices).length ||
      current.entries.some(({key}) => !Number.isSafeInteger(prices[key]) ||
        prices[key] < (key.startsWith("item:") ? 1 : 0) || prices[key] > 999999)) return fail(400);
  if (!await saveWebPrices(store, brand, session.id, current.revision, percent, prices)) return fail(409);
  after(() => publishPublicMenuUpdatedEvent(store).catch(() => undefined));
  return ok(await readWebPrices(store, brand));
}

export const GET = (request: Request) => handle(request, false);
export const POST = (request: Request) => handle(request, true);

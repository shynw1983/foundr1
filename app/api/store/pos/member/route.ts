import { readPosPointRules } from "../../../../../lib/pos-points-server";
import { requireOsSession } from "../../../../../lib/api-auth";
import { findMember, getMemberAvailableCoupons, issueAutomaticLoyaltyRewardsForMember } from "../../../../../lib/loyalty";
import { getScopedStoreFilter, getStoreOrderAccess } from "../../../../../lib/store-order-access";

export const dynamic = "force-dynamic";

function normalizeText(value: unknown) {
  return String(value ?? "").trim();
}

function normalizeMemberCode(value: unknown) {
  const text = normalizeText(value);
  const foundr1Match = text.match(/^foundr1:member:([^:]+)(?::(.+))?$/i);
  if (foundr1Match?.[1]) {
    const parts = (foundr1Match[2] ?? "").split(":").filter(Boolean);
    const extras = parts.reduce((record, part, index) => {
      if (index % 2 === 0) record[part.toLowerCase()] = parts[index + 1] ?? "";
      return record;
    }, {} as Record<string, string>);
    return {
      code: foundr1Match[1].trim(),
      couponId: normalizeText(extras.coupon),
      language: normalizeMemberLanguage(extras.lang)
    };
  }

  try {
    const url = new URL(text);
    return {
      code: url.searchParams.get("member")?.trim() || url.searchParams.get("memberToken")?.trim() || text,
      couponId: url.searchParams.get("coupon")?.trim() || url.searchParams.get("couponId")?.trim() || "",
      language: normalizeMemberLanguage(url.searchParams.get("lang"))
    };
  } catch {
    return { code: text, couponId: "", language: "" };
  }
}

function normalizeMemberLanguage(value: unknown) {
  const language = normalizeText(value);
  return ["ja", "zh", "zh-Hant", "en", "ko", "vi", "ne"].includes(language) ? language : "";
}

export async function GET(request: Request) {
  const session = await requireOsSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const storeId = normalizeText(url.searchParams.get("storeId"));
  const { code, couponId, language } = normalizeMemberCode(url.searchParams.get("code"));
  if (!storeId || !code) {
    return Response.json({ error: "店舗と会員コードを入力してください。" }, { status: 400 });
  }

  const access = await getStoreOrderAccess(session);
  const storeFilter = getScopedStoreFilter(access, storeId);
  if (storeFilter === "__forbidden__" || !storeFilter) {
    return Response.json({ error: "権限がありません。" }, { status: 403 });
  }

  const member = await findMember({ memberToken: code, email: code, phone: code });
  if (!member || member.status !== "active") {
    return Response.json({ error: "会員が見つかりません。" }, { status: 404 });
  }

  await issueAutomaticLoyaltyRewardsForMember(member.id);
  const coupons = await getMemberAvailableCoupons(member.id);
  // A phone, email or membership number can identify an account for earning,
  // but must not disclose the card credential needed to spend points.
  const card = member.publicToken === code;
  const pointRules = card ? await readPosPointRules() : null;
  return Response.json({
    member: { ...member, publicToken: card ? member.publicToken : "", pointRules },
    coupons, selectedCouponId: couponId, selectedLanguage: language
  }, { headers: { "Cache-Control": "no-store" } });
}

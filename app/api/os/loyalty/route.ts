import { validPosPointRules } from "../../../../lib/pos-points";
import { readPosPointRules, savePosPointRules } from "../../../../lib/pos-points-server";
import { requireOsSession } from "../../../../lib/api-auth";
import { adjustMemberStamps, createMemberAppAnnouncement, getEmailNotificationTemplates, getLoyaltyDashboard, getLoyaltyRewardSettings, getLoyaltyTierSettings, issueMemberCoupon, resendMemberCouponEmail, updateEmailNotificationTemplates, updateLoyaltyRewardSettings, updateLoyaltyTierSettings, upsertMember } from "../../../../lib/loyalty";

export const dynamic = "force-dynamic";

function normalizeText(value: unknown) {
  return String(value ?? "").trim();
}

export async function GET() {
  const session = await requireOsSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!["owner", "manager"].includes(session.role)) return Response.json({ error: "権限がありません。" }, { status: 403 });

  const [dashboard, rewardSettings, tierSettings, emailTemplates, pointRules] = await Promise.all([
    getLoyaltyDashboard(),
    getLoyaltyRewardSettings(),
    getLoyaltyTierSettings(),
    getEmailNotificationTemplates(),
    readPosPointRules()
  ]);
  return Response.json({ ...dashboard, rewardSettings, tierSettings, emailTemplates, pointRules }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const session = await requireOsSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!["owner", "manager"].includes(session.role)) return Response.json({ error: "権限がありません。" }, { status: 403 });

  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  if (body.action === "update_pos_points") {
    const rules = body.pointRules;
    if (!validPosPointRules(rules)) return Response.json({ error: "ポイントの下限と上限を確認してください。" }, { status: 400 });
    const { enabled, minimum, capType, cap } = rules;
    await savePosPointRules({ enabled, minimum, capType, cap }, session.id);
    return Response.json({ ok: true, pointRules: { enabled, minimum, capType, cap } });
  }
  if (normalizeText(body.action) === "update_reward_settings") {
    try {
      const rewardSettings = await updateLoyaltyRewardSettings(body.rewardSettings as Record<string, unknown>, session.id);
      const [dashboard, tierSettings] = await Promise.all([
        getLoyaltyDashboard(),
        getLoyaltyTierSettings()
      ]);
      return Response.json({ ok: true, ...dashboard, rewardSettings, tierSettings });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "会員ルールを保存できませんでした。" }, { status: 400 });
    }
  }

  if (normalizeText(body.action) === "update_tier_settings") {
    try {
      const tierSettings = await updateLoyaltyTierSettings(body.tierSettings);
      const [dashboard, rewardSettings] = await Promise.all([
        getLoyaltyDashboard(),
        getLoyaltyRewardSettings()
      ]);
      return Response.json({ ok: true, ...dashboard, rewardSettings, tierSettings });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "会員ランクを保存できませんでした。" }, { status: 400 });
    }
  }

  if (normalizeText(body.action) === "update_email_templates") {
    try {
      const emailTemplates = await updateEmailNotificationTemplates(body.emailTemplates, session.id);
      const [dashboard, rewardSettings, tierSettings] = await Promise.all([
        getLoyaltyDashboard(),
        getLoyaltyRewardSettings(),
        getLoyaltyTierSettings()
      ]);
      return Response.json({ ok: true, ...dashboard, rewardSettings, tierSettings, emailTemplates });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "メール通知テンプレートを保存できませんでした。" }, { status: 400 });
    }
  }

  if (normalizeText(body.action) === "issue_coupon") {
    try {
      const coupon = await issueMemberCoupon({
        memberId: normalizeText(body.memberId),
        name: normalizeText(body.name) || "手動発行クーポン",
        discountType: normalizeText(body.discountType) || "amount",
        discountValue: Number(body.discountValue),
        maxDiscountAmount: body.maxDiscountAmount == null || normalizeText(body.maxDiscountAmount) === "" ? null : Number(body.maxDiscountAmount),
        expiresAt: normalizeText(body.expiresAt),
        source: "manual",
        note: normalizeText(body.note),
        issuedBy: session.id
      });
      const dashboard = await getLoyaltyDashboard();
      return Response.json({ ok: true, coupon, ...dashboard });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "クーポンを発行できませんでした。" }, { status: 400 });
    }
  }

  if (normalizeText(body.action) === "create_app_announcement") {
    try {
      const announcement = await createMemberAppAnnouncement({
        title: normalizeText(body.title),
        body: normalizeText(body.body),
        kind: normalizeText(body.kind),
        ctaLabel: normalizeText(body.ctaLabel),
        ctaUrl: normalizeText(body.ctaUrl),
        startsAt: normalizeText(body.startsAt),
        endsAt: normalizeText(body.endsAt),
        createdBy: session.id
      });
      const dashboard = await getLoyaltyDashboard();
      return Response.json({ ok: true, announcement, ...dashboard });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "APPポップアップを作成できませんでした。" }, { status: 400 });
    }
  }

  if (normalizeText(body.action) === "adjust_stamps") {
    try {
      const adjustment = await adjustMemberStamps({
        memberId: normalizeText(body.memberId),
        campaignId: normalizeText(body.campaignId),
        stamps: Number(body.stamps),
        note: normalizeText(body.note),
        adjustedBy: session.id
      });
      const dashboard = await getLoyaltyDashboard();
      return Response.json({ ok: true, adjustment, ...dashboard });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "スタンプを補録できませんでした。" }, { status: 400 });
    }
  }

  if (normalizeText(body.action) === "resend_coupon_email") {
    try {
      const emailResult = await resendMemberCouponEmail({
        couponId: normalizeText(body.couponId),
        requestedBy: session.id
      });
      const dashboard = await getLoyaltyDashboard();
      return Response.json({ ok: true, emailResult, ...dashboard });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "メールを送信できませんでした。" }, { status: 400 });
    }
  }

  const member = await upsertMember({
    phone: normalizeText(body.phone),
    email: normalizeText(body.email),
    displayName: normalizeText(body.displayName),
    allowDisplayNameUpdate: true,
    identityProvider: normalizeText(body.identityProvider),
    identitySubject: normalizeText(body.identitySubject),
    identityLabel: normalizeText(body.identityLabel),
    metadata: { source: "os_manual", updatedBy: session.id }
  });
  if (!member) return Response.json({ error: "会員を保存できませんでした。" }, { status: 500 });

  const dashboard = await getLoyaltyDashboard();
  return Response.json({ ok: true, member, ...dashboard });
}

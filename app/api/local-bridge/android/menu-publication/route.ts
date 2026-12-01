import { authorizeLocalBridge } from "../../../../../lib/local-bridge-auth";
import { androidMenuStoreId, parseAndroidMenuPublication } from "../../../../../lib/android-menu-publication";
import { recordAndroidMenuPublication } from "../../../../../lib/android-menu-publication-store";

export async function POST(request: Request) {
  // This one receipt route uses the configured OPPO's Rocket credential.
  // The device does not gain access to the Demae Bridge command or status API.
  const requiredDevice = process.env.FOUNDR1_ANDROID_OPTION_MIGRATION_DEVICE_ID;
  if (!requiredDevice) return Response.json({ error: "publication_device_required" }, { status: 401 });
  const auth = await authorizeLocalBridge(request, androidMenuStoreId, "rocket_now");
  if (!auth.authorized || auth.devicePlatform !== "rocket_now" || auth.deviceId !== requiredDevice) {
    return Response.json({ error: "publication_device_required" }, { status: 401 });
  }
  const input = parseAndroidMenuPublication(await request.json().catch(() => null));
  if (!input) return Response.json({ error: "publication_invalid_request" }, { status: 400 });
  try {
    return Response.json(await recordAndroidMenuPublication(input, auth.deviceId));
  } catch (error) {
    const known = error instanceof Error && /^publication_[a-z_]+$/.test(error.message);
    if (!known && !(error instanceof Error && /division by zero|uber_source_revision_conflict|duplicate key/.test(error.message))) {
      console.error("android_menu_publication_receipt_failed", error instanceof Error ? error.name : "unknown");
      return Response.json({ error: "publication_receipt_unavailable" }, { status: 503 });
    }
    return Response.json({ error: known ? error.message : "publication_state_conflict" }, { status: 409 });
  }
}

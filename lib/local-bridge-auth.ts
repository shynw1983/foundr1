import { createHash, timingSafeEqual } from "node:crypto";

import { sql } from "./db";

function secureEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

export async function authorizeLocalBridge(
  request: Request,
  storeId: string,
  platform: string | readonly [string, ...string[]] = "uber_eats"
) {
  const header = request.headers.get("authorization") ?? "";
  const token = header.replace(/^Bearer\s+/i, "").trim();
  const platforms = typeof platform === "string" ? [platform] : platform;
  if (!token && process.env.NODE_ENV !== "production") {
    return { authorized: true, deviceId: "", devicePlatform: platforms[0] };
  }
  const expectedToken = process.env.LOCAL_BRIDGE_TOKEN;
  const legacyAuthorized = Boolean(expectedToken && token && secureEqual(token, expectedToken));
  if (token && storeId) {
    const tokenHash = createHash("sha256").update(token).digest("hex");
    if (typeof platform !== "string") {
      // The former sequential lookup checked the legacy token immediately after
      // the first platform. Keep that precedence when a token matches both paths.
      const eligiblePlatforms = legacyAuthorized ? [platforms[0]] : platforms;
      const rows = await sql`
        select id::text, platform
        from local_bridge_devices
        where token_hash = ${tokenHash}
          and store_id::text = ${storeId}
          and platform = any(${eligiblePlatforms}::text[])
          and is_enabled = true
        order by array_position(${eligiblePlatforms}::text[], platform)
        limit 1
      `;
      if (rows[0]?.id) {
        return { authorized: true, deviceId: String(rows[0].id), devicePlatform: String(rows[0].platform) };
      }
    } else {
      const rows = await sql`
        select id::text
        from local_bridge_devices
        where token_hash = ${tokenHash}
          and store_id::text = ${storeId}
          and platform = ${platform}
          and is_enabled = true
        limit 1
      `;
      if (rows[0]?.id) {
        return { authorized: true, deviceId: String(rows[0].id), devicePlatform: platform };
      }
    }
  }
  if (legacyAuthorized) {
    return { authorized: true, deviceId: "", devicePlatform: "" };
  }
  return { authorized: false, deviceId: "", devicePlatform: "" };
}

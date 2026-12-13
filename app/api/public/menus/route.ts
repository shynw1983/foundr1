import { publicMenuCacheHeaders } from "../../../../lib/public-cache";
import { loadPublicMenu } from "../../../../lib/public-menu";

export async function GET(request: Request) {
  const result = await loadPublicMenu(new URL(request.url));
  if (!result.data) return Response.json({ error: result.error }, { status: result.status });
  return Response.json(result.data, {
    headers: result.isMaamaa ? { "Cache-Control": "no-store" } : publicMenuCacheHeaders(Boolean(result.data.store))
  });
}

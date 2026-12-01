package jp.foundr1.store;

import android.content.Context;
import android.webkit.CookieManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

final class InventoryApiClient {
    static final String BASE_URL = "https://www.foundr1.jp";
    static final String INVENTORY_URL = BASE_URL + "/api/store/display/kitchen/inventory";
    static final String CACHE_NAME = "quick_inventory_cache";
    static final String CACHE_KEY = "all_items_json";
    private static final String SESSION_COOKIE_PREFIX = "foundr1_os_session=";

    private InventoryApiClient() {}

    // Do not persist a session cookie. Its fingerprint only partitions display snapshots after account changes.
    static String sessionKey() {
        return sessionKey(sessionCookie(CookieManager.getInstance().getCookie(BASE_URL)));
    }
    private static String sessionCookie(String cookies) {
        if (cookies == null) return "";
        for (String cookie : cookies.split(";")) {
            String entry = cookie.trim();
            if (entry.startsWith(SESSION_COOKIE_PREFIX) && entry.length() > SESSION_COOKIE_PREFIX.length()) {
                return entry;
            }
        }
        return "";
    }

    private static String sessionKey(String cookie) {
        if (cookie.isEmpty()) return "";
        try {
            byte[] digest = java.security.MessageDigest.getInstance("SHA-256").digest(cookie.getBytes(StandardCharsets.UTF_8));
            StringBuilder result = new StringBuilder();
            for (byte value : digest) result.append(String.format(java.util.Locale.ROOT, "%02x", value & 255));
            return result.toString();
        } catch (java.security.NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    static JSONObject loadOperation(String storeId) throws Exception {
        JSONObject body = request("GET", BASE_URL + "/api/store/operations?storeId=" + URLEncoder.encode(storeId, "UTF-8"), null);
        if (!storeId.equals(body.optString("selectedStoreId")) || body.optJSONObject("operation") == null
            || !storeId.equals(body.getJSONObject("operation").optString("id"))) throw new java.io.IOException("Invalid store operation");
        return body.getJSONObject("operation");
    }

    static void setReception(String storeId, String mode, String session) throws Exception {
        if (!StoreWidgetControlsPolicy.validMode(mode)) throw new IllegalArgumentException("Invalid reception mode");
        JSONObject body = new JSONObject().put("storeId", storeId).put("acceptanceMode", mode)
            .put("reservationsEnabled", !"force_closed".equals(mode))
            .put("statusNote", "force_open".equals(mode) ? "手動受付中" : "force_closed".equals(mode) ? "手動停止中" : "");
        request("PATCH", BASE_URL + "/api/store/operations", body.toString(), session);
    }

    static JSONObject loadNotificationPreference(String storeId) throws Exception {
        return request("GET", BASE_URL + "/api/store/order-notifications/preference?storeId=" + URLEncoder.encode(storeId, "UTF-8"), null);
    }

    static JSONObject loadDevices(String storeId, String device, String session) throws Exception {
        String endpoint = BASE_URL + "/api/store/devices?storeId=" + URLEncoder.encode(storeId, "UTF-8");
        if (device != null && !device.isEmpty()) endpoint += "&device=" + URLEncoder.encode(device, "UTF-8");
        long started = android.os.SystemClock.elapsedRealtime();
        JSONObject body = request("GET", endpoint, null, session);
        if (!storeId.equals(body.optString("storeId")) || body.optJSONArray("devices") == null)
            throw new java.io.IOException("Invalid device scope");
        long received = android.os.SystemClock.elapsedRealtime();
        JSONArray devices = body.getJSONArray("devices");
        for (int i = 0; i < devices.length(); i++) {
            JSONObject current = devices.optJSONObject(i);
            if (current != null) StoreWidgetDevicePolicy.recordRead(current, started, received);
        }
        return body;
    }

    static JSONObject commandDevice(String storeId, String device, String action, Integer position, String requestId, String session) throws Exception {
        return commandDevice(storeId, device, action, position, requestId, session, true);
    }
    static JSONObject commandDevice(String storeId, String device, String action, Integer position, String requestId, String session, boolean confirmed) throws Exception {
        JSONObject body = new JSONObject().put("storeId", storeId).put("device", device)
            .put("action", action).put("requestId", requestId).put("confirmed", confirmed);
        if (position != null) body.put("position", position);
        return request("POST", BASE_URL + "/api/store/devices", body.toString(), session);
    }

    static JSONObject loadScenes(String storeId, String session) throws Exception {
        JSONObject body = request("GET", BASE_URL + "/api/store/devices/scenes?storeId=" + URLEncoder.encode(storeId, "UTF-8"), null, session);
        if (!storeId.equals(body.optString("storeId")) || body.optJSONArray("scenes") == null || body.optJSONArray("devices") == null)
            throw new java.io.IOException("Invalid scene scope");
        return body;
    }

    static JSONObject loadSceneRun(String storeId, String requestId, String session) throws Exception {
        JSONObject body = request("GET", BASE_URL + "/api/store/devices/scenes?storeId=" + URLEncoder.encode(storeId, "UTF-8")
            + "&run=" + URLEncoder.encode(requestId, "UTF-8"), null, session);
        JSONObject run = body.optJSONObject("run");
        if (run != null && !requestId.equals(run.optString("id"))) throw new java.io.IOException("Invalid scene run");
        return run;
    }

    static JSONObject runScene(String storeId, String sceneId, String revision, String requestId, boolean allowUnlock, String session) throws Exception {
        JSONObject body = new JSONObject().put("storeId", storeId).put("sceneId", sceneId).put("revision", revision)
            .put("requestId", requestId).put("confirmed", true).put("allowUnlock", allowUnlock);
        JSONObject run = request("POST", BASE_URL + "/api/store/devices/scenes", body.toString(), session).optJSONObject("run");
        if (run == null || !requestId.equals(run.optString("id")) || !sceneId.equals(run.optString("sceneId")))
            throw new java.io.IOException("Invalid scene run");
        return run;
    }

    static JSONObject setNotificationPreference(String storeId, boolean enabled, String version, String session) throws Exception {
        return request("POST", BASE_URL + "/api/store/order-notifications/preference", new JSONObject()
            .put("storeId", storeId).put("enabled", enabled).put("expectedVersion", version).toString(), session);
    }

    static final class ApiException extends java.io.IOException {
        final int status;
        ApiException(int status, String message) { super(message); this.status = status; }
        boolean accessDenied() { return status == 401 || status == 403; }
    }

    static JSONObject loadAll(String storeId) throws Exception {
        // Use the same ID-addressed catalog as the Store sales-status page.
        // Kitchen inventory rows can aggregate several options by ingredient.
        return normalizeMenuSettings(loadConfiguration(storeId, null));
    }

    static JSONObject loadHistory(String storeId) throws Exception {
        return request("GET", BASE_URL + "/api/store/inventory-history?days=1&storeId="
            + URLEncoder.encode(storeId, "UTF-8"), null);
    }

    static JSONArray loadWidgetStores(String expectedSession) throws Exception {
        JSONObject body = request("GET", BASE_URL + "/api/store/context", null, expectedSession);
        return body.getJSONObject("access").getJSONArray("stores");
    }

    static JSONObject loadConfiguration(String storeId, String expectedSession) throws Exception {
        if (storeId == null || storeId.trim().isEmpty()) {
            throw new ApiException(400, "店舗を選択してください。 / 请选择门店。");
        }
        String requestedStoreId = storeId.trim();
        JSONObject response = request("GET", BASE_URL + "/api/store/menu-settings?storeId="
            + URLEncoder.encode(requestedStoreId, "UTF-8"), null, expectedSession);
        if (!requestedStoreId.equals(response.optString("selectedStoreId"))) {
            throw new ApiException(403, "店舗の操作権限を確認してください。 / 请确认门店操作权限。");
        }
        return response;
    }

    static JSONObject apply(QuickInventoryActivity.InventoryItem item, boolean available) throws Exception {
        if (!InventoryTargetIdentity.valid(item.targetId)) {
            throw new IllegalArgumentException("商品IDを取得できませんでした。再読み込みしてください。 / 无法获取商品 ID，请重新加载。");
        }
        JSONObject body = new JSONObject();
        body.put("action", "apply");
        body.put("storeId", item.storeId);
        body.put("brandId", item.brandId);
        body.put("ingredientLabel", item.actionLabel);
        body.put("feedbackLabel", item.label);
        body.put("targetKind", item.kind);
        body.put("targetId", item.targetId);
        body.put("isAvailable", available);
        body.put("stockStatus", available ? "available" : "unavailable");
        body.put("source", "sales_status");
        return request("POST", INVENTORY_URL, body.toString());
    }

    static void saveCache(Context context, String storeId, JSONObject body) {
        context.getSharedPreferences(CACHE_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(cacheKey(storeId), body.toString())
            .putLong(cacheKey(storeId) + "_checked_at", System.currentTimeMillis())
            .apply();
    }

    static long cacheCheckedAt(Context context, String storeId) {
        return context.getSharedPreferences(CACHE_NAME, Context.MODE_PRIVATE)
            .getLong(cacheKey(storeId) + "_checked_at", 0);
    }

    static void clearCache(Context context, String storeId) {
        context.getSharedPreferences(CACHE_NAME, Context.MODE_PRIVATE).edit()
            .remove(cacheKey(storeId)).remove(cacheKey(storeId) + "_checked_at").apply();
    }

    static JSONObject readCache(Context context, String storeId) {
        String value = context.getSharedPreferences(CACHE_NAME, Context.MODE_PRIVATE)
            .getString(cacheKey(storeId), "");
        if (value == null || value.isEmpty()) return null;
        try {
            JSONObject cached = new JSONObject(value);
            JSONArray items = cached.optJSONArray("items");
            if (items == null) return null;
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item == null || !InventoryTargetIdentity.valid(item.optString("targetId"))) return null;
            }
            return cached;
        } catch (Exception ignored) {
            return null;
        }
    }

    static int unavailableCount(JSONObject body, String brandId) {
        JSONArray items = body == null ? null : body.optJSONArray("items");
        if (items == null) return 0;
        int count = 0;
        for (int index = 0; index < items.length(); index += 1) {
            JSONObject item = items.optJSONObject(index);
            if (item == null) continue;
            boolean matchesBrand = brandId == null || brandId.trim().isEmpty()
                || brandId.equals(item.optString("brandId"));
            if (matchesBrand && !item.optBoolean("isAvailable", true)) count += 1;
        }
        return count;
    }

    private static String cacheKey(String storeId) {
        String value = storeId == null ? "" : storeId.trim();
        return CACHE_KEY + "_" + (value.isEmpty() ? "default" : value);
    }

    private static JSONObject normalizeMenuSettings(JSONObject source) throws Exception {
        JSONObject result = new JSONObject();
        result.put("scope", "all");
        String storeId = source.optString("selectedStoreId");
        result.put("storeId", storeId);
        JSONArray normalized = new JSONArray();
        appendMenuRows(normalized, source.optJSONArray("items"), "item", storeId);
        appendMenuRows(normalized, source.optJSONArray("options"), "option", storeId);
        result.put("items", normalized);
        return result;
    }

    private static void appendMenuRows(
        JSONArray output,
        JSONArray rows,
        String kind,
        String storeId
    ) throws Exception {
        if (rows == null) return;
        for (int index = 0; index < rows.length(); index += 1) {
            JSONObject row = rows.optJSONObject(index);
            if (row == null) continue;
            String id = row.optString("id");
            String name = row.optString("name").trim();
            if (!InventoryTargetIdentity.valid(id) || name.isEmpty()) continue;
            JSONObject item = new JSONObject();
            item.put("targetId", id);
            item.put("inventoryKey", kind + ":" + id);
            item.put("ingredientLabel", name);
            item.put("targetKind", kind);
            item.put("brandId", row.optString("brandId"));
            item.put("brandName", row.optString("brandName"));
            item.put("storeId", storeId);
            item.put("isAvailable", row.optBoolean("isAvailable", true));
            String category = "item".equals(kind) ? row.optString("category", "未分類") : "";
            String groupName = "option".equals(kind) ? row.optString("groupName", "その他") : category;
            item.put("category", category);
            item.put("groupName", groupName);
            item.put("groupDisplayNames", row.optJSONObject("groupDisplayNames") == null
                ? new JSONObject()
                : row.optJSONObject("groupDisplayNames"));
            item.put("impactCount", 1);
            item.put("displayNames", row.optJSONObject("displayNames") == null
                ? new JSONObject()
                : row.optJSONObject("displayNames"));
            JSONArray labels = new JSONArray();
            labels.put(name);
            labels.put(row.optString("brandName"));
            labels.put(row.optString("category"));
            labels.put(row.optString("groupName"));
            appendObjectValues(labels, row.optJSONObject("displayNames"));
            appendObjectValues(labels, row.optJSONObject("groupDisplayNames"));
            item.put("searchLabels", labels);
            output.put(item);
        }
    }

    private static void appendObjectValues(JSONArray output, JSONObject object) {
        if (object == null) return;
        java.util.Iterator<String> keys = object.keys();
        while (keys.hasNext()) output.put(object.optString(keys.next()));
    }

    private static JSONObject request(String method, String endpoint, String payload) throws Exception {
        return request(method, endpoint, payload, null);
    }

    private static JSONObject request(String method, String endpoint, String payload, String expectedSession) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(endpoint).openConnection();
        try {
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(20000);
            connection.setUseCaches(false);
            connection.setRequestMethod(method);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("X-Foundr1-Native-Surface", "store-widget");
            // The widget supplies its own store. Send the login credential without the WebView's store filter.
            String cookie = sessionCookie(CookieManager.getInstance().getCookie(BASE_URL));
            if (expectedSession != null && (expectedSession.isEmpty() || !expectedSession.equals(sessionKey(cookie)))) {
                throw new ApiException(409, "ログインが変更されました。再読み込みしてください。");
            }
            if (!cookie.isEmpty()) {
                connection.setRequestProperty("Cookie", cookie);
            }
            if (payload != null) {
                byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                connection.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream output = connection.getOutputStream()) {
                    output.write(bytes);
                }
            }

            int status = connection.getResponseCode();
            InputStream stream = status >= 200 && status < 300
                ? connection.getInputStream()
                : connection.getErrorStream();
            StringBuilder text = new StringBuilder();
            if (stream != null) {
                try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) text.append(line);
                }
            }

            JSONObject body;
            try {
                body = text.length() == 0 ? new JSONObject() : new JSONObject(text.toString());
            } catch (org.json.JSONException invalidJson) {
                if (status >= 200 && status < 300) throw new java.io.IOException("Invalid inventory response", invalidJson);
                body = new JSONObject();
            }
            if (status < 200 || status >= 300) {
                String message = status == 401
                    ? "ログインの有効期限が切れています。Foundr1 Storeを開いてログインしてください。"
                    : body.optString("error", "在庫状態を更新できませんでした。");
                throw new ApiException(status, message);
            }
            return body;
        } finally {
            connection.disconnect();
        }
    }
}

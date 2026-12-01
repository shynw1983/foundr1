package jp.foundr1.store;

import android.content.Context;
import android.content.SharedPreferences;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** Best-effort telemetry piggybacked on heartbeats; never authorizes or schedules device work. */
final class StoreRelayDiagnostics {
    static final int MAX_EVENTS = 64, MAX_BATCH = 12;
    static final long MAX_AGE_MS = 24L * 60 * 60 * 1000;
    private static final Object LOCK = new Object();
    private static final Set<String> CODES = new HashSet<>();
    static {
        for (String state : new String[]{"disabled", "tare_context_error", "not_selected", "disconnected",
                "permission_required", "permission_denied", "bluetooth_off", "location_off", "scanning", "error",
                "connecting", "discovering", "authorization_expired", "protocol_error", "reconnect_required",
                "unsupported_properties", "bonding", "subscribing", "connected"}) CODES.add("android_ble_" + state);
        CODES.add("android_ble_link_error"); CODES.add("android_heartbeat_failure"); CODES.add("android_heartbeat_recovered");
    }
    private StoreRelayDiagnostics() {}
    static SharedPreferences prefs(Context context) { return context.getSharedPreferences("store_relay_diagnostics", Context.MODE_PRIVATE); }
    static String identity(String token) {
        try {
            byte[] bytes = MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8));
            StringBuilder out = new StringBuilder();
            for (byte value : bytes) out.append(String.format(Locale.ROOT, "%02x", value & 255));
            return out.toString();
        } catch (Exception ignored) { return ""; }
    }
    private static boolean uuid(String value) { return value != null && value.matches("(?i)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"); }
    private static boolean active(SharedPreferences saved, String token) {
        return token != null && !token.isEmpty() && saved.getString("scope", "").equals(identity(token));
    }
    /** Only the serialized service worker activates a new credential; late callbacks/ACKs cannot. */
    static void activate(Context context, String token) {
        try { synchronized (LOCK) {
            if (token == null || !token.matches("[A-Za-z0-9_-]{43}")) return;
            SharedPreferences saved = prefs(context);
            if (!active(saved, token)) saved.edit().clear().putString("scope", identity(token)).putString("events", "[]").apply();
        }} catch (Exception ignored) { /* Diagnostics must never stop a heartbeat or BLE operation. */ }
    }
    private static JSONObject safeEvent(JSONObject value, long now) throws Exception {
        if (value == null || !uuid(value.optString("id")) || !CODES.contains(value.optString("code"))) return null;
        Object timestamp = value.opt("at");
        if (!(timestamp instanceof Number)) return null;
        double at = ((Number) timestamp).doubleValue();
        if (at <= 0 || at != Math.rint(at) || at > 9007199254740991d || at < now - MAX_AGE_MS) return null;
        JSONObject safe = new JSONObject().put("id", value.getString("id")).put("at", (long) at).put("code", value.getString("code"));
        Object detail = value.opt("detail");
        if (detail instanceof Number) {
            double number = ((Number) detail).doubleValue();
            if (number >= 0 && number <= 3600000 && number == Math.rint(number)) safe.put("detail", (int) number);
        }
        if (uuid(value.optString("sessionId"))) safe.put("sessionId", value.getString("sessionId"));
        Object version = value.opt("clientVersion");
        if (version instanceof Number) {
            double number = ((Number) version).doubleValue();
            if (number >= 0 && number <= Integer.MAX_VALUE && number == Math.rint(number)) safe.put("clientVersion", (int) number);
        }
        return safe;
    }
    private static JSONArray events(SharedPreferences saved) throws Exception {
        JSONArray raw;
        try { raw = new JSONArray(saved.getString("events", "[]")); } catch (Exception ignored) { raw = new JSONArray(); }
        JSONArray result = new JSONArray(); long now = System.currentTimeMillis();
        for (int index = Math.max(0, raw.length() - MAX_EVENTS); index < raw.length(); index++) {
            JSONObject safe = safeEvent(raw.optJSONObject(index), now);
            if (safe != null) result.put(safe);
        }
        return result;
    }
    private static JSONArray append(Context context, JSONArray queued, String code, Integer detail, String sessionId) throws Exception {
        if (!CODES.contains(code)) return queued;
        JSONObject event = new JSONObject().put("id", UUID.randomUUID().toString()).put("at", System.currentTimeMillis())
            .put("code", code).put("clientVersion", context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionCode);
        if (detail != null && detail >= 0 && detail <= 3600000) event.put("detail", detail);
        if (uuid(sessionId)) event.put("sessionId", sessionId);
        JSONArray result = new JSONArray();
        for (int index = Math.max(0, queued.length() - MAX_EVENTS + 1); index < queued.length(); index++) result.put(queued.getJSONObject(index));
        return result.put(event);
    }
    static void record(Context context, String token, String code, Integer detail, String sessionId) {
        try { synchronized (LOCK) {
            SharedPreferences saved = prefs(context); if (!active(saved, token)) return;
            saved.edit().putString("events", append(context, events(saved), code, detail, sessionId).toString()).apply();
        }} catch (Exception ignored) { /* Telemetry is never a business failure. */ }
    }
    static JSONArray pending(Context context, String token) {
        try { synchronized (LOCK) {
            SharedPreferences saved = prefs(context); if (!active(saved, token)) return new JSONArray();
            JSONArray queued = events(saved), batch = new JSONArray();
            saved.edit().putString("events", queued.toString()).apply();
            for (int index = 0; index < Math.min(MAX_BATCH, queued.length()); index++) batch.put(queued.getJSONObject(index));
            return batch;
        }} catch (Exception ignored) { return new JSONArray(); }
    }
    static void acknowledge(Context context, String token, JSONArray sent, JSONArray accepted) {
        if (sent == null || accepted == null) return;
        try { synchronized (LOCK) {
            SharedPreferences saved = prefs(context); if (!active(saved, token)) return;
            Set<String> requested = new HashSet<>(), acknowledged = new HashSet<>();
            for (int index = 0; index < Math.min(MAX_BATCH, sent.length()); index++) {
                JSONObject event = sent.optJSONObject(index); if (event != null) requested.add(event.optString("id"));
            }
            for (int index = 0; index < accepted.length(); index++) {
                String id = accepted.optString(index); if (requested.contains(id)) acknowledged.add(id);
            }
            if (acknowledged.isEmpty()) return;
            JSONArray queued = events(saved), retained = new JSONArray();
            for (int index = 0; index < queued.length(); index++) {
                JSONObject event = queued.getJSONObject(index); if (!acknowledged.contains(event.getString("id"))) retained.put(event);
            }
            saved.edit().putString("events", retained.toString()).apply();
        }} catch (Exception ignored) { /* Unconfirmed events remain queued for the next normal heartbeat. */ }
    }
    static void heartbeatFailure(Context context, String token, Integer detail, String sessionId) {
        heartbeatState(context, token, false, detail, sessionId);
    }
    static void heartbeatRecovered(Context context, String token, String sessionId) {
        heartbeatState(context, token, true, null, sessionId);
    }
    private static void heartbeatState(Context context, String token, boolean healthy, Integer detail, String sessionId) {
        try { synchronized (LOCK) {
            SharedPreferences saved = prefs(context); if (!active(saved, token)) return;
            boolean failed = saved.getBoolean("heartbeatFailed", false);
            if (failed == !healthy) return;
            JSONArray queued = append(context, events(saved), healthy ? "android_heartbeat_recovered" : "android_heartbeat_failure", detail, sessionId);
            saved.edit().putBoolean("heartbeatFailed", !healthy).putString("events", queued.toString()).apply();
        }} catch (Exception ignored) { /* Preserve the original device/network recovery path. */ }
    }
}

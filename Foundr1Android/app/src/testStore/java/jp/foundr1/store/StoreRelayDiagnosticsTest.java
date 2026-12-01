package jp.foundr1.store;

import android.app.Application;
import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28, application = Application.class)
public class StoreRelayDiagnosticsTest {
    private static final String TOKEN = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    private static final String OTHER = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    private static final String SESSION = "11111111-1111-4111-8111-111111111111";
    private Context context;
    @Before public void setup() {
        context = RuntimeEnvironment.getApplication();
        StoreRelayDiagnostics.prefs(context).edit().clear().commit();
        StoreRelayDiagnostics.activate(context, TOKEN);
    }
    private void record(String code) { StoreRelayDiagnostics.record(context, TOKEN, code, null, SESSION); }
    @Test public void retriesKeepStableIdsAndOnlyAcceptedSentEventsAreRemoved() throws Exception {
        for (int index=0; index<14; index++) record("android_ble_connecting");
        JSONArray sent = StoreRelayDiagnostics.pending(context, TOKEN);
        assertEquals(12, sent.length()); assertEquals(sent.toString(), StoreRelayDiagnostics.pending(context, TOKEN).toString());
        String unsent = new JSONArray(StoreRelayDiagnostics.prefs(context).getString("events", "[]")).getJSONObject(13).getString("id");
        StoreRelayDiagnostics.acknowledge(context, TOKEN, sent, new JSONArray().put(sent.getJSONObject(0).getString("id")).put(unsent));
        JSONArray retained = new JSONArray(StoreRelayDiagnostics.prefs(context).getString("events", "[]"));
        assertEquals(13, retained.length()); assertEquals(sent.getJSONObject(1).getString("id"), retained.getJSONObject(0).getString("id"));
        assertEquals(unsent, retained.getJSONObject(12).getString("id"));
        StoreRelayDiagnostics.acknowledge(context, TOKEN, sent, null);
        assertEquals(retained.toString(), StoreRelayDiagnostics.prefs(context).getString("events", "[]"));
    }
    @Test public void replacingCredentialsDropsOldEventsAndLateOldAcksCannotClearNewScope() throws Exception {
        record("android_ble_disconnected"); JSONArray old = StoreRelayDiagnostics.pending(context, TOKEN);
        StoreRelayDiagnostics.activate(context, OTHER);
        StoreRelayDiagnostics.record(context, OTHER, "android_ble_connected", null, SESSION);
        StoreRelayDiagnostics.record(context, TOKEN, "android_ble_error", null, SESSION);
        StoreRelayDiagnostics.acknowledge(context, TOKEN, old, new JSONArray().put(old.getJSONObject(0).getString("id")));
        assertEquals(0, StoreRelayDiagnostics.pending(context, TOKEN).length());
        JSONArray current = StoreRelayDiagnostics.pending(context, OTHER); assertEquals(1,current.length());
        assertEquals("android_ble_connected", current.getJSONObject(0).getString("code"));
        assertFalse(StoreRelayDiagnostics.prefs(context).getAll().toString().contains(TOKEN));
    }
    @Test public void queueIsBoundedAndExpiredOrCorruptRecordsCannotBeUploaded() throws Exception {
        for (int index=0; index<80; index++) record("android_ble_connecting");
        JSONArray saved = new JSONArray(StoreRelayDiagnostics.prefs(context).getString("events", "[]")); assertEquals(64, saved.length());
        JSONObject expired = new JSONObject(saved.getJSONObject(0).toString()).put("at",System.currentTimeMillis()-StoreRelayDiagnostics.MAX_AGE_MS-1);
        JSONObject valid = new JSONObject(saved.getJSONObject(1).toString()).put("weight",999).put("address","AA:BB:CC:DD:EE:FF");
        JSONObject invalid = new JSONObject(valid.toString()).put("code","android_ble_AA:BB:CC:DD:EE:FF");
        StoreRelayDiagnostics.prefs(context).edit().putString("events",new JSONArray().put(expired).put(invalid).put(valid).toString()).commit();
        JSONArray upload = StoreRelayDiagnostics.pending(context, TOKEN); assertEquals(1,upload.length());
        assertFalse(upload.getJSONObject(0).has("weight")); assertFalse(upload.getJSONObject(0).has("address"));
        StoreRelayDiagnostics.prefs(context).edit().putString("events","broken json").commit();
        assertEquals(0,StoreRelayDiagnostics.pending(context,TOKEN).length()); record("android_ble_connected");
        assertEquals(1,StoreRelayDiagnostics.pending(context,TOKEN).length());
    }
    @Test public void sessionAndVersionAreCapturedAtEventTimeAndFailuresArePersistentlyDeduplicated() throws Exception {
        record("android_ble_connected");
        StoreRelayDiagnostics.heartbeatFailure(context,TOKEN,503,SESSION);
        StoreRelayDiagnostics.heartbeatFailure(context,TOKEN,504,"22222222-2222-4222-8222-222222222222");
        StoreRelayDiagnostics.activate(context,TOKEN); // Service recreation keeps the failure episode and queue.
        StoreRelayDiagnostics.heartbeatRecovered(context,TOKEN,"22222222-2222-4222-8222-222222222222");
        StoreRelayDiagnostics.heartbeatRecovered(context,TOKEN,SESSION);
        JSONArray upload=StoreRelayDiagnostics.pending(context,TOKEN); assertEquals(3,upload.length());
        assertEquals(SESSION,upload.getJSONObject(0).getString("sessionId"));
        assertEquals(context.getPackageManager().getPackageInfo(context.getPackageName(),0).versionCode,upload.getJSONObject(0).getInt("clientVersion"));
        assertEquals(503,upload.getJSONObject(1).getInt("detail"));
        assertEquals("android_heartbeat_recovered",upload.getJSONObject(2).getString("code"));
        assertEquals("22222222-2222-4222-8222-222222222222",upload.getJSONObject(2).getString("sessionId"));
    }
    @Test public void onlyAllowlistedCodesAndBoundedNumericDetailsAreUploaded() throws Exception {
        record("android_ble_99g"); StoreRelayDiagnostics.record(context,TOKEN,"android_ble_link_error",133,"not-a-session");
        StoreRelayDiagnostics.record(context,TOKEN,"android_ble_error",-1,SESSION);
        StoreRelayDiagnostics.record(context,TOKEN,"android_ble_error",3600001,SESSION);
        JSONArray upload=StoreRelayDiagnostics.pending(context,TOKEN); assertEquals(3,upload.length());
        assertEquals(133,upload.getJSONObject(0).getInt("detail")); assertFalse(upload.getJSONObject(0).has("sessionId"));
        assertFalse(upload.getJSONObject(1).has("detail")); assertFalse(upload.getJSONObject(2).has("detail"));
    }
}

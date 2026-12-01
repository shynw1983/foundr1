package jp.foundr1.store;

import static org.junit.Assert.*;

import android.Manifest;
import android.app.Application;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.ContextWrapper;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28, application = Application.class)
public final class SupplyOrderPushTest {
    private static final String SESSION = "ec4266cd-2e14-4ecb-a71b-b1d0943e46ce";
    private static final String STORE = "4ea1c61b-5c1a-40b8-94ea-c4394b03a280";
    private static final String ORDER = "86ff18fe-9e1c-4c96-804d-ee5751dcc6b2";
    private static final String CHANGE = "764d6c9a-9d1f-4d0a-9127-305a5a8ce109";
    private Context context;
    private NotificationManager manager;

    @Before public void setUp() {
        context = RuntimeEnvironment.getApplication();
        manager = context.getSystemService(NotificationManager.class);
        assertEquals("jp.foundr1.store", context.getPackageName());
        OsOrderPush.prefs(context).edit().clear().putBoolean("enabled", true)
            .putString("sessionId", SESSION).putString("storeId", STORE).commit();
        StoreOrderPush.prefs(context).edit().clear().putString("sessionId", "customer-session")
            .putString("presenceToken", "customer-binding").putString("fcmToken", "customer-token").commit();
        Shadows.shadowOf((Application) context).denyPermissions(Manifest.permission.ACCESS_FINE_LOCATION);
        OsOrderPush.initialize(context);
    }

    private Map<String, String> event() {
        Map<String, String> data = new HashMap<>();
        data.put("type", "hq_supply_change_applied");
        data.put("eventId", CHANGE);
        data.put("sessionId", SESSION);
        data.put("storeId", STORE);
        data.put("orderId", ORDER);
        data.put("title", "本部発注");
        data.put("body", "変更が承認されました。");
        return data;
    }

    @Test public void supplyApprovalShowsWithoutGeolocationAndPreservesCustomerBinding() throws Exception {
        OsOrderPush.display(context, event());
        assertEquals(1, manager.getActiveNotifications().length);
        Notification notification = manager.getActiveNotifications()[0].getNotification();
        assertEquals("foundr1_store_hq_supply", notification.getChannelId());
        assertEquals(Notification.VISIBILITY_PRIVATE, notification.visibility);
        assertEquals("/store/supply-orders?storeId=" + STORE + "&orderId=" + ORDER,
            Shadows.shadowOf(notification.contentIntent).getSavedIntent().getStringExtra("foundr1_href"));
        assertEquals("customer-session", StoreOrderPush.prefs(context).getString("sessionId", ""));
        assertEquals("customer-binding", StoreOrderPush.prefs(context).getString("presenceToken", ""));
        assertNull(Shadows.shadowOf((Application) context).getNextStartedService());
        JSONObject status = new JSONObject();
        OsOrderPush.addDiagnostics(context, status);
        assertTrue(status.getLong("lastDisplayedAt") > 0);
        assertEquals(CHANGE, status.getString("lastEventId"));
        assertEquals(NotificationManager.IMPORTANCE_HIGH, status.getInt("channelImportance"));
        assertTrue(status.getBoolean("bannersEnabled"));
    }

    @Test public void dismissedEventStaysSilentWhileAnotherChangeOnSameOrderCanAlert() {
        OsOrderPush.display(context, event());
        manager.cancelAll();
        OsOrderPush.display(context, event());
        assertEquals(0, manager.getActiveNotifications().length);
        Map<String, String> nextChange = event();
        nextChange.put("eventId", "f0568027-3ce9-4ba2-be2c-76e4c4cc1047");
        OsOrderPush.display(context, nextChange);
        assertEquals(1, manager.getActiveNotifications().length);
    }

    @Test public void logoutClearsOnlySupplyBindingAndNotifications() {
        StorePushNotifications.channel(context);
        manager.notify("customer", 2, new Notification.Builder(context, StorePushNotifications.channel(context).getId())
            .setSmallIcon(R.drawable.ic_launcher).setContentTitle("Customer order").build());
        OsOrderPush.display(context, event());
        OsOrderPush.onPageStarted(context, "https://www.foundr1.jp/store/logout");
        assertFalse(OsOrderPush.prefs(context).getBoolean("enabled", false));
        assertEquals("customer-token", StoreOrderPush.prefs(context).getString("fcmToken", ""));
        assertEquals("customer-binding", StoreOrderPush.prefs(context).getString("presenceToken", ""));
        assertEquals(1, manager.getActiveNotifications().length);
        assertEquals("customer", manager.getActiveNotifications()[0].getTag());
    }

    @Test public void wrongScopeAndHeadquartersOnlyMessagesDoNotDisplay() {
        Map<String, String> data = event();
        data.put("storeId", "f0568027-3ce9-4ba2-be2c-76e4c4cc1047");
        OsOrderPush.display(context, data);
        data = event();
        data.put("sessionId", "f0568027-3ce9-4ba2-be2c-76e4c4cc1047");
        OsOrderPush.display(context, data);
        data = event();
        data.put("type", "hq_supply_change_requested");
        OsOrderPush.display(context, data);
        assertEquals(0, manager.getActiveNotifications().length);
    }

    @Test public void selfTestTracksLocalPostAndBlockedSupplyChannelPreservesCustomerChannel() throws Exception {
        Map<String, String> data = event();
        data.put("type", "hq_supply_test");
        data.remove("orderId");
        OsOrderPush.display(context, data);
        assertTrue(OsOrderPush.prefs(context).getLong("lastTestDisplayedAt", 0) > 0);
        manager.cancelAll();
        manager.createNotificationChannel(new NotificationChannel("foundr1_store_hq_supply", "Disabled", NotificationManager.IMPORTANCE_NONE));
        Map<String, String> blocked = event();
        blocked.put("eventId", "f0568027-3ce9-4ba2-be2c-76e4c4cc1047");
        OsOrderPush.display(context, blocked);
        assertEquals(0, manager.getActiveNotifications().length);
        assertEquals(NotificationManager.IMPORTANCE_HIGH, StorePushNotifications.channel(context).getImportance());
        JSONObject status = new JSONObject();
        OsOrderPush.addDiagnostics(context, status);
        assertFalse(status.getBoolean("notificationsEnabled"));
        assertFalse(status.getBoolean("bannersEnabled"));
    }

    @Test public void osUpgradeRetainsEnrollmentTokenInstallationAndLegacyOrderDedup() {
        Context os = new ContextWrapper(context) {
            @Override public String getPackageName() { return "jp.foundr1.os.mobile"; }
        };
        os.getSharedPreferences("foundr1_os_push", Context.MODE_PRIVATE).edit().clear()
            .putBoolean("enabled", true).putString("sessionId", SESSION).putString("token", "os-token")
            .putString("installationId", CHANGE).putString("seen", ORDER).commit();
        OsOrderPush.initialize(os);
        Map<String, String> legacy = event();
        legacy.put("type", "hq_supply_order");
        legacy.remove("eventId");
        OsOrderPush.display(os, legacy);
        assertEquals(0, manager.getActiveNotifications().length);
        assertTrue(OsOrderPush.prefs(os).getBoolean("enabled", false));
        assertEquals("os-token", OsOrderPush.prefs(os).getString("token", ""));
        assertEquals(CHANGE, OsOrderPush.prefs(os).getString("installationId", ""));
        assertTrue(OsOrderPush.prefs(context).getBoolean("enabled", false));
    }
}

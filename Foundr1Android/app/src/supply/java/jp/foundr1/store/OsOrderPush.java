package jp.foundr1.store;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.service.notification.StatusBarNotification;
import android.webkit.WebView;

import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.google.android.gms.common.GoogleApiAvailabilityLight;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.messaging.FirebaseMessaging;

import java.lang.ref.WeakReference;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

import org.json.JSONObject;

public final class OsOrderPush {
    private static final int PERMISSION_REQUEST = 7358;
    private static final String TAG_PREFIX = "hq-supply:";
    private static WeakReference<OsOrderPush> attached = new WeakReference<>(null);

    private final Activity activity;
    private PermissionRequest pendingPermission;

    private static final class PermissionRequest {
        final String id;
        final String sessionId;
        final String storeId;
        final JavaScriptReplyProxy reply;

        PermissionRequest(String id, String sessionId, String storeId, JavaScriptReplyProxy reply) {
            this.id = id;
            this.sessionId = sessionId;
            this.storeId = storeId;
            this.reply = reply;
        }
    }

    private OsOrderPush(Activity activity) {
        this.activity = activity;
    }

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(isStore(context) ? "foundr1_store_supply_push" : "foundr1_os_push", Context.MODE_PRIVATE);
    }

    private static boolean isStore(Context context) {
        return OsOrderPushPolicy.storeApp(context.getPackageName());
    }

    private static String channelId(Context context) {
        return isStore(context) ? "foundr1_store_hq_supply" : "foundr1_os_hq_supply";
    }

    public static void initialize(Context context) {
        createChannel(context);
        String savedConfig = prefs(context).getString("firebase", "");
        if (savedConfig.isEmpty()) return;
        try {
            configure(context, new JSONObject(savedConfig));
        } catch (Exception ignored) {
            // A later explicit enable can supply the authenticated configuration again.
        }
    }

    public static void attach(Activity activity, WebView webView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        OsOrderPush bridge = new OsOrderPush(activity);
        attached = new WeakReference<>(bridge);
        WebViewCompat.addWebMessageListener(webView, "Foundr1OsPush",
            new HashSet<>(Arrays.asList("https://www.foundr1.jp", "https://foundr1.jp")),
            (view, message, origin, mainFrame, reply) -> {
                if (!mainFrame || !trustedHost(origin) || !isAppPage(activity, view.getUrl())) return;
                bridge.handleMessage(message.getData(), reply);
            });
    }

    public static void onPageStarted(Context context, String url) {
        if (url == null) return;
        Uri page = Uri.parse(url);
        if (trustedHost(page) && isAuthPath(page.getPath())) clearBinding(context);
    }

    public static void onPermissionResult(Activity activity, int requestCode) {
        if (requestCode != PERMISSION_REQUEST) return;
        OsOrderPush bridge = attached.get();
        if (bridge == null || bridge.activity != activity) return;
        PermissionRequest request = bridge.pendingPermission;
        bridge.pendingPermission = null;
        if (request == null) return;
        if (canNotify(activity)) bridge.registerToken(request.id, request.sessionId, request.storeId, request.reply, true);
        else bridge.respond(request.reply, request.id, "OS_PUSH_PERMISSION_DENIED");
    }

    private static boolean trustedHost(Uri uri) {
        return "https".equals(uri.getScheme()) && (uri.getPort() == -1 || uri.getPort() == 443)
            && ("www.foundr1.jp".equals(uri.getHost()) || "foundr1.jp".equals(uri.getHost()));
    }

    private static boolean isAuthPath(String path) {
        return "/os/login".equals(path) || "/os/login/".equals(path)
            || "/os/logout".equals(path) || "/os/logout/".equals(path)
            || "/store/login".equals(path) || "/store/login/".equals(path)
            || "/store/logout".equals(path) || "/store/logout/".equals(path);
    }

    private static boolean isAppPage(Context context, String url) {
        if (url == null) return false;
        Uri page = Uri.parse(url);
        String path = page.getPath();
        String root = isStore(context) ? "/store" : "/os";
        return trustedHost(page) && path != null && !isAuthPath(path) && (root.equals(path) || path.startsWith(root + "/"));
    }

    private static synchronized void configure(Context context, JSONObject config) throws Exception {
        String projectId = config.getString("projectId");
        String applicationId = config.getString("applicationId");
        String apiKey = config.getString("apiKey");
        String senderId = config.getString("senderId");
        if (!projectId.matches("[a-z][a-z0-9-]{4,62}") || !senderId.matches("[0-9]{1,30}")
            || !applicationId.matches("1:" + senderId + ":android:[a-fA-F0-9]+") || !apiKey.matches("[a-zA-Z0-9_-]{20,200}")) {
            throw new IllegalArgumentException("Invalid Firebase options");
        }
        FirebaseOptions options = new FirebaseOptions.Builder().setProjectId(projectId).setApplicationId(applicationId)
            .setApiKey(apiKey).setGcmSenderId(senderId).build();
        FirebaseApp firebase;
        try {
            firebase = FirebaseApp.getInstance();
        } catch (IllegalStateException unset) {
            firebase = FirebaseApp.initializeApp(context.getApplicationContext(), options);
        }
        if (firebase == null || !options.equals(firebase.getOptions())) {
            throw new IllegalStateException("Incompatible Firebase options");
        }
        prefs(context).edit().putString("firebase", new JSONObject().put("projectId", projectId).put("applicationId", applicationId)
            .put("apiKey", apiKey).put("senderId", senderId).toString()).apply();
    }

    private void handleMessage(String input, JavaScriptReplyProxy reply) {
        String id = "";
        try {
            JSONObject request = new JSONObject(input);
            id = request.optString("id");
            String action = request.getString("action");
            if ("status".equals(action)) {
                respond(reply, id, null);
                return;
            }
            if ("disable".equals(action)) {
                clearBinding(activity);
                respond(reply, id, null);
                return;
            }
            if ("settings".equals(action)) {
                activity.startActivity(new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, activity.getPackageName())
                    .putExtra(Settings.EXTRA_CHANNEL_ID, channelId(activity)));
                respond(reply, id, null);
                return;
            }
            boolean enable = "enable".equals(action);
            if (!enable && !"sync".equals(action)) {
                respond(reply, id, "OS_PUSH_INVALID_ACTION");
                return;
            }
            String sessionId = request.optString("sessionId");
            if (!OsOrderPushPolicy.validId(sessionId)) {
                respond(reply, id, "OS_PUSH_SESSION_REQUIRED");
                return;
            }
            String storeId = request.isNull("storeId") ? "" : request.optString("storeId");
            if ((!storeId.isEmpty() && !OsOrderPushPolicy.validId(storeId)) || (isStore(activity) && storeId.isEmpty())) {
                respond(reply, id, "OS_PUSH_STORE_REQUIRED");
                return;
            }
            storeId = storeId.toLowerCase(Locale.ROOT);
            SharedPreferences saved = prefs(activity);
            if (!enable && (!saved.getBoolean("enabled", false) || !sessionId.equals(saved.getString("sessionId", "")))) {
                clearBinding(activity);
                respond(reply, id, null);
                return;
            }
            if (!enable && isStore(activity) && !storeId.equals(saved.getString("storeId", ""))) {
                respond(reply, id, "OS_PUSH_SCOPE_CHANGED");
                return;
            }
            if (GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(activity) != 0) {
                respond(reply, id, "OS_PUSH_GOOGLE_PLAY_UNAVAILABLE");
                return;
            }
            JSONObject config = request.optJSONObject("firebase");
            if (config != null) configure(activity, config);
            else FirebaseApp.getInstance();
            if (canNotify(activity)) {
                registerToken(id, sessionId, storeId, reply, enable);
                return;
            }
            if (enable && "prompt".equals(permission()) && pendingPermission == null) {
                pendingPermission = new PermissionRequest(id, sessionId, storeId, reply);
                try {
                    activity.requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, PERMISSION_REQUEST);
                    saved.edit().putBoolean("permissionAsked", true).apply();
                } catch (RuntimeException error) {
                    pendingPermission = null;
                    respond(reply, id, "OS_PUSH_PERMISSION_DENIED");
                }
                return;
            }
            respond(reply, id, "OS_PUSH_PERMISSION_DENIED");
        } catch (Exception error) {
            respond(reply, id, "OS_PUSH_CONFIGURATION_FAILED");
        }
    }

    private void registerToken(String id, String sessionId, String storeId, JavaScriptReplyProxy reply, boolean enable) {
        if ((enable || !isStore(activity)) && !bindSession(activity, sessionId, storeId)) {
            respond(reply, id, "OS_PUSH_REGISTRATION_FAILED");
            return;
        }
        try {
            FirebaseMessaging messaging = FirebaseMessaging.getInstance();
            if (!isStore(activity)) messaging.setAutoInitEnabled(true);
            messaging.getToken().addOnSuccessListener(token -> {
                if (saveToken(activity, sessionId, storeId, token)) respond(reply, id, null);
                else respond(reply, id, "OS_PUSH_SESSION_CHANGED");
            }).addOnFailureListener(error -> respond(reply, id, "OS_PUSH_REGISTRATION_FAILED"));
        } catch (IllegalStateException error) {
            respond(reply, id, "OS_PUSH_CONFIGURATION_FAILED");
        }
    }

    private static synchronized boolean bindSession(Context context, String sessionId, String storeId) {
        SharedPreferences saved = prefs(context);
        if (!sessionId.equals(saved.getString("sessionId", "")) || !storeId.equals(saved.getString("storeId", ""))) clearBinding(context);
        return saved.edit().putBoolean("enabled", true).putString("sessionId", sessionId).putString("storeId", storeId).commit();
    }

    private static synchronized boolean saveToken(Context context, String sessionId, String storeId, String token) {
        SharedPreferences saved = prefs(context);
        if (!saved.getBoolean("enabled", false) || !sessionId.equals(saved.getString("sessionId", ""))
            || !storeId.equals(saved.getString("storeId", ""))) return false;
        if (token == null || token.isEmpty()) return false;
        saved.edit().putString("token", token).apply();
        return true;
    }

    static void updateToken(Context context, String token) {
        String session = prefs(context).getString("sessionId", "");
        if (OsOrderPushPolicy.validId(session)) saveToken(context, session, prefs(context).getString("storeId", ""), token);
    }

    private static synchronized void clearBinding(Context context) {
        OsOrderPush bridge = attached.get();
        if (bridge != null) bridge.pendingPermission = null;
        SharedPreferences saved = prefs(context);
        boolean wasEnabled = saved.getBoolean("enabled", false);
        saved.edit().remove("enabled").remove("sessionId").remove("storeId").remove("token")
            .remove("lastDisplayedAt").remove("lastEventId").remove("lastEventType").remove("lastTestDisplayedAt")
            .remove("lastReceivedAt").remove("lastDeliveryError").commit();
        if (wasEnabled && !isStore(context)) {
            try {
                FirebaseMessaging.getInstance().setAutoInitEnabled(false);
            } catch (IllegalStateException ignored) {
                // The binding is already cleared.
            }
        }
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        for (StatusBarNotification notification : manager.getActiveNotifications()) {
            if (notification.getTag() != null && notification.getTag().startsWith(TAG_PREFIX)) {
                manager.cancel(notification.getTag(), notification.getId());
            }
        }
    }

    private static synchronized String installationId(Context context) {
        SharedPreferences saved = prefs(context);
        String id = saved.getString("installationId", "");
        if (!id.isEmpty()) return id;
        id = UUID.randomUUID().toString();
        saved.edit().putString("installationId", id).commit();
        return id;
    }

    private String permission() {
        if (canNotify(activity)) return "granted";
        if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            && (!prefs(activity).getBoolean("permissionAsked", false)
                || activity.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS))) return "prompt";
        return "denied";
    }

    private void respond(JavaScriptReplyProxy reply, String id, String error) {
        try {
            SharedPreferences saved = prefs(activity);
            boolean enabled = saved.getBoolean("enabled", false);
            String permission = permission();
            JSONObject result = new JSONObject().put("id", id).put("ok", error == null).put("enabled", enabled)
                .put("permission", permission).put("installationId", installationId(activity))
                .put("storeId", saved.getString("storeId", "").isEmpty() ? JSONObject.NULL : saved.getString("storeId", ""));
            addDiagnostics(activity, result);
            String token = saved.getString("token", "");
            if (error == null && enabled && "granted".equals(permission) && !token.isEmpty()) result.put("token", token);
            if (error != null) result.put("error", error);
            reply.postMessage(result.toString());
        } catch (Exception ignored) {
            // The page may already have navigated away.
        }
    }

    private static boolean canNotify(Context context) {
        if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || !manager.areNotificationsEnabled()) return false;
        NotificationChannel channel = manager.getNotificationChannel(channelId(context));
        return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    private static void createChannel(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(channelId(context)) != null) return;
        NotificationChannel channel = new NotificationChannel(channelId(context), isStore(context) ? "本部発注" : "本部受注", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription(isStore(context) ? "本部からの発注変更の連絡" : "加盟店からの発注と変更依頼");
        channel.enableVibration(true);
        channel.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
            new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build());
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(channel);
    }

    static synchronized void display(Context context, Map<String, String> data) {
        SharedPreferences saved = prefs(context);
        if (!saved.getBoolean("enabled", false)) return;
        String orderId = data.get("orderId");
        String type = data.get("type");
        String href = OsOrderPushPolicy.orderHref(isStore(context), saved.getString("sessionId", ""), saved.getString("storeId", ""), type,
            data.get("sessionId"), data.get("storeId"), orderId, data.get("eventId"));
        if (href == null) return;
        saved.edit().putLong("lastReceivedAt", System.currentTimeMillis()).apply();
        if (!canNotify(context)) return;
        String eventId = OsOrderPushPolicy.eventId(type, data.get("eventId"), orderId).toLowerCase(Locale.ROOT);
        String recentOrders = OsOrderPushPolicy.rememberOrder(saved.getString("seen", ""), eventId);
        if (recentOrders == null) return;

        createChannel(context);
        Intent intent = new Intent(context, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .setData(Uri.parse("foundr1://" + (isStore(context) ? "store" : "os") + "/hq-supply/" + eventId))
            .putExtra("foundr1_href", href);
        PendingIntent tap = PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String title = data.get("title");
        String body = data.get("body");
        Notification notification = new Notification.Builder(context, channelId(context))
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle(title == null || title.isEmpty() ? context.getString(R.string.app_name) : title)
            .setContentText(body == null || body.isEmpty() ? "新しい本部発注があります。" : body)
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .build();
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        try {
            manager.notify(TAG_PREFIX + eventId, 1, notification);
        } catch (SecurityException denied) {
            saved.edit().putString("lastDeliveryError", "OS_PUSH_PERMISSION_DENIED").apply();
            return;
        }

        long now = System.currentTimeMillis();
        SharedPreferences.Editor edit = saved.edit().putString("seen", recentOrders).putLong("lastDisplayedAt", now)
            .putString("lastEventId", eventId).putString("lastEventType", type).remove("lastDeliveryError");
        if ("hq_supply_test".equals(type)) edit.putLong("lastTestDisplayedAt", now);
        edit.commit();
    }

    static void addDiagnostics(Context context, JSONObject result) throws Exception {
        SharedPreferences saved = prefs(context);
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        NotificationChannel channel = manager == null ? null : manager.getNotificationChannel(channelId(context));
        int importance = channel == null ? NotificationManager.IMPORTANCE_UNSPECIFIED : channel.getImportance();
        result.put("channelImportance", importance).put("notificationsEnabled", canNotify(context))
            .put("bannersEnabled", canNotify(context) && importance >= NotificationManager.IMPORTANCE_HIGH)
            .put("lastDisplayedAt", saved.getLong("lastDisplayedAt", 0))
            .put("lastReceivedAt", saved.getLong("lastReceivedAt", 0))
            .put("lastDeliveryError", saved.getString("lastDeliveryError", ""))
            .put("lastTestDisplayedAt", saved.getLong("lastTestDisplayedAt", 0))
            .put("lastEventId", saved.getString("lastEventId", "")).put("lastEventType", saved.getString("lastEventType", ""));
    }
}

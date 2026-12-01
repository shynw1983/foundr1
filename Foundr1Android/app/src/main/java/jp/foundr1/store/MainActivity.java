package jp.foundr1.store;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.CalendarContract;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.DisplayCutout;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

public class MainActivity extends Activity {
    private static final int CAMERA_PERMISSION_REQUEST = 1001;
    private static final int FILE_CHOOSER_REQUEST = 1002;
    private static final int NOTIFICATION_PERMISSION_REQUEST = 1003;
    private static final int LOCATION_PERMISSION_REQUEST = 1004;
    private static final int STARTUP_PERMISSION_REQUEST = 1005;
    private static final int INSTALL_PERMISSION_REQUEST = 1006;
    private static final int DOWNLOAD_PERMISSION_REQUEST = 1007;
    private static final String OS_MOBILE_PACKAGE = "jp.foundr1.os.mobile";
    private static final String NOTIFICATION_CHANNEL_ID = "foundr1_store_orders";
    private static final long APP_UPDATE_CHECK_INTERVAL_MS = 60L * 60L * 1000L;

    private FrameLayout rootView;
    private WebView webView;
    private PermissionRequest pendingPermissionRequest;
    private String pendingGeolocationOrigin;
    private GeolocationPermissions.Callback pendingGeolocationCallback;
    private ValueCallback<Uri[]> filePathCallback;
    private long lastAppUpdateCheckAt = 0L;
    private int lastPromptedVersionCode = 0;
    private boolean appUpdateDialogShowing = false;
    private long pendingApkDownloadId = -1L;
    private long pendingCalendarDownloadId = -1L;
    private String pendingDownloadFileName;
    private String pendingDownloadMimeType;
    private String pendingDownloadBase64;
    private final BroadcastReceiver appUpdateDownloadReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (!DownloadManager.ACTION_DOWNLOAD_COMPLETE.equals(intent.getAction())) return;
            long downloadId = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L);
            if (downloadId < 0) return;
            if (downloadId == pendingApkDownloadId) {
                installDownloadedApk(downloadId);
                return;
            }
            if (downloadId == pendingCalendarDownloadId) {
                openDownloadedCalendar(downloadId);
            }
        }
    };

    @SuppressLint({ "SetJavaScriptEnabled", "AddJavascriptInterface" })
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        StoreNavigationBar.acceptLaunchIntent(this, getIntent());
        rootView = new FrameLayout(this);
        webView = new WebView(this);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        rootView.addView(webView);
        setContentView(rootView);
        applySystemBarInsets();

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(webView, true);

        createNotificationChannel();
        registerAppUpdateDownloadReceiver();
        requestStartupPermissionsIfNeeded();
        addStorePrinterBridgeIfAvailable();
        try {
            Object relay = Class.forName("jp.foundr1.store.StoreDeviceRelayBridge")
                .getConstructor(android.app.Activity.class, android.webkit.WebView.class).newInstance(this, webView);
            webView.addJavascriptInterface(relay, "Foundr1DeviceRelay");
        } catch (ClassNotFoundException ignored) {
            // Store-only native capability.
        } catch (Exception error) { android.util.Log.e("Foundr1Relay", "bridge initialization", error); }

        webView.addJavascriptInterface(new Foundr1NotificationBridge(), "Foundr1NativeNotifications");
        webView.addJavascriptInterface(new Foundr1CalendarBridge(), "Foundr1Calendar");
        webView.addJavascriptInterface(new Foundr1DownloadsBridge(), "Foundr1Downloads");
        invokeStoreOrderPush("attach", new Class<?>[] { android.app.Activity.class, WebView.class }, this, webView);
        invokeOsOrderPush("attach", new Class<?>[] { Activity.class, WebView.class }, this, webView);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                invokeOsOrderPush("onPageStarted", new Class<?>[] { Context.class, String.class }, MainActivity.this, url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isStaffCalendarUrl(uri)) {
                    downloadStaffCalendar(uri.toString());
                    return true;
                }
                String host = uri.getHost();
                if (host == null || host.endsWith("foundr1.jp") || host.equals("localhost") || host.equals("127.0.0.1")) {
                    return false;
                }
                return false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                persistWebSession();
                if (url != null) {
                    Uri page = Uri.parse(url);
                    String path = page.getPath();
                    boolean trusted = "https".equals(page.getScheme()) && ("www.foundr1.jp".equals(page.getHost()) || "foundr1.jp".equals(page.getHost()));
                    if (trusted && ("/store/login".equals(path) || "/store/logout".equals(path) || "/os/login".equals(path) || "/os/logout".equals(path))) {
                        invokeStoreOrderPush("clearBinding", new Class<?>[] { android.content.Context.class }, MainActivity.this);
                    }
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                pendingPermissionRequest = request;
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(request.getResources());
                } else {
                    requestPermissions(new String[] { Manifest.permission.CAMERA }, CAMERA_PERMISSION_REQUEST);
                }
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                if (hasLocationPermission()) {
                    callback.invoke(origin, true, false);
                    return;
                }
                pendingGeolocationOrigin = origin;
                pendingGeolocationCallback = callback;
                requestPermissions(new String[] {
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION
                }, LOCATION_PERMISSION_REQUEST);
            }

            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
                if (MainActivity.this.filePathCallback != null) {
                    MainActivity.this.filePathCallback.onReceiveValue(null);
                }
                MainActivity.this.filePathCallback = filePathCallback;
                startActivityForResult(fileChooserParams.createIntent(), FILE_CHOOSER_REQUEST);
                return true;
            }
        });

        webView.loadUrl(getString(R.string.default_app_url));
        handleLaunchIntent(getIntent());
        checkNativeAppUpdateIfNeeded(false);
    }

    @Override
    protected void onResume() {
        super.onResume();
        getWindow().getDecorView().post(() -> StoreNavigationBar.apply(this));
        if (webView != null) webView.onResume();
        invokeStoreOrderPush("refresh", new Class<?>[] { android.content.Context.class }, this);
        if ("jp.foundr1.store".equals(getPackageName())) {
            try {
                Class.forName("jp.foundr1.store.StoreDeviceRelayLifecycle")
                    .getMethod("resumeIfRequested", android.content.Context.class).invoke(null, this);
            } catch (ReflectiveOperationException error) {
                android.util.Log.e("Foundr1Relay", "automatic resume", error);
            }
        }
        if (pendingApkDownloadId >= 0 && canInstallUnknownApps()) {
            installDownloadedApk(pendingApkDownloadId);
        }
        checkNativeAppUpdateIfNeeded(true);
    }

    private void invokeStoreOrderPush(String method, Class<?>[] types, Object... args) {
        if (!"jp.foundr1.store".equals(getPackageName())) return;
        try {
            Class.forName("jp.foundr1.store.StoreOrderPush").getMethod(method, types).invoke(null, args);
        } catch (ReflectiveOperationException ignored) {
            // Other app flavors do not include the phone notification module.
        }
    }

    private void invokeOsOrderPush(String method, Class<?>[] types, Object... args) {
        if (!OS_MOBILE_PACKAGE.equals(getPackageName()) && !"jp.foundr1.store".equals(getPackageName())) return;
        try {
            Class.forName("jp.foundr1.store.OsOrderPush").getMethod(method, types).invoke(null, args);
        } catch (ReflectiveOperationException error) {
            android.util.Log.w("Foundr1OsPush", "OS notification bridge failed");
        }
    }

    @Override
    protected void onPause() {
        persistWebSession();
        if (webView != null) webView.onPause();
        invokeStoreOrderPush("refreshWidgets", new Class<?>[] { android.content.Context.class }, this);
        super.onPause();
    }

    @Override
    protected void onStop() {
        persistWebSession();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        persistWebSession();
        try {
            unregisterReceiver(appUpdateDownloadReceiver);
        } catch (Exception ignored) {
            // Receiver may already be unregistered if the activity is recreated quickly.
        }
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        StoreNavigationBar.acceptLaunchIntent(this, intent);
        StoreNavigationBar.apply(this);
        handleLaunchIntent(intent);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, android.content.Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        invokeStoreOrderPush("onActivityResult", new Class<?>[] { android.content.Context.class, int.class, int.class, Intent.class }, this, requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST && filePathCallback != null) {
            Uri[] results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
        if (requestCode == INSTALL_PERMISSION_REQUEST && pendingApkDownloadId >= 0 && canInstallUnknownApps()) {
            installDownloadedApk(pendingApkDownloadId);
        }
    }

    @Override
    public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        getWindow().getDecorView().post(() -> StoreNavigationBar.apply(this));
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) StoreNavigationBar.apply(this);
    }

    private void applySystemBarInsets() {
        Window window = getWindow();
        rootView.setBackgroundColor(0xFFF8FAFC);
        window.setStatusBarColor(0xFFF8FAFC);
        window.setNavigationBarColor(0xFF0F172A);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                controller.setSystemBarsAppearance(
                    WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS,
                    WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                );
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            window.getDecorView().setSystemUiVisibility(
                window.getDecorView().getSystemUiVisibility() | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
            );
        }
        rootView.setOnApplyWindowInsetsListener((view, insets) -> {
            int top = insets.getSystemWindowInsetTop();
            int bottom = insets.getSystemWindowInsetBottom();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                DisplayCutout cutout = insets.getDisplayCutout();
                if (cutout != null) {
                    top = Math.max(top, cutout.getSafeInsetTop());
                    bottom = Math.max(bottom, cutout.getSafeInsetBottom());
                }
            }
            FrameLayout.LayoutParams params = (FrameLayout.LayoutParams) webView.getLayoutParams();
            int nextTop = top + dp(8);
            if (params.topMargin != nextTop || params.bottomMargin != bottom) {
                params.topMargin = nextTop;
                params.bottomMargin = bottom;
                webView.setLayoutParams(params);
            }
            return insets;
        });
        rootView.requestApplyInsets();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(
            NOTIFICATION_CHANNEL_ID,
            "Foundr1 STORE",
            NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription("Web予約や店舗オペレーションの通知");
        channel.enableVibration(true);
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.createNotificationChannel(channel);
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < 33) return;
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, NOTIFICATION_PERMISSION_REQUEST);
    }

    private void requestStartupPermissionsIfNeeded() {
        List<String> permissions = new ArrayList<>();
        if (!hasLocationPermission()) {
            permissions.add(Manifest.permission.ACCESS_FINE_LOCATION);
            permissions.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (!OS_MOBILE_PACKAGE.equals(getPackageName()) && Build.VERSION.SDK_INT >= 33
            && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            permissions.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (!permissions.isEmpty()) {
            requestPermissions(permissions.toArray(new String[0]), STARTUP_PERMISSION_REQUEST);
        }
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean canShowNotifications() {
        return Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private void persistWebSession() {
        try {
            CookieManager.getInstance().flush();
        } catch (Exception ignored) {
            // Session persistence should not interrupt store operation.
        }
    }

    private void handleLaunchIntent(Intent intent) {
        if (intent == null || webView == null) return;
        String href = intent.getStringExtra("foundr1_href");
        if (href == null || href.trim().isEmpty()) return;
        webView.post(() -> webView.loadUrl(resolveAppUrl(href)));
        intent.removeExtra("foundr1_href");
    }

    private String resolveAppUrl(String href) {
        String value = href == null ? "" : href.trim();
        if (value.startsWith("https://") || value.startsWith("http://")) return value;
        String base = getString(R.string.default_app_url);
        try {
            URL url = new URL(base);
            return new URL(url, value.startsWith("/") ? value : "/" + value).toString();
        } catch (Exception error) {
            return base;
        }
    }

    private void checkNativeAppUpdateIfNeeded(boolean throttled) {
        long now = System.currentTimeMillis();
        if (throttled && now - lastAppUpdateCheckAt < APP_UPDATE_CHECK_INTERVAL_MS) return;
        lastAppUpdateCheckAt = now;
        String appKey = getAppKey();
        if (appKey.isEmpty()) return;
        String manifestUrl = getAppOrigin() + "/downloads/" + appKey + "/version.json?t=" + now;

        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                URL url = new URL(manifestUrl);
                connection = (HttpURLConnection) url.openConnection();
                connection.setConnectTimeout(8000);
                connection.setReadTimeout(8000);
                connection.setRequestProperty("Cache-Control", "no-store");
                if (connection.getResponseCode() < 200 || connection.getResponseCode() >= 300) return;

                BufferedReader reader = new BufferedReader(new InputStreamReader(connection.getInputStream()));
                StringBuilder json = new StringBuilder();
                String line;
                while ((line = reader.readLine()) != null) {
                    json.append(line);
                }
                reader.close();

                JSONObject payload = new JSONObject(json.toString());
                if (OS_MOBILE_PACKAGE.equals(getPackageName()) && !OS_MOBILE_PACKAGE.equals(payload.optString("packageName"))) return;
                int latestVersionCode = payload.optInt("versionCode", 0);
                int currentVersionCode = getCurrentVersionCode();
                if (latestVersionCode <= currentVersionCode || latestVersionCode <= lastPromptedVersionCode) return;

                String versionName = payload.optString("versionName", "");
                String title = payload.optString("title", getString(R.string.app_name));
                String downloadPath = payload.optString("latestDownloadPath", payload.optString("downloadPath", ""));
                if (downloadPath.trim().isEmpty()) return;
                String downloadUrl = resolveReleaseUrl(downloadPath);
                runOnUiThread(() -> showAppUpdateDialog(title, versionName, latestVersionCode, downloadUrl));
            } catch (Exception ignored) {
                // Native app update checks should never block WebView operation.
            } finally {
                if (connection != null) connection.disconnect();
            }
        }).start();
    }

    private int getCurrentVersionCode() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                return (int) getPackageManager().getPackageInfo(getPackageName(), 0).getLongVersionCode();
            }
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionCode;
        } catch (Exception error) {
            return 0;
        }
    }

    private String getAppKey() {
        String packageName = getPackageName();
        if (OS_MOBILE_PACKAGE.equals(packageName)) return "os-mobile";
        if (packageName.endsWith(".store")) return "store";
        if (packageName.endsWith(".os")) return "os";
        if (packageName.endsWith(".member")) return "member";
        if (packageName.endsWith(".staff")) return "staff";
        return "";
    }

    private String getAppOrigin() {
        try {
            URL url = new URL(getString(R.string.default_app_url));
            return url.getProtocol() + "://" + url.getHost();
        } catch (Exception error) {
            return "https://www.foundr1.jp";
        }
    }

    private String resolveReleaseUrl(String pathOrUrl) {
        String value = pathOrUrl == null ? "" : pathOrUrl.trim();
        if (value.startsWith("https://") || value.startsWith("http://")) return value;
        return getAppOrigin() + (value.startsWith("/") ? value : "/" + value);
    }

    private void showAppUpdateDialog(String title, String versionName, int versionCode, String downloadUrl) {
        if (isFinishing() || appUpdateDialogShowing) return;
        appUpdateDialogShowing = true;
        lastPromptedVersionCode = versionCode;
        String versionLabel = versionName == null || versionName.trim().isEmpty()
            ? String.valueOf(versionCode)
            : versionName + " (" + versionCode + ")";
        new AlertDialog.Builder(this)
            .setTitle("新しいアプリ版があります")
            .setMessage(title + " " + versionLabel + " をダウンロードできます。")
            .setPositiveButton("ダウンロード", (dialog, which) -> {
                appUpdateDialogShowing = false;
                downloadNativeAppUpdate(title, versionLabel, downloadUrl);
            })
            .setNegativeButton("あとで", (dialog, which) -> {
                appUpdateDialogShowing = false;
                dialog.dismiss();
            })
            .setOnCancelListener((dialog) -> appUpdateDialogShowing = false)
            .show();
    }

    private void registerAppUpdateDownloadReceiver() {
        IntentFilter filter = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(appUpdateDownloadReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(appUpdateDownloadReceiver, filter);
        }
    }

    private void downloadNativeAppUpdate(String title, String versionLabel, String downloadUrl) {
        try {
            DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager == null) {
                openExternalDownload(downloadUrl);
                return;
            }

            String appKey = getAppKey().isEmpty() ? "app" : getAppKey();
            String fileName = "foundr1-" + appKey + "-" + sanitizeFileName(versionLabel) + ".apk";
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(downloadUrl));
            request.setTitle(title);
            request.setDescription("アプリ更新をダウンロードしています。");
            request.setMimeType("application/vnd.android.package-archive");
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setAllowedOverMetered(true);
            request.setAllowedOverRoaming(true);
            request.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, fileName);
            pendingApkDownloadId = manager.enqueue(request);
            Toast.makeText(this, "アプリ更新のダウンロードを開始しました。", Toast.LENGTH_LONG).show();
        } catch (Exception error) {
            openExternalDownload(downloadUrl);
        }
    }

    private void installDownloadedApk(long downloadId) {
        DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        if (manager == null) return;
        Uri apkUri = manager.getUriForDownloadedFile(downloadId);
        if (apkUri == null) {
            Toast.makeText(this, "更新ファイルを開けませんでした。", Toast.LENGTH_LONG).show();
            return;
        }
        if (!canInstallUnknownApps()) {
            showInstallPermissionDialog();
            return;
        }
        try {
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(installIntent);
            pendingApkDownloadId = -1L;
        } catch (Exception error) {
            Toast.makeText(this, "更新ファイルを開けませんでした。ダウンロード通知から開いてください。", Toast.LENGTH_LONG).show();
        }
    }

    private boolean canInstallUnknownApps() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls();
    }

    private void showInstallPermissionDialog() {
        if (isFinishing()) return;
        new AlertDialog.Builder(this)
            .setTitle("インストール許可が必要です")
            .setMessage("ダウンロードした更新をインストールするには、このアプリからのインストールを許可してください。")
            .setPositiveButton("設定を開く", (dialog, which) -> {
                Intent intent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getPackageName())
                );
                startActivityForResult(intent, INSTALL_PERMISSION_REQUEST);
            })
            .setNegativeButton("あとで", (dialog, which) -> dialog.dismiss())
            .show();
    }

    private void openExternalDownload(String downloadUrl) {
        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(downloadUrl)));
    }

    private boolean isStaffCalendarUrl(Uri uri) {
        if (uri == null) return false;
        String path = uri.getPath();
        return path != null
            && path.startsWith("/api/staff/shifts/")
            && path.endsWith("/calendar");
    }

    private void downloadStaffCalendar(String calendarUrl) {
        try {
            DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager == null) {
                openExternalDownload(calendarUrl);
                return;
            }

            String fileName = "foundr1-shift-" + System.currentTimeMillis() + ".ics";
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(calendarUrl));
            request.setTitle("Foundr1 シフト");
            request.setDescription("カレンダー予定を準備しています。");
            request.setMimeType("text/calendar");
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setAllowedOverMetered(true);
            request.setAllowedOverRoaming(true);
            request.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, fileName);

            String cookies = CookieManager.getInstance().getCookie(calendarUrl);
            if (cookies != null && !cookies.trim().isEmpty()) {
                request.addRequestHeader("Cookie", cookies);
            }

            pendingCalendarDownloadId = manager.enqueue(request);
            Toast.makeText(this, "カレンダー予定を準備しています。", Toast.LENGTH_SHORT).show();
        } catch (Exception error) {
            openExternalDownload(calendarUrl);
        }
    }

    private void openDownloadedCalendar(long downloadId) {
        DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        if (manager == null) return;
        Uri calendarUri = manager.getUriForDownloadedFile(downloadId);
        pendingCalendarDownloadId = -1L;
        if (calendarUri == null) {
            Toast.makeText(this, "カレンダー予定を開けませんでした。", Toast.LENGTH_LONG).show();
            return;
        }
        try {
            Intent calendarIntent = new Intent(Intent.ACTION_VIEW);
            calendarIntent.setDataAndType(calendarUri, "text/calendar");
            calendarIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            calendarIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(calendarIntent);
        } catch (Exception error) {
            Toast.makeText(this, "カレンダーアプリを開けませんでした。ダウンロード通知から開いてください。", Toast.LENGTH_LONG).show();
        }
    }

    private String sanitizeFileName(String value) {
        String safe = value == null ? "latest" : value.trim().replaceAll("[^0-9A-Za-z._-]+", "-");
        return safe.isEmpty() ? "latest" : safe;
    }

    private void showNativeNotification(String title, String body, String href, int notificationId) {
        if (!canShowNotifications()) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, "通知が許可されていません。", Toast.LENGTH_SHORT).show());
            return;
        }
        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        intent.putExtra("foundr1_href", href == null || href.trim().isEmpty() ? "/store/orders" : href);
        PendingIntent pendingIntent = PendingIntent.getActivity(
            this,
            notificationId,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        android.app.Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new android.app.Notification.Builder(this, NOTIFICATION_CHANNEL_ID)
            : new android.app.Notification.Builder(this);
        builder
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle(title == null || title.trim().isEmpty() ? "Foundr1 STORE" : title)
            .setContentText(body == null || body.trim().isEmpty() ? "新しい通知があります。" : body)
            .setStyle(new android.app.Notification.BigTextStyle().bigText(body == null ? "" : body))
            .setContentIntent(pendingIntent)
            .setAutoCancel(true)
            .setShowWhen(true)
            .setWhen(System.currentTimeMillis())
            .setPriority(android.app.Notification.PRIORITY_HIGH);

        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.notify(notificationId, builder.build());
    }

    private void addStorePrinterBridgeIfAvailable() {
        try {
            Class<?> bridgeClass = Class.forName("jp.foundr1.store.Foundr1PrinterBridge");
            Object bridge = bridgeClass.getConstructor(MainActivity.class).newInstance(this);
            webView.addJavascriptInterface(bridge, "Foundr1Printer");
        } catch (ClassNotFoundException ignored) {
            // Printer support is included only in the Store APK.
        } catch (Exception error) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, "プリンターブリッジを初期化できませんでした。", Toast.LENGTH_LONG).show());
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        invokeOsOrderPush("onPermissionResult", new Class<?>[] { Activity.class, int.class }, this, requestCode);
        if (requestCode == 7341) {
            try {
                Class.forName("jp.foundr1.store.StoreAndBleScale")
                    .getMethod("onPermissionResult", Context.class, int.class).invoke(null, this, requestCode);
            } catch (ClassNotFoundException ignored) {
                // Store-only peripheral permission callback.
            } catch (Exception error) { android.util.Log.e("Foundr1Scale", "Bluetooth permission callback", error); }
        }
        if (requestCode == CAMERA_PERMISSION_REQUEST && pendingPermissionRequest != null) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                pendingPermissionRequest.grant(pendingPermissionRequest.getResources());
            } else {
                pendingPermissionRequest.deny();
            }
            pendingPermissionRequest = null;
        }
        if ((requestCode == LOCATION_PERMISSION_REQUEST || requestCode == STARTUP_PERMISSION_REQUEST) && pendingGeolocationCallback != null) {
            boolean granted = hasLocationPermission();
            pendingGeolocationCallback.invoke(pendingGeolocationOrigin, granted, false);
            pendingGeolocationOrigin = null;
            pendingGeolocationCallback = null;
        }
        if (requestCode == DOWNLOAD_PERMISSION_REQUEST) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED && pendingDownloadBase64 != null) {
                String result = saveBase64Download(pendingDownloadFileName, pendingDownloadMimeType, pendingDownloadBase64);
                try {
                    JSONObject saved = new JSONObject(result);
                    if (!saved.optBoolean("ok")) {
                        Toast.makeText(this, saved.optString("error", "ファイルを保存できませんでした。"), Toast.LENGTH_LONG).show();
                    }
                } catch (Exception error) {
                    Toast.makeText(this, "ファイルを保存できませんでした。", Toast.LENGTH_LONG).show();
                }
            } else {
                Toast.makeText(this, "ファイルを保存する権限が許可されませんでした。", Toast.LENGTH_LONG).show();
            }
            clearPendingDownload();
        }
    }

    public class Foundr1NotificationBridge {
        @JavascriptInterface
        public boolean isAvailable() {
            return true;
        }

        @JavascriptInterface
        public boolean canShow() {
            return canShowNotifications();
        }

        @JavascriptInterface
        public String show(String payloadJson) {
            try {
                JSONObject payload = new JSONObject(payloadJson);
                String title = payload.optString("title", "Foundr1 STORE");
                String body = payload.optString("body", payload.optString("message", "新しい通知があります。"));
                String href = payload.optString("href", "/store/orders");
                String tag = payload.optString("tag", title + ":" + body);
                int notificationId = Math.abs(tag.hashCode());
                runOnUiThread(() -> showNativeNotification(title, body, href, notificationId));
                return "{\"ok\":true}";
            } catch (Exception error) {
                String message = error.getMessage() == null ? "通知を表示できませんでした。" : error.getMessage();
                return "{\"ok\":false,\"error\":\"" + jsonEscape(message) + "\"}";
            }
        }
    }

    public class Foundr1CalendarBridge {
        @JavascriptInterface
        public boolean isAvailable() {
            return true;
        }

        @JavascriptInterface
        public String addEvent(String payloadJson) {
            try {
                JSONObject payload = new JSONObject(payloadJson);
                String title = payload.optString("title", "Foundr1 シフト");
                String startDate = payload.optString("startDate", "");
                String startTime = payload.optString("startTime", "");
                String endDate = payload.optString("endDate", startDate);
                String endTime = payload.optString("endTime", "");
                Date start = parseJstDateTime(startDate, startTime);
                Date end = parseJstDateTime(endDate, endTime);
                if (start == null || end == null || end.getTime() <= start.getTime()) {
                    return "{\"ok\":false,\"error\":\"カレンダー日時が不正です。\"}";
                }

                Intent intent = new Intent(Intent.ACTION_INSERT)
                    .setData(CalendarContract.Events.CONTENT_URI)
                    .putExtra(CalendarContract.Events.TITLE, title)
                    .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, start.getTime())
                    .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, end.getTime())
                    .putExtra(CalendarContract.Events.EVENT_TIMEZONE, "Asia/Tokyo")
                    .putExtra(CalendarContract.Events.DESCRIPTION, payload.optString("description", ""))
                    .putExtra(CalendarContract.Events.EVENT_LOCATION, payload.optString("location", ""));
                startActivity(intent);
                return "{\"ok\":true}";
            } catch (Exception error) {
                String message = error.getMessage() == null ? "カレンダーを開けませんでした。" : error.getMessage();
                return "{\"ok\":false,\"error\":\"" + jsonEscape(message) + "\"}";
            }
        }
    }

    public class Foundr1DownloadsBridge {
        @JavascriptInterface
        public boolean isAvailable() {
            return true;
        }

        @JavascriptInterface
        public boolean supportsImages() {
            return true;
        }

        @JavascriptInterface
        public String saveBase64(String fileName, String mimeType, String base64Data) {
            try {
                DownloadFilePolicy.Download download = DownloadFilePolicy.prepare(fileName, mimeType, base64Data);
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                    && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                    if (pendingDownloadBase64 != null) {
                        return "{\"ok\":false,\"error\":\"前の保存の権限確認を完了してから、もう一度保存してください。\"}";
                    }
                    pendingDownloadFileName = download.fileName;
                    pendingDownloadMimeType = download.mimeType;
                    pendingDownloadBase64 = base64Data;
                    runOnUiThread(() -> requestPermissions(
                        new String[] { Manifest.permission.WRITE_EXTERNAL_STORAGE },
                        DOWNLOAD_PERMISSION_REQUEST
                    ));
                    return "{\"ok\":true,\"pending\":true}";
                }
                return saveDownload(download);
            } catch (Exception error) {
                return downloadError(error);
            }
        }
    }

    private String saveBase64Download(String requestedFileName, String requestedMimeType, String base64Data) {
        try {
            return saveDownload(DownloadFilePolicy.prepare(requestedFileName, requestedMimeType, base64Data));
        } catch (Exception error) {
            return downloadError(error);
        }
    }

    private String saveDownload(DownloadFilePolicy.Download download) {
        Uri mediaUri = null;
        File outputFile = null;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, download.fileName);
                values.put(MediaStore.MediaColumns.MIME_TYPE, download.mimeType);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Foundr1");
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                mediaUri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (mediaUri == null) throw new IllegalStateException("保存先を作成できませんでした。");
                try (OutputStream output = getContentResolver().openOutputStream(mediaUri)) {
                    if (output == null) throw new IllegalStateException("保存先を開けませんでした。");
                    output.write(download.bytes);
                }
                values.clear();
                values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                if (getContentResolver().update(mediaUri, values, null, null) < 1) {
                    throw new IllegalStateException("保存を完了できませんでした。もう一度保存してください。");
                }
            } else {
                File downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (!downloads.exists() && !downloads.mkdirs()) throw new IllegalStateException("Downloadsフォルダを作成できませんでした。");
                outputFile = uniqueDownloadFile(downloads, download.fileName);
                try (OutputStream output = new FileOutputStream(outputFile)) {
                    output.write(download.bytes);
                }
            }
            runOnUiThread(() -> Toast.makeText(MainActivity.this, "Downloadsに保存しました。", Toast.LENGTH_LONG).show());
            return "{\"ok\":true}";
        } catch (Exception error) {
            try {
                if (mediaUri != null) getContentResolver().delete(mediaUri, null, null);
                if (outputFile != null) outputFile.delete();
            } catch (Exception cleanupError) {
                android.util.Log.w("Foundr1Downloads", "incomplete download cleanup", cleanupError);
            }
            return downloadError(error);
        }
    }

    private File uniqueDownloadFile(File directory, String fileName) throws java.io.IOException {
        int dot = fileName.lastIndexOf('.');
        String stem = dot > 0 ? fileName.substring(0, dot) : fileName;
        String extension = dot > 0 ? fileName.substring(dot) : "";
        for (int index = 0; index < 1000; index++) {
            File candidate = new File(directory, index == 0 ? fileName : stem + " (" + index + ")" + extension);
            if (candidate.createNewFile()) return candidate;
        }
        throw new java.io.IOException("同じ名前の保存ファイルが多すぎます。ファイル名を変更してください。");
    }

    private String downloadError(Exception error) {
        String message = error.getMessage() == null ? "ファイルを保存できませんでした。" : error.getMessage();
        return "{\"ok\":false,\"error\":\"" + jsonEscape(message) + "\"}";
    }

    private void clearPendingDownload() {
        pendingDownloadFileName = null;
        pendingDownloadMimeType = null;
        pendingDownloadBase64 = null;
    }

    private Date parseJstDateTime(String date, String time) {
        try {
            if (date == null || !date.matches("\\d{4}-\\d{2}-\\d{2}")) return null;
            if (time == null || !time.matches("\\d{2}:\\d{2}")) return null;
            SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.US);
            format.setTimeZone(TimeZone.getTimeZone("Asia/Tokyo"));
            format.setLenient(false);
            return format.parse(date + " " + time);
        } catch (Exception error) {
            return null;
        }
    }

    private String jsonEscape(String value) {
        return value
            .replace("\\", "\\\\")
            .replace("\"", "\\\"")
            .replace("\n", "\\n")
            .replace("\r", "\\r");
    }

}

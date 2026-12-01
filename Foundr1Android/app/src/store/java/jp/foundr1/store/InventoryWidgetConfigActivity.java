package jp.foundr1.store;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

public class InventoryWidgetConfigActivity extends Activity {
    private static final String SESSION_CHANGED = "登录已变化，请重新打开设置。/ ログインが変わりました。設定を開き直してください。";

    private static final class Choice {
        final String id;
        final String name;

        Choice(String id, String name) {
            this.id = id == null ? "" : id.trim();
            this.name = name == null ? "" : name.trim();
        }

        @Override public String toString() { return name; }
    }

    private int widgetId = AppWidgetManager.INVALID_APPWIDGET_ID;
    private Spinner languageSpinner;
    private Spinner storeSpinner;
    private Spinner brandSpinner;
    private Spinner leftShortcut, rightShortcut;
    private final Spinner[] deviceSpinners = new Spinner[StoreWidgetDevicesData.SLOT_COUNT];
    private TextView deviceStatus;
    private final List<Choice> devices = new ArrayList<>();
    private final java.util.Map<String, JSONObject> deviceRows = new java.util.HashMap<>();
    private boolean devicesLoading;
    private int deviceSequence;
    private String configurationSession;
    private String choicesStoreId = "";
    private final List<Choice> shortcuts = new ArrayList<>();
    private TextView scopeSummary;
    private TextView status;
    private ProgressBar loading;
    private Button saveButton;
    private final List<Choice> stores = new ArrayList<>();
    private final List<Choice> brands = new ArrayList<>();
    private String savedStoreId = "";
    private String savedBrandId = "";
    private int brandLoadSequence = 0;
    private String brandChoicesStoreId = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        configurationSession = InventoryApiClient.sessionKey();
        setResult(RESULT_CANCELED);
        widgetId = getIntent().getIntExtra(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID
        );
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish();
            return;
        }
        savedStoreId = InventoryWidgetProvider.storeId(this, widgetId);
        savedBrandId = InventoryWidgetProvider.brandId(this, widgetId);
        setContentView(buildContent());
        loadStores();
    }

    private View buildContent() {
        ScrollView scroll = new ScrollView(this);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(24), dp(24), dp(24), dp(28));
        root.setBackgroundColor(Color.WHITE);
        scroll.addView(root, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView title = new TextView(this);
        title.setText("小组件设置 / ウィジェット設定");
        title.setTextColor(Color.rgb(20, 43, 35));
        title.setTextSize(21);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        root.addView(title, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(54)));

        TextView help = new TextView(this);
        help.setText("App 切店时，小组件仍使用固定门店。\nアプリで店舗を切り替えても、固定した店舗を使います。");
        help.setTextColor(Color.DKGRAY);
        help.setTextSize(14);
        help.setLineSpacing(0, 1.15f);
        LinearLayout.LayoutParams helpParams = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        helpParams.setMargins(0, 0, 0, dp(18));
        root.addView(help, helpParams);

        languageSpinner = addField(root, "1  言語 / 语言");
        ArrayAdapter<Choice> languageAdapter = adapter(listOf(
            new Choice(InventoryWidgetProvider.LANGUAGE_JA, "日本語"),
            new Choice(InventoryWidgetProvider.LANGUAGE_ZH, "中文")
        ));
        languageSpinner.setAdapter(languageAdapter);
        languageSpinner.setSelection(InventoryWidgetProvider.LANGUAGE_ZH.equals(
            InventoryWidgetProvider.language(this, widgetId)
        ) ? 1 : 0);

        storeSpinner = addField(root, "2  固定店舗 / 固定门店");
        brandSpinner = addField(root, "3  ブランド / 品牌");
        storeSpinner.setEnabled(false);
        brandSpinner.setEnabled(false);

        TextView shortcutHelp = new TextView(this);
        shortcutHelp.setText("大尺寸的两个快捷项 / 大きいウィジェットのショートカット\n网络预约控制整家店；离店提醒控制当前账号。\nWeb予約は店舗全体、離店通知はログイン中のアカウントに適用されます。");
        shortcutHelp.setTextSize(14);
        shortcutHelp.setTextColor(Color.rgb(82, 106, 95));
        shortcutHelp.setPadding(0, dp(14), 0, dp(6));
        root.addView(shortcutHelp);
        for (String key : StoreWidgetControlsPolicy.CHOICES) shortcuts.add(new Choice(key,
            StoreWidgetControlsPolicy.title(key, true) + " / " + StoreWidgetControlsPolicy.title(key, false)));
        leftShortcut = addField(root, "左侧 / 左");
        rightShortcut = addField(root, "右侧 / 右");
        leftShortcut.setAdapter(adapter(shortcuts));
        rightShortcut.setAdapter(adapter(shortcuts));
        String[] savedShortcuts = InventoryWidgetProvider.shortcuts(this, widgetId);
        leftShortcut.setSelection(indexOf(shortcuts, savedShortcuts[0]));
        rightShortcut.setSelection(indexOf(shortcuts, savedShortcuts[1]));

        TextView deviceHelp = new TextView(this);
        deviceHelp.setText("设备或场景快捷按钮 / 機器・シーンのショートカット\n右侧四个按钮可各选设备或场景，点击后确认执行。\n右側の4つのボタンに機器・シーンを選択できます。タップ後に確認して実行します。");
        deviceHelp.setTextSize(14); deviceHelp.setTextColor(Color.rgb(82, 106, 95));
        deviceHelp.setPadding(0, dp(14), 0, dp(6)); root.addView(deviceHelp);
        String[] positions = { "左上", "左下", "右上", "右下" };
        for (int slot = 0; slot < deviceSpinners.length; slot++)
            deviceSpinners[slot] = addField(root, "快捷按钮 " + (slot + 1) + " / ボタン " + (slot + 1) + "  ·  " + positions[slot]);
        deviceStatus = new TextView(this); deviceStatus.setTextSize(13); deviceStatus.setTextColor(Color.rgb(82, 106, 95)); root.addView(deviceStatus);
        Button retryDevices = new Button(this); retryDevices.setText("刷新设备与场景 / 機器・シーン一覧を再読込");
        retryDevices.setOnClickListener(v -> { Choice store = selected(storeSpinner, stores); if (store != null && !store.id.isEmpty()) loadDevices(store.id); });
        root.addView(retryDevices);

        scopeSummary = new TextView(this);
        scopeSummary.setText("—");
        scopeSummary.setTextColor(Color.rgb(19, 78, 58));
        scopeSummary.setTextSize(16);
        scopeSummary.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        scopeSummary.setGravity(Gravity.CENTER_VERTICAL);
        scopeSummary.setPadding(dp(14), dp(10), dp(14), dp(10));
        scopeSummary.setBackground(rounded(Color.rgb(236, 244, 240), 12));
        LinearLayout.LayoutParams scopeParams = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(58));
        scopeParams.setMargins(0, dp(8), 0, dp(10));
        root.addView(scopeSummary, scopeParams);

        status = new TextView(this);
        status.setTextColor(Color.GRAY);
        status.setTextSize(13);
        status.setGravity(Gravity.CENTER_VERTICAL);
        root.addView(status, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(38)));

        loading = new ProgressBar(this);
        LinearLayout.LayoutParams loadingParams = new LinearLayout.LayoutParams(dp(34), dp(34));
        loadingParams.gravity = Gravity.CENTER_HORIZONTAL;
        root.addView(loading, loadingParams);

        saveButton = new Button(this);
        saveButton.setText("保存 / 保存する");
        saveButton.setTextColor(Color.WHITE);
        saveButton.setTextSize(16);
        saveButton.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        saveButton.setBackground(rounded(Color.rgb(19, 78, 58), 12));
        saveButton.setEnabled(false);
        saveButton.setAlpha(0.45f);
        saveButton.setOnClickListener(view -> save());
        LinearLayout.LayoutParams saveParams = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56));
        saveParams.setMargins(0, dp(8), 0, 0);
        root.addView(saveButton, saveParams);

        languageSpinner.setOnItemSelectedListener(simpleSelection(this::updateScopeSummary));
        storeSpinner.setOnItemSelectedListener(simpleSelection(() -> {
            Choice store = selected(storeSpinner, stores);
            updateScopeSummary();
            if (store != null && !store.id.isEmpty()) { loadBrands(store.id); loadDevices(store.id); }
            else {
                clearBrands(); deviceSequence++; resetDevices();
                if (stores.size() > 1) {
                    loading.setVisibility(View.GONE);
                    status.setText("请选择固定门店。/ 固定する店舗を選択してください。");
                }
            }
        }));
        brandSpinner.setOnItemSelectedListener(simpleSelection(this::updateScopeSummary));
        leftShortcut.setOnItemSelectedListener(simpleSelection(this::updateScopeSummary));
        rightShortcut.setOnItemSelectedListener(simpleSelection(this::updateScopeSummary));
        for (Spinner spinner : deviceSpinners) spinner.setOnItemSelectedListener(simpleSelection(this::updateScopeSummary));
        return scroll;
    }

    private void resetDevices() {
        devicesLoading = false; choicesStoreId = ""; devices.clear(); deviceRows.clear();
        devices.add(new Choice("", "未设置 / 未設定"));
        for (Spinner spinner : deviceSpinners) { spinner.setAdapter(adapter(devices)); spinner.setEnabled(false); }
        deviceStatus.setText("选择门店后读取 / 店舗を選択してください");
        updateScopeSummary();
    }

    void loadDevices(String storeId) {
        int sequence = ++deviceSequence;
        String session = configurationSession;
        String[] selectedKeys = new String[deviceSpinners.length];
        for (int i = 0; i < deviceSpinners.length; i++) {
            Choice current = selected(deviceSpinners[i], devices);
            selectedKeys[i] = storeId.equals(choicesStoreId) && current != null ? current.id
                : storeId.equals(savedStoreId) ? StoreWidgetDevicesData.slot(this, widgetId, i).optString("key") : "";
        }
        resetDevices(); choicesStoreId = storeId; devicesLoading = true;
        deviceStatus.setText("设备与场景读取中… / 機器・シーンを読み込み中…"); updateScopeSummary();
        new Thread(() -> {
            java.util.concurrent.FutureTask<JSONObject> sceneRead = new java.util.concurrent.FutureTask<>(() -> readSceneList(storeId, session));
            new Thread(sceneRead, "foundr1-widget-scene-list").start();
            JSONObject body = null, sceneBody = null; Exception error = null, sceneError = null;
            try { body = readDeviceList(storeId, session); } catch (Exception problem) { error = problem; }
            try { sceneBody = sceneRead.get(); } catch (Exception problem) {
                sceneError = problem.getCause() instanceof Exception ? (Exception)problem.getCause() : problem;
            }
            JSONObject result = body, sceneResult = sceneBody; Exception failure = error, sceneFailure = sceneError;
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed() || sequence != deviceSequence || !isSelectedStore(storeId)) return;
                devicesLoading = false;
                if (!hasConfigurationSession()) {
                    deviceStatus.setText(SESSION_CHANGED);
                    updateScopeSummary();
                    return;
                }
                if (failure == null) {
                    JSONArray rows = result.optJSONArray("devices");
                    for (int i = 0; rows != null && i < rows.length(); i++) {
                        JSONObject device = rows.optJSONObject(i);
                        if (StoreWidgetDevicePolicy.selectable(device)) addTarget(device, false);
                    }
                }
                if (sceneFailure == null) {
                    JSONArray rows = sceneResult.optJSONArray("scenes");
                    for (int i = 0; rows != null && i < rows.length(); i++) {
                        JSONObject scene = rows.optJSONObject(i);
                        if (StoreWidgetScenePolicy.validScene(scene)) try { addTarget(StoreWidgetScenePolicy.binding(scene), true); }
                        catch (org.json.JSONException impossible) { throw new IllegalArgumentException(impossible); }
                    }
                }
                // Preserve only the integration that failed; a successful list remains authoritative.
                for (int i = 0; i < deviceSpinners.length; i++) {
                    JSONObject saved = StoreWidgetDevicesData.slot(this, widgetId, i);
                    boolean scene = StoreWidgetScenePolicy.isScene(saved);
                    if (storeId.equals(saved.optString("store")) && StoreWidgetScenePolicy.validBinding(saved)
                        && (scene ? sceneFailure != null : failure != null) && !deviceRows.containsKey(saved.optString("key"))) addTarget(saved, scene);
                }
                deviceStatus.setText(failure == null && sceneFailure == null
                    ? "场景在 Store 设备页编辑。快捷按钮跟随门店，不受品牌筛选影响。/ シーンはStoreの機器ページで編集できます。店舗に紐付き、ブランド共通です。"
                    : "部分清单读取失败，已保留原绑定。可刷新后再选。/ 一部の一覧を取得できません。保存済みの設定を保持しました。再読込してください。");
                for (int i = 0; i < deviceSpinners.length; i++) {
                    deviceSpinners[i].setAdapter(adapter(devices));
                    deviceSpinners[i].setSelection(Math.max(0, indexOf(devices, selectedKeys[i])));
                    deviceSpinners[i].setEnabled(true);
                }
                updateScopeSummary();
            });
        }, "foundr1-widget-shortcut-list").start();
    }
    JSONObject readDeviceList(String storeId, String session) throws Exception { return InventoryApiClient.loadDevices(storeId, "", session); }
    JSONObject readSceneList(String storeId, String session) throws Exception { return InventoryApiClient.loadScenes(storeId, session); }
    private void addTarget(JSONObject target, boolean scene) {
        String key = target.optString("key");
        if (deviceRows.containsKey(key)) return;
        String label = scene ? StoreWidgetScenePolicy.name(target.optString("name"), true) + " / " + target.optString("name") : target.optString("name");
        devices.add(new Choice(key, (scene ? "场景 / シーン · " : "设备 / 機器 · ") + label)); deviceRows.put(key, target);
    }

    private Spinner addField(LinearLayout root, String labelText) {
        TextView label = new TextView(this);
        label.setText(labelText);
        label.setTextColor(Color.rgb(35, 62, 52));
        label.setTextSize(14);
        label.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        LinearLayout.LayoutParams labelParams = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(34));
        labelParams.setMargins(0, dp(4), 0, 0);
        root.addView(label, labelParams);
        Spinner spinner = new Spinner(this, Spinner.MODE_DROPDOWN);
        spinner.setPadding(dp(10), 0, dp(8), 0);
        GradientDrawable background = rounded(Color.rgb(245, 247, 246), 10);
        background.setStroke(dp(1), Color.rgb(210, 219, 215));
        spinner.setBackground(background);
        LinearLayout.LayoutParams spinnerParams = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52));
        spinnerParams.setMargins(0, 0, 0, dp(8));
        root.addView(spinner, spinnerParams);
        return spinner;
    }

    private void loadStores() {
        loading.setVisibility(View.VISIBLE);
        status.setText("门店读取中… / 店舗を読み込み中…");
        new Thread(() -> {
            try {
                JSONArray rows = readStoreList(configurationSession);
                runOnUiThread(() -> {
                    if (isFinishing() || isDestroyed()) return;
                    if (hasConfigurationSession()) showStores(rows);
                    else showReadFailure(SESSION_CHANGED);
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    if (!isFinishing() && !isDestroyed()) showError(error);
                });
            }
        }, "foundr1-widget-config-stores").start();
    }

    JSONArray readStoreList(String session) throws Exception { return InventoryApiClient.loadWidgetStores(session); }
    JSONArray readBrandList(String storeId, String session) throws Exception {
        return InventoryApiClient.loadConfiguration(storeId, session).getJSONArray("brands");
    }

    private void showStores(JSONArray rows) {
        stores.clear();
        stores.add(new Choice("", "请选择门店 / 店舗を選択"));
        for (int index = 0; index < rows.length(); index += 1) {
            JSONObject row = rows.optJSONObject(index);
            if (row == null) continue;
            Choice store = new Choice(row.optString("id"), row.optString("name"));
            if (!store.id.isEmpty() && !store.name.isEmpty()) stores.add(store);
        }
        storeSpinner.setAdapter(adapter(stores));
        storeSpinner.setEnabled(stores.size() > 1);
        int selection = indexOf(stores, savedStoreId);
        storeSpinner.setSelection(selection >= 0 ? selection : 0);
        loading.setVisibility(View.GONE);
        if (stores.size() <= 1) {
            status.setText("没有可操作门店。请先在 Foundr1 Store 登录有门店权限的账号。\n操作可能な店舗がありません。店舗権限のあるアカウントでログインしてください。");
        } else {
            status.setText("请选择固定门店。/ 固定する店舗を選択してください。");
        }
        updateScopeSummary();
    }

    private void loadBrands(String storeId) {
        clearBrands();
        int sequence = brandLoadSequence;
        loading.setVisibility(View.VISIBLE);
        status.setText("品牌读取中… / ブランドを読み込み中…");
        new Thread(() -> {
            try {
                JSONArray rows = readBrandList(storeId, configurationSession);
                runOnUiThread(() -> {
                    if (!isCurrentBrandRead(sequence, storeId)) return;
                    if (hasConfigurationSession()) showBrands(storeId, rows);
                    else showReadFailure(SESSION_CHANGED);
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    if (isCurrentBrandRead(sequence, storeId)) showError(error);
                });
            }
        }, "foundr1-widget-config-brands").start();
    }

    private boolean isCurrentBrandRead(int sequence, String storeId) {
        return !isFinishing() && !isDestroyed() && sequence == brandLoadSequence && isSelectedStore(storeId);
    }

    private boolean isSelectedStore(String storeId) {
        Choice selectedStore = selected(storeSpinner, stores);
        return selectedStore != null && storeId.equals(selectedStore.id);
    }

    private void showBrands(String storeId, JSONArray rows) {
        brandChoicesStoreId = storeId;
        brands.clear();
        brands.add(new Choice("", "全ブランド / 全部品牌"));
        for (int index = 0; index < rows.length(); index += 1) {
            JSONObject row = rows.optJSONObject(index);
            if (row == null) continue;
            Choice brand = new Choice(row.optString("id"), row.optString("name"));
            if (!brand.id.isEmpty() && !brand.name.isEmpty()) brands.add(brand);
        }
        brandSpinner.setAdapter(adapter(brands));
        brandSpinner.setEnabled(true);
        brandSpinner.setSelection(storeId.equals(savedStoreId) ? Math.max(0, indexOf(brands, savedBrandId)) : 0);
        loading.setVisibility(View.GONE);
        status.setText("控制范围确认后保存。/ 操作範囲を確認して保存してください。");
        updateScopeSummary();
    }

    private void clearBrands() {
        brandChoicesStoreId = "";
        brandLoadSequence += 1;
        brands.clear();
        brands.add(new Choice("", "全ブランド / 全部品牌"));
        brandSpinner.setAdapter(adapter(brands));
        brandSpinner.setEnabled(false);
        updateScopeSummary();
    }

    private void showError(Exception error) {
        showReadFailure(error.getMessage() == null
            ? "读取失败，请先打开 Foundr1 Store 登录。\n読み込みに失敗しました。Foundr1 Storeでログインしてください。"
            : error.getMessage());
    }

    private void showReadFailure(String message) {
        loading.setVisibility(View.GONE);
        storeSpinner.setEnabled(stores.size() > 1);
        status.setText(message);
        updateScopeSummary();
    }

    private boolean hasConfigurationSession() {
        return !configurationSession.isEmpty() && configurationSession.equals(InventoryApiClient.sessionKey());
    }

    private boolean scopeLoaded(Choice store) {
        return store != null && !store.id.isEmpty() && store.id.equals(brandChoicesStoreId)
            && store.id.equals(choicesStoreId) && !devicesLoading;
    }

    private void updateScopeSummary() {
        Choice store = selected(storeSpinner, stores);
        Choice brand = selected(brandSpinner, brands);
        boolean chinese = languageSpinner != null && languageSpinner.getSelectedItemPosition() == 1;
        String allBrands = chinese ? "全部品牌" : "全ブランド";
        String storeLabel = store == null || store.id.isEmpty() ? (chinese ? "未选择门店" : "店舗未選択") : store.name;
        String brandLabel = brand == null || brand.id.isEmpty() ? allBrands : brand.name;
        if (scopeSummary != null) scopeSummary.setText(storeLabel + "  ·  " + brandLabel);
        boolean duplicate = leftShortcut != null && rightShortcut != null
            && leftShortcut.getSelectedItemPosition() == rightShortcut.getSelectedItemPosition();
        boolean duplicateDevice = duplicateDevices();
        if (duplicate && status != null) status.setText(chinese ? "请选择两个不同的快捷项。" : "異なるショートカットを選択してください。");
        else if (scopeLoaded(store) && status != null && hasConfigurationSession()) status.setText(chinese ? "点击小组件门店名，可随时调整。" : "ウィジェットの店舗名からいつでも変更できます。");
        if (duplicateDevice && status != null) status.setText(chinese ? "请选择不同的设备或场景。" : "異なる機器・シーンを選択してください。");
        boolean ready = scopeLoaded(store) && !duplicate && !duplicateDevice && hasConfigurationSession();
        if (saveButton != null) {
            saveButton.setEnabled(ready);
            saveButton.setAlpha(ready ? 1f : 0.45f);
        }
    }

    private boolean duplicateDevices() {
        java.util.Set<String> selectedKeys = new java.util.HashSet<>();
        for (Spinner spinner : deviceSpinners) {
            Choice choice = selected(spinner, devices);
            if (choice != null && !choice.id.isEmpty() && !selectedKeys.add(choice.id)) return true;
        }
        return false;
    }

    private void save() {
        if (!hasConfigurationSession()) {
            showReadFailure(SESSION_CHANGED);
            return;
        }
        Choice language = (Choice) languageSpinner.getSelectedItem();
        Choice store = selected(storeSpinner, stores);
        Choice brand = selected(brandSpinner, brands);
        if (!scopeLoaded(store)) return;
        Choice left = selected(leftShortcut, shortcuts), right = selected(rightShortcut, shortcuts);
        if (left == null || right == null || left.id.equals(right.id)) return;
        if (duplicateDevices()) return;
        JSONObject[] targets = new JSONObject[deviceSpinners.length];
        for (int slot = 0; slot < targets.length; slot++) {
            Choice choice = selected(deviceSpinners[slot], devices);
            targets[slot] = choice == null ? null : deviceRows.get(choice.id);
        }
        InventoryWidgetProvider.saveConfiguration(
            this,
            widgetId,
            language == null ? InventoryWidgetProvider.LANGUAGE_JA : language.id,
            store.id,
            store.name,
            brand == null ? "" : brand.id,
            brand == null || brand.id.isEmpty() ? "" : brand.name
        );
        InventoryWidgetProvider.saveShortcuts(this, widgetId, left.id, right.id);
        StoreWidgetDevicesData.saveSlots(this, widgetId, targets);
        String session = InventoryApiClient.sessionKey();
        for (JSONObject device : targets) {
            if (device != null && !StoreWidgetScenePolicy.isScene(device) && device.has("fetchedAt")) StoreWidgetDevicesData.save(this, session, store.id, device.optString("key"),
                StoreWidgetDevicesData.beginRead(session, store.id, device.optString("key")), device);
        }
        InventoryWidgetProvider.refreshWidget(this, widgetId);
        Intent result = new Intent();
        result.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId);
        setResult(RESULT_OK, result);
        finish();
    }

    private ArrayAdapter<Choice> adapter(List<Choice> choices) {
        ArrayAdapter<Choice> adapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, choices);
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        return adapter;
    }

    private List<Choice> listOf(Choice first, Choice second) {
        List<Choice> choices = new ArrayList<>();
        choices.add(first);
        choices.add(second);
        return choices;
    }

    private int indexOf(List<Choice> choices, String id) {
        for (int index = 0; index < choices.size(); index += 1) {
            if (choices.get(index).id.equals(id)) return index;
        }
        return -1;
    }

    private Choice selected(Spinner spinner, List<Choice> choices) {
        if (spinner == null || choices.isEmpty()) return null;
        int position = spinner.getSelectedItemPosition();
        return position >= 0 && position < choices.size() ? choices.get(position) : null;
    }

    private AdapterView.OnItemSelectedListener simpleSelection(Runnable action) {
        return new AdapterView.OnItemSelectedListener() {
            @Override public void onItemSelected(AdapterView<?> parent, View view, int position, long id) { action.run(); }
            @Override public void onNothingSelected(AdapterView<?> parent) { action.run(); }
        };
    }

    private GradientDrawable rounded(int color, int radiusDp) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(dp(radiusDp));
        return drawable;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}

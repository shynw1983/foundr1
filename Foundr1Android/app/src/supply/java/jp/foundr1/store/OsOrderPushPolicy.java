package jp.foundr1.store;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

final class OsOrderPushPolicy {
    private static final Pattern ID = Pattern.compile("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}", Pattern.CASE_INSENSITIVE);
    private static final int RECENT_ORDER_LIMIT = 256;

    private OsOrderPushPolicy() {}

    static boolean validId(String value) {
        return value != null && ID.matcher(value).matches();
    }

    static boolean storeApp(String packageName) {
        return "jp.foundr1.store".equals(packageName);
    }

    static boolean isSupplyType(String type) {
        return "hq_supply_order".equals(type) || "hq_supply_change_requested".equals(type)
            || "hq_supply_change_applied".equals(type) || "hq_supply_test".equals(type);
    }

    static String eventId(String type, String eventId, String orderId) {
        if ("hq_supply_order".equals(type) && eventId == null) return validId(orderId) ? orderId : null;
        return validId(eventId) ? eventId : null;
    }

    static String orderHref(boolean storeApp, String currentSession, String currentStore, String type,
                            String session, String store, String order, String eventId) {
        if (!isSupplyType(type) || !validId(currentSession) || !currentSession.equals(session) || !validId(store)) return null;
        if (storeApp && (!validId(currentStore) || !currentStore.equalsIgnoreCase(store))) return null;
        if (!storeApp && validId(currentStore) && !currentStore.equalsIgnoreCase(store)) return null;
        if (storeApp && ("hq_supply_order".equals(type) || "hq_supply_change_requested".equals(type))) return null;
        if (!storeApp && "hq_supply_change_applied".equals(type)) return null;
        if (eventId(type, eventId, order) == null) return null;
        String href = (storeApp ? "/store" : "/os") + "/supply-orders?storeId=" + store.toLowerCase(Locale.ROOT);
        if ("hq_supply_test".equals(type) && (order == null || order.isEmpty())) return href;
        return validId(order) ? href + "&orderId=" + order.toLowerCase(Locale.ROOT) : null;
    }

    static String rememberOrder(String storedOrders, String order) {
        if (!validId(order)) return null;
        String normalizedOrder = order.toLowerCase(Locale.ROOT);
        List<String> recentOrders = new ArrayList<>();
        if (!storedOrders.isEmpty()) recentOrders.addAll(Arrays.asList(storedOrders.split(",")));
        if (recentOrders.contains(normalizedOrder)) return null;
        recentOrders.add(normalizedOrder);
        int oldestRetainedIndex = Math.max(0, recentOrders.size() - RECENT_ORDER_LIMIT);
        return String.join(",", recentOrders.subList(oldestRetainedIndex, recentOrders.size()));
    }
}

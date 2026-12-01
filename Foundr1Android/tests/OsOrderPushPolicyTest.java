package jp.foundr1.store;

import java.util.Locale;

public final class OsOrderPushPolicyTest {
    private static final String TYPE = "hq_supply_order";
    private static final String SESSION = "ec4266cd-2e14-4ecb-a71b-b1d0943e46ce";
    private static final String OTHER_SESSION = "f0568027-3ce9-4ba2-be2c-76e4c4cc1047";
    private static final String STORE = "4ea1c61b-5c1a-40b8-94ea-c4394b03a280";
    private static final String ORDER = "86ff18fe-9e1c-4c96-804d-ee5751dcc6b2";

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    private static String href(String currentSession, String type, String session, String store, String order) {
        return OsOrderPushPolicy.orderHref(false, currentSession, "", type, session, store, order, null);
    }

    public static void main(String[] args) {
        String expectedHref = "/os/supply-orders?storeId=" + STORE + "&orderId=" + ORDER;
        check(expectedHref.equals(href(SESSION, TYPE, SESSION, STORE, ORDER)),
            "authorized delivery opens the exact stores' HQ supply order");
        check(expectedHref.equals(href(SESSION, TYPE, SESSION, STORE, ORDER.toUpperCase(Locale.ROOT))),
            "deep links use the normalized order id");
        check(href(SESSION, "store_order", SESSION, STORE, ORDER) == null,
            "messages for other features do not open HQ orders");
        check(href(SESSION, TYPE, OTHER_SESSION, STORE, ORDER) == null,
            "messages for the previous login are rejected");
        check(href("", TYPE, "", STORE, ORDER) == null,
            "a signed-out device rejects the message");
        check(href(SESSION, TYPE, SESSION, STORE + "&orderId=" + ORDER, ORDER) == null,
            "query parameters cannot be injected through a store id");
        check(href(SESSION, TYPE, SESSION, STORE, "https://example.com") == null,
            "order ids cannot be used to navigate elsewhere");
        check(href(SESSION, TYPE, SESSION, STORE, null) == null,
            "partial FCM payloads are ignored");

        String changeId = "764d6c9a-9d1f-4d0a-9127-305a5a8ce109";
        check(expectedHref.equals(OsOrderPushPolicy.orderHref(false, SESSION, "", "hq_supply_change_requested", SESSION, STORE, ORDER, changeId)),
            "headquarters change requests open the actual order");
        check(("/store/supply-orders?storeId=" + STORE + "&orderId=" + ORDER).equals(
            OsOrderPushPolicy.orderHref(true, SESSION, STORE, "hq_supply_change_applied", SESSION, STORE, ORDER, changeId)),
            "approved store changes open the Store order page");
        check(OsOrderPushPolicy.orderHref(true, SESSION, OTHER_SESSION, "hq_supply_change_applied", SESSION, STORE, ORDER, changeId) == null,
            "an event for another bound store is rejected");
        check(OsOrderPushPolicy.orderHref(true, SESSION, "", "hq_supply_change_applied", SESSION, STORE, ORDER, changeId) == null,
            "Store needs an explicit bound store");
        check(OsOrderPushPolicy.orderHref(true, SESSION, STORE, "hq_supply_change_requested", SESSION, STORE, ORDER, changeId) == null,
            "Store does not receive headquarters approval requests");
        check(OsOrderPushPolicy.orderHref(false, SESSION, "", "hq_supply_change_applied", SESSION, STORE, ORDER, changeId) == null,
            "headquarters does not receive Store approval results");
        check(OsOrderPushPolicy.orderHref(false, SESSION, STORE, TYPE, SESSION, OTHER_SESSION, ORDER, changeId) == null,
            "scoped headquarters bindings cannot receive another store");
        check(OsOrderPushPolicy.orderHref(false, SESSION, "", "hq_supply_change_requested", SESSION, STORE, ORDER, null) == null,
            "a change needs a dedicated UUID event identity");
        check(("/store/supply-orders?storeId=" + STORE).equals(
            OsOrderPushPolicy.orderHref(true, SESSION, STORE, "hq_supply_test", SESSION, STORE, null, changeId)),
            "a self-test can open the list without inventing a real order");
        check(OsOrderPushPolicy.orderHref(true, SESSION, STORE, "hq_supply_test", OTHER_SESSION, STORE, null, changeId) == null,
            "self-tests are limited to the active login");
        check(OsOrderPushPolicy.orderHref(true, SESSION, STORE, "hq_supply_test", SESSION, STORE, null, "test") == null,
            "self-tests need UUID identities");
        check(changeId.equals(OsOrderPushPolicy.eventId("hq_supply_change_requested", changeId, ORDER)),
            "separate changes on one order retain separate dedup identities");

        String storedOrders = OsOrderPushPolicy.rememberOrder("", ORDER);
        check(ORDER.equals(storedOrders), "record the notified order for subsequent deliveries");
        check(OsOrderPushPolicy.rememberOrder(storedOrders, ORDER.toUpperCase(Locale.ROOT)) == null,
            "a resent order is suppressed after restoring the persisted data");
        for (int index = 0; index < 300; index++) {
            String nextOrder = String.format(Locale.ROOT, "00000000-0000-0000-0000-%012x", index);
            storedOrders = OsOrderPushPolicy.rememberOrder(storedOrders, nextOrder);
        }
        check(storedOrders.split(",").length == 256, "the persisted history is bounded");
        check(OsOrderPushPolicy.rememberOrder(storedOrders, "00000000-0000-0000-0000-00000000012b") == null,
            "the most recent alert remains suppressed");
        check(OsOrderPushPolicy.rememberOrder(storedOrders, ORDER) != null,
            "older ids are evicted at the retention limit");
        System.out.println("OS supply push policy checks passed");
    }
}

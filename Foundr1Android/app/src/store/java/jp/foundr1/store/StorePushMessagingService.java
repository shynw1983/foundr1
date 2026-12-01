package jp.foundr1.store;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import org.json.JSONObject;

public class StorePushMessagingService extends FirebaseMessagingService {
    @Override public void onNewToken(String token) {
        OsOrderPush.updateToken(this, token);
        StoreOrderPush.prefs(this).edit().putString("fcmToken", token).apply();
        StoreOrderPush.enqueueSync(this);
    }
    @Override public void onMessageReceived(RemoteMessage message) {
        if (OsOrderPushPolicy.isSupplyType(message.getData().get("type"))) {
            OsOrderPush.display(this, message.getData());
            return;
        }
        StoreOrderPush.display(this, new JSONObject(message.getData()), message.getPriority() == RemoteMessage.PRIORITY_HIGH);
    }
}

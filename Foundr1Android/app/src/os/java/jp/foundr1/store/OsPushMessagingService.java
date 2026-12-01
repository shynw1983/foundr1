package jp.foundr1.store;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

public final class OsPushMessagingService extends FirebaseMessagingService {
    @Override
    public void onNewToken(String token) {
        OsOrderPush.updateToken(this, token);
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        OsOrderPush.display(this, message.getData());
    }
}

package jp.foundr1.store;

import android.app.Application;

public final class OsPushApplication extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        OsOrderPush.initialize(this);
    }
}

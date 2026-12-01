package jp.foundr1.store;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONObject;

/** A conservative server-time lower bound for the original monotonic Q-send instant. */
final class StoreRelayScaleClock {
    static final long MAX_RTT_MS=1250, MAX_ANCHOR_AGE_MS=15000, MAX_READING_AGE_MS=2000;
    private final SharedPreferences saved;
    private String scope="";
    private boolean protocolSeen;
    private long serverAtReceipt, receiptElapsed=-1;
    private String measurementContext="";
    private long lastQueryElapsed=-1,lastMapped=-1;
    private void resetSpan(){measurementContext="";lastQueryElapsed=-1;lastMapped=-1;}
    StoreRelayScaleClock(Context context) { saved=context.getSharedPreferences("store_relay_scale_clock",Context.MODE_PRIVATE); }
    private void activate(String token) {
        String next=StoreRelayDiagnostics.identity(token);
        if(scope.equals(next))return;
        scope=next;clear();resetSpan();
        protocolSeen=scope.equals(saved.getString("scope",""))&&saved.getBoolean("protocolSeen",false);
        if(!scope.equals(saved.getString("scope","")))saved.edit().clear().putString("scope",scope).apply();
    }
    synchronized void heartbeat(String token, JSONObject station, long requestedElapsed, long receivedElapsed) {
        activate(token);
        // Once advertised for this credential, neither restart nor a missing/invalid field may downgrade to wall time.
        if(!station.has("scaleServerNowMs"))return;
        if(!protocolSeen){protocolSeen=true;resetSpan();saved.edit().putString("scope",scope).putBoolean("protocolSeen",true).apply();}
        Object raw=station.opt("scaleServerNowMs");
        if(!(raw instanceof Number))return;
        double timestamp=((Number)raw).doubleValue();
        if(timestamp<=0||timestamp>9007199254740991d||timestamp!=Math.rint(timestamp)
            ||requestedElapsed<0||receivedElapsed<requestedElapsed||receivedElapsed-requestedElapsed>MAX_RTT_MS)return;
        serverAtReceipt=(long)timestamp;receiptElapsed=receivedElapsed;
    }
    synchronized Long measuredAt(String token,String context,long queryElapsed,long nowElapsed,long wallNow) {
        activate(token);
        if(!measurementContext.equals(context)){resetSpan();measurementContext=context;}
        long age=nowElapsed-queryElapsed;
        if(queryElapsed<0||age<0||age>MAX_READING_AGE_MS)return null;
        if(!protocolSeen)return wallNow-age; // Identified older servers retain the original protocol until upgraded.
        long anchorAge=nowElapsed-receiptElapsed;
        if(receiptElapsed<0||anchorAge<0||anchorAge>MAX_ANCHOR_AGE_MS)return null;
        // Response travel/parse time only makes this older than the true Q instant, never newer.
        try {
            long measured=Math.addExact(serverAtReceipt,Math.subtractExact(queryElapsed,receiptElapsed));
            if(lastQueryElapsed>=0){
                if(queryElapsed<=lastQueryElapsed)return null;
                // Across anchors, elapsed sample time may shrink but must never exceed real monotonic Q elapsed time.
                measured=Math.min(measured,Math.addExact(lastMapped,Math.subtractExact(queryElapsed,lastQueryElapsed)));
                if(measured<=lastMapped)return null;
            }
            if(measured<=0)return null;
            lastQueryElapsed=queryElapsed;lastMapped=measured;
            return measured;
        }catch(ArithmeticException ignored){return null;}
    }
    synchronized void clear() { receiptElapsed=-1;serverAtReceipt=0; }
}

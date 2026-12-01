package jp.foundr1.store;

import android.app.Application;
import android.content.Context;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=28,application=Application.class)
public class StoreRelayScaleClockTest {
    private static final String TOKEN="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",OTHER="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    private static final long SERVER=1800000000000L;
    private Context context;private StoreRelayScaleClock clock;
    @Before public void setup(){
        context=RuntimeEnvironment.getApplication();context.getSharedPreferences("store_relay_scale_clock",Context.MODE_PRIVATE).edit().clear().commit();
        clock=new StoreRelayScaleClock(context);
    }
    private JSONObject server(Object value)throws Exception{return new JSONObject().put("scaleServerNowMs",value);}
    @Test public void measurementUsesOriginalMonotonicQueryDespiteEitherWallClockError()throws Exception{
        clock.heartbeat(TOKEN,server(SERVER),1000,1100);
        assertEquals(Long.valueOf(SERVER-150),clock.measuredAt(TOKEN,"bowl-a",950,1100,SERVER));
        assertEquals(Long.valueOf(SERVER+25),clock.measuredAt(TOKEN,"bowl-a",1125,1200,SERVER+28800000));
        assertEquals(Long.valueOf(SERVER+125),clock.measuredAt(TOKEN,"bowl-a",1225,1300,SERVER-28800000));
    }
    @Test public void slowHeartbeatCannotCreateAnAnchorButKeepsAnExistingFreshOne()throws Exception{
        clock.heartbeat(TOKEN,server(SERVER),1000,2251);
        assertNull(clock.measuredAt(TOKEN,"bowl-a",2251,2251,SERVER));
        clock.heartbeat(TOKEN,server(SERVER),3000,3100);
        clock.heartbeat(TOKEN,server(SERVER+9000),4000,6000);
        assertEquals(Long.valueOf(SERVER+2900),clock.measuredAt(TOKEN,"bowl-a",6000,6000,SERVER));
        assertNull(clock.measuredAt(TOKEN,"bowl-a",18101,18101,SERVER));
    }
    @Test public void staleOrFutureMonotonicSamplesRemainRejected()throws Exception{
        clock.heartbeat(TOKEN,server(SERVER),1000,1100);
        assertNull(clock.measuredAt(TOKEN,"bowl-a",1200,1100,SERVER));
        assertNull(clock.measuredAt(TOKEN,"bowl-a",1000,3001,SERVER));
        assertEquals(Long.valueOf(SERVER+15000),clock.measuredAt(TOKEN,"bowl-a",16100,16100,SERVER));
        assertNull(clock.measuredAt(TOKEN,"bowl-a",16101,16101,SERVER));
    }
    @Test public void absentLegacyFieldFallsBackOnlyUntilTheAuthenticatedProtocolIsSeen()throws Exception{
        clock.heartbeat(TOKEN,new JSONObject(),1000,1100);
        assertEquals(Long.valueOf(SERVER-100),clock.measuredAt(TOKEN,"bowl-a",1000,1100,SERVER));
        clock.heartbeat(TOKEN,server("invalid"),1200,1300);
        assertNull(clock.measuredAt(TOKEN,"bowl-a",1300,1300,SERVER));
        clock.heartbeat(TOKEN,new JSONObject(),1400,1500);
        assertNull(clock.measuredAt(TOKEN,"bowl-a",1500,1500,SERVER));
        clock=new StoreRelayScaleClock(context);
        assertNull(clock.measuredAt(TOKEN,"bowl-a",1600,1600,SERVER));
    }
    @Test public void credentialRotationAndFailureDiscardTheAnchor()throws Exception{
        clock.heartbeat(TOKEN,server(SERVER),1000,1100);clock.clear();
        assertNull(clock.measuredAt(TOKEN,"bowl-a",1200,1200,SERVER));
        clock.heartbeat(TOKEN,server(SERVER),1300,1400);
        assertEquals(Long.valueOf(SERVER-10),clock.measuredAt(OTHER,"bowl-a",1500,1510,SERVER));
        clock.heartbeat(OTHER,server(SERVER+10000),1600,1700);
        assertEquals(Long.valueOf(SERVER+10010),clock.measuredAt(OTHER,"bowl-a",1710,1710,SERVER));
    }
    @Test public void invalidServerTimestampOrRoundTripNeverEnablesNewClock()throws Exception{
        for(Object value:new Object[]{0,-1,Double.NaN,Double.POSITIVE_INFINITY,1.5,"1800000000000"}){
            JSONObject station=new JSONObject();
            try{station=server(value);}catch(Exception invalidJson){station=server("invalid");}
            clock.heartbeat(TOKEN,station,1000,1100);
            assertNull(clock.measuredAt(TOKEN,"bowl-a",1100,1100,SERVER));
        }
        clock.heartbeat(TOKEN,server(SERVER),1200,1199);assertNull(clock.measuredAt(TOKEN,"bowl-a",1200,1200,SERVER));
        clock.heartbeat(TOKEN,server(SERVER),-1,100);assertNull(clock.measuredAt(TOKEN,"bowl-a",100,100,SERVER));
    }

    @Test public void improvingAnchorBiasNeverInflatesTheStableWindowSpan()throws Exception{
        clock.heartbeat(TOKEN,server(SERVER),1000,2000);
        assertEquals(Long.valueOf(SERVER+100),clock.measuredAt(TOKEN,"bowl-a",2100,2100,0));
        clock.heartbeat(TOKEN,server(SERVER+1800),2900,3000);
        assertEquals(Long.valueOf(SERVER+1100),clock.measuredAt(TOKEN,"bowl-a",3100,3100,0));
        clock.heartbeat(TOKEN,server(SERVER+2000),3300,4500);
        assertEquals(Long.valueOf(SERVER+2100),clock.measuredAt(TOKEN,"bowl-a",4600,4600,0));
    }
    @Test public void worseAnchorBiasDropsBackwardFramesAndNewContextStartsAnIndependentSpan()throws Exception{
        clock.heartbeat(TOKEN,server(SERVER),1000,2000);
        assertEquals(Long.valueOf(SERVER+100),clock.measuredAt(TOKEN,"bowl-a",2100,2100,0));
        clock.heartbeat(TOKEN,server(SERVER+200),2400,2500);
        assertNull(clock.measuredAt(TOKEN,"bowl-a",2200,2500,0));
        assertNull(clock.measuredAt(TOKEN,"bowl-a",2100,2500,0));
        assertEquals(Long.valueOf(SERVER+400),clock.measuredAt(TOKEN,"bowl-a",2700,2700,0));
        assertEquals(Long.valueOf(SERVER+300),clock.measuredAt(TOKEN,"bowl-b",2600,2700,0));
    }
}

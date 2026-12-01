package jp.foundr1.store;

import android.os.SystemClock;
import com.pusher.client.AuthorizationFailureException;
import com.pusher.client.Pusher;
import com.pusher.client.PusherOptions;
import com.pusher.client.channel.PrivateChannelEventListener;
import com.pusher.client.channel.PusherEvent;
import com.pusher.client.connection.ConnectionEventListener;
import com.pusher.client.connection.ConnectionState;
import com.pusher.client.connection.ConnectionStateChange;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/** Optional, station-scoped wake hints. The HTTPS heartbeat remains authoritative. */
final class StoreDeviceRelayRealtime {
    private static final String AUTH_URL = "https://www.foundr1.jp/api/store/device-relay/realtime-auth";
    private static final String WAKE_EVENT = "relay:wake";
    private static final long RETRY_MS = 60_000;
    private final StoreDeviceRelayService service;
    private Config config;
    private Pusher client;
    private boolean subscribed;
    private long retryAt;

    private static final class Config {
        final String token, key, cluster, channel;

        Config(String token, String key, String cluster, String channel) {
            this.token = token;
            this.key = key;
            this.cluster = cluster;
            this.channel = channel;
        }

        boolean matches(Config other) {
            return other != null && token.equals(other.token) && key.equals(other.key)
                && cluster.equals(other.cluster) && channel.equals(other.channel);
        }

        static Config parse(String token, String stationId, JSONObject json) {
            if (json == null) return null;
            String key = json.optString("key"), cluster = json.optString("cluster"), channel = json.optString("channel");
            if (!key.matches("[A-Za-z0-9_-]{1,128}") || !cluster.matches("[A-Za-z0-9-]{1,24}")
                    || !channel.equals("private-store-relay-" + stationId)) return null;
            return new Config(token, key, cluster, channel);
        }
    }

    StoreDeviceRelayRealtime(StoreDeviceRelayService service) {
        this.service = service;
    }

    synchronized void update(String token, String stationId, JSONObject json) {
        if (!service.currentToken(token)) return;
        Config next = Config.parse(token, stationId, json);
        if (config == null ? next != null : !config.matches(next)) {
            disconnect();
            config = next;
            retryAt = 0;
        }
        if (config == null || client != null || SystemClock.elapsedRealtime() < retryAt) return;
        // Replace the generation on retries as well, so delayed callbacks from an
        // earlier socket cannot revive readiness after its failed subscription.
        config = next;
        try {
            PusherOptions options = new PusherOptions().setCluster(next.cluster).setUseTLS(true)
                .setChannelAuthorizer((channel, socket) -> authorize(next, channel, socket));
            Pusher connection = new Pusher(next.key, options);
            client = connection;
            connection.subscribePrivate(next.channel, new PrivateChannelEventListener() {
                @Override public void onSubscriptionSucceeded(String channel) {
                    subscriptionSucceeded(next, channel);
                }
                @Override public void onAuthenticationFailure(String message, Exception error) {
                    fail(next, RETRY_MS);
                }
                @Override public void onEvent(PusherEvent event) {
                    if (WAKE_EVENT.equals(event.getEventName())) wake(next, event.getChannelName());
                }
            }, WAKE_EVENT);
            connection.connect(new ConnectionEventListener() {
                @Override public void onConnectionStateChange(ConnectionStateChange change) {
                    ConnectionState state = change.getCurrentState();
                    if (state != ConnectionState.CONNECTED) connectionLost(next, state == ConnectionState.DISCONNECTED);
                }
                @Override public void onError(String message, String code, Exception error) {
                    connectionLost(next, false);
                }
            }, ConnectionState.ALL);
        } catch (RuntimeException ignored) {
            fail(next, RETRY_MS);
        }
    }

    synchronized boolean isSubscribed(String token) {
        return subscribed && config != null && config.token.equals(token) && client != null
            && client.getConnection().getState() == ConnectionState.CONNECTED;
    }

    synchronized void stop() {
        config = null;
        disconnect();
    }

    private void disconnect() {
        Pusher previous = client;
        client = null;
        subscribed = false;
        if (previous != null) {
            try { previous.disconnect(); } catch (RuntimeException ignored) {}
        }
    }

    private synchronized void subscriptionSucceeded(Config source, String channel) {
        if (config != source || client == null || !source.channel.equals(channel)) return;
        subscribed = true;
        service.requestRealtimeWake(source.token);
    }

    private synchronized void wake(Config source, String channel) {
        if (config == source && source.channel.equals(channel) && isSubscribed(source.token))
            service.requestRealtimeWake(source.token);
    }

    private synchronized void connectionLost(Config source, boolean terminal) {
        if (config != source || client == null) return;
        subscribed = false;
        if (terminal) {
            // The SDK shuts down the old socket's workers on this transition.
            // Calling disconnect again can recreate its already closed event queue.
            client = null;
            retryAt = Math.max(retryAt, SystemClock.elapsedRealtime() + RETRY_MS);
        }
    }

    private synchronized void fail(Config source, long delay) {
        if (config != source) return;
        retryAt = delay == Long.MAX_VALUE ? delay : Math.max(retryAt, SystemClock.elapsedRealtime() + delay);
        disconnect();
    }

    private synchronized boolean current(Config source) {
        return config == source && client != null && service.currentToken(source.token);
    }

    private String authorize(Config source, String channel, String socket) {
        if (!source.channel.equals(channel) || !current(source))
            throw new AuthorizationFailureException("Relay subscription is no longer current");
        HttpURLConnection request = null;
        try {
            request = (HttpURLConnection)new URL(AUTH_URL).openConnection();
            request.setInstanceFollowRedirects(false);
            request.setConnectTimeout(5000);
            request.setReadTimeout(5000);
            request.setRequestMethod("POST");
            request.setDoOutput(true);
            request.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
            request.setRequestProperty("Authorization", "Bearer " + source.token);
            String body = "socket_id=" + URLEncoder.encode(socket, "UTF-8")
                + "&channel_name=" + URLEncoder.encode(channel, "UTF-8");
            try (OutputStream output = request.getOutputStream()) {
                output.write(body.getBytes(StandardCharsets.UTF_8));
            }
            int status = request.getResponseCode();
            if (status == 401 || status == 403) fail(source, Long.MAX_VALUE);
            if (status == 429) {
                long delay = RETRY_MS;
                String retryAfter = request.getHeaderField("Retry-After");
                if (retryAfter != null) {
                    try { delay = Math.max(delay, Long.parseLong(retryAfter) * 1000); }
                    catch (NumberFormatException ignored) {
                        delay = Math.max(delay, request.getHeaderFieldDate("Retry-After", 0) - System.currentTimeMillis());
                    }
                }
                fail(source, delay);
            }
            if (status != 200 || !current(source)) throw new AuthorizationFailureException("Relay subscription denied");
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(request.getInputStream(), StandardCharsets.UTF_8))) {
                char[] buffer = new char[512];
                StringBuilder response = new StringBuilder();
                int size;
                while ((size = reader.read(buffer)) != -1) {
                    if (response.length() + size > 8192) throw new AuthorizationFailureException("Relay subscription response too large");
                    response.append(buffer, 0, size);
                }
                return response.toString();
            }
        } catch (AuthorizationFailureException error) {
            throw error;
        } catch (Exception error) {
            throw new AuthorizationFailureException("Relay subscription unavailable", error);
        } finally {
            if (request != null) request.disconnect();
        }
    }
}

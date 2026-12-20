package com.aibutler.mobile;

import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * Batch J: native WebSocket transport for the Capacitor shell.
 *
 * The web/PWA still uses the browser WebSocket. The shell uses this plugin so
 * LAN ws:// works without relaxing the WebView mixed-content policy. Protocol
 * bytes and the /ws?token= handshake are unchanged; URLs (which contain tokens)
 * are never logged.
 */
@CapacitorPlugin(name = "ButlerWebSocket")
public class ButlerWebSocketPlugin extends Plugin {
    private static final int MAX_SOCKET_ID_LENGTH = 128;
    private static final int MAX_SOCKET_URL_LENGTH = 2048;

    private final OkHttpClient client = new OkHttpClient.Builder()
        .pingInterval(30, TimeUnit.SECONDS)
        .build();
    private final Map<String, WebSocket> sockets = new ConcurrentHashMap<>();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    @PluginMethod
    public void wsConnect(PluginCall call) {
        String id = call.getString("id");
        String url = call.getString("url");
        if (
            id == null ||
            id.isEmpty() ||
            id.length() > MAX_SOCKET_ID_LENGTH ||
            url == null ||
            url.isEmpty() ||
            url.length() > MAX_SOCKET_URL_LENGTH ||
            (!url.startsWith("ws://") && !url.startsWith("wss://"))
        ) {
            call.reject("invalid socket parameters");
            return;
        }
        if (sockets.containsKey(id)) {
            call.reject("socket already exists");
            return;
        }
        try {
            Request request = new Request.Builder().url(url).build();
            WebSocket socket = client.newWebSocket(request, new SocketListener(id));
            sockets.put(id, socket);
            call.resolve();
        } catch (IllegalArgumentException error) {
            call.reject("invalid socket url");
        } catch (Exception error) {
            call.reject("unable to connect socket");
        }
    }

    @PluginMethod
    public void wsSend(PluginCall call) {
        String id = call.getString("id");
        String data = call.getString("data");
        if (id == null || data == null) {
            call.reject("invalid socket message");
            return;
        }
        WebSocket socket = sockets.get(id);
        if (socket == null) {
            call.reject("socket not found");
            return;
        }
        if (!socket.send(data)) {
            call.reject("socket is closing");
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void wsClose(PluginCall call) {
        String id = call.getString("id");
        if (id == null) {
            call.reject("invalid socket id");
            return;
        }
        WebSocket socket = sockets.remove(id);
        if (socket != null) {
            socket.close(1000, "");
        }
        call.resolve();
    }

    private void emit(
        String id,
        String type,
        String data,
        Integer code,
        String reason
    ) {
        JSObject event = new JSObject();
        event.put("id", id);
        event.put("type", type);
        if (data != null) {
            event.put("data", data);
        }
        if (code != null) {
            event.put("code", code);
        }
        if (reason != null) {
            event.put("reason", reason);
        }
        mainHandler.post(() -> notifyListeners("wsEvent", event));
    }

    private void finish(String id, int code, String reason, boolean error) {
        if (sockets.remove(id) == null) {
            return;
        }
        if (error) {
            emit(id, "error", null, null, null);
        }
        emit(id, "close", null, code, reason == null ? "" : reason);
    }

    private final class SocketListener extends WebSocketListener {
        private final String id;

        private SocketListener(String id) {
            this.id = id;
        }

        @Override
        public void onOpen(WebSocket webSocket, Response response) {
            emit(id, "open", null, null, null);
        }

        @Override
        public void onMessage(WebSocket webSocket, String text) {
            emit(id, "message", text, null, null);
        }

        @Override
        public void onClosing(WebSocket webSocket, int code, String reason) {
            finish(id, code, reason, false);
            webSocket.close(1000, null);
        }

        @Override
        public void onClosed(WebSocket webSocket, int code, String reason) {
            finish(id, code, reason, false);
        }

        @Override
        public void onFailure(WebSocket webSocket, Throwable error, Response response) {
            finish(id, 1006, "", true);
        }
    }
}

package com.aibutler.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.AlarmClock;
import android.provider.CalendarContract;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

/**
 * Batch J: phone-local native capabilities. It never exposes an API key store.
 *
 * SMS, alarm and calendar are intentionally compose only: they open the
 * corresponding system UI and require the user to confirm. They do not declare
 * SEND_SMS, READ_SMS, READ_CALENDAR, WRITE_CALENDAR or exact alarm permissions.
 */
@CapacitorPlugin(
    name = "ButlerNative",
    permissions = {
        @Permission(alias = "camera", strings = { Manifest.permission.CAMERA }),
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class ButlerNativePlugin extends Plugin {
    private static final int MAX_TOKEN_LENGTH = 512;
    private static final String CALENDAR_MIME_TYPE = "vnd.android.cursor.dir/event";

    private ButlerSecureTokenStore tokenStore;

    @Override
    public void load() {
        tokenStore = new ButlerSecureTokenStore(getContext());
    }

    @PluginMethod
    public void getRuntimeInfo(PluginCall call) {
        JSObject result = new JSObject();
        result.put("platform", "android");
        result.put("nativeShell", true);

        JSObject capabilities = new JSObject();
        capabilities.put(
            "notifications",
            capability(true, "direct", notificationPermissionName())
        );
        capabilities.put(
            "scanner",
            capability(
                hasCamera(),
                "direct",
                permissionStateName(getPermissionState("camera"))
            )
        );
        capabilities.put(
            "sms",
            capability(
                canResolve(new Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:"))),
                "system_ui",
                "not_required"
            )
        );
        capabilities.put(
            "alarm",
            capability(
                canResolve(new Intent(AlarmClock.ACTION_SET_ALARM)) ||
                    canResolve(new Intent(AlarmClock.ACTION_SHOW_ALARMS)),
                "system_ui",
                "not_required"
            )
        );
        capabilities.put(
            "calendar",
            capability(
                canResolve(new Intent(Intent.ACTION_INSERT).setType(CALENDAR_MIME_TYPE)),
                "system_ui",
                "not_required"
            )
        );
        result.put("capabilities", capabilities);
        call.resolve(result);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        String permission = call.getString("permission");
        if (permission == null) {
            call.reject("permission is required");
            return;
        }
        if ("sms".equals(permission)) {
            resolvePermission(call, "not_required");
            return;
        }
        if ("notifications".equals(permission)) {
            if (
                Build.VERSION.SDK_INT < 33 ||
                getPermissionState("notifications") == PermissionState.GRANTED
            ) {
                resolvePermission(call, "granted");
                return;
            }
            requestPermissionForAlias("notifications", call, "permissionCallback");
            return;
        }
        if ("camera".equals(permission)) {
            if (getPermissionState("camera") == PermissionState.GRANTED) {
                resolvePermission(call, "granted");
                return;
            }
            requestPermissionForAlias("camera", call, "permissionCallback");
            return;
        }
        call.reject("unsupported permission");
    }

    @PermissionCallback
    private void permissionCallback(PluginCall call) {
        String permission = call.getString("permission", "");
        String state;
        if ("notifications".equals(permission)) {
            state = notificationPermissionName();
        } else if ("camera".equals(permission)) {
            state = permissionStateName(getPermissionState("camera"));
        } else {
            state = "unsupported";
        }
        resolvePermission(call, state);
    }

    @PluginMethod
    public void getToken(PluginCall call) {
        String kind = call.getString("kind");
        if (!isTokenKind(kind)) {
            call.reject("invalid token kind");
            return;
        }
        try {
            String value = tokenStore.getToken(kind);
            JSObject result = new JSObject();
            if (value == null) {
                result.put("value", JSONObject.NULL);
            } else {
                result.put("value", value);
            }
            call.resolve(result);
        } catch (Exception error) {
            call.reject("无法读取安全 Token");
        }
    }

    @PluginMethod
    public void setToken(PluginCall call) {
        String kind = call.getString("kind");
        String value = call.getString("value");
        if (!isTokenKind(kind) || value == null || value.length() > MAX_TOKEN_LENGTH) {
            call.reject("invalid token");
            return;
        }
        try {
            tokenStore.setToken(kind, value);
            call.resolve();
        } catch (Exception error) {
            call.reject("无法保存安全 Token");
        }
    }

    @PluginMethod
    public void clearToken(PluginCall call) {
        String kind = call.getString("kind");
        if (!isTokenKind(kind)) {
            call.reject("invalid token kind");
            return;
        }
        tokenStore.clearToken(kind);
        call.resolve();
    }

    @PluginMethod
    public void clearAllTokens(PluginCall call) {
        tokenStore.clearAllTokens();
        call.resolve();
    }

    @PluginMethod
    public void showNotification(PluginCall call) {
        Integer id = integerValue(call, "id");
        String title = call.getString("title");
        String body = call.getString("body");
        boolean hasAt = call.getData().has("at") && !call.getData().isNull("at");
        Long at = longValue(call, "at");
        if (
            id == null ||
            id < 1 ||
            title == null ||
            body == null ||
            title.isEmpty() ||
            body.isEmpty() ||
            title.length() > 80 ||
            body.length() > 500 ||
            (hasAt && (at == null || at < 0))
        ) {
            resolveFailure(call, "invalid_input", "通知参数无效");
            return;
        }
        if (!"granted".equals(notificationPermissionName())) {
            resolveFailure(call, "permission_denied", "通知权限未开启");
            return;
        }
        try {
            long triggerAt = at == null ? System.currentTimeMillis() : at.longValue();
            if (at == null || triggerAt <= System.currentTimeMillis()) {
                ButlerNotificationHelper.show(getContext(), id, title, body);
            } else {
                ButlerNotificationHelper.schedule(getContext(), id, title, body, triggerAt);
            }
            resolveSuccess(call, "completed");
        } catch (Exception error) {
            resolveFailure(call, "failed", "无法发送本地通知");
        }
    }

    @PluginMethod
    public void sendSms(PluginCall call) {
        String to = call.getString("to");
        String text = call.getString("text");
        if (to == null || text == null) {
            resolveFailure(call, "invalid_input", "短信收件人或内容无效");
            return;
        }
        String target = to.trim();
        if (
            target.isEmpty() ||
            target.length() > 32 ||
            text.isEmpty() ||
            text.length() > 1000
        ) {
            resolveFailure(call, "invalid_input", "短信收件人或内容无效");
            return;
        }
        Intent intent = new Intent(
            Intent.ACTION_SENDTO,
            Uri.parse("smsto:" + Uri.encode(target))
        );
        intent.putExtra("sms_body", text);
        startSystemIntent(call, intent, "未找到系统短信应用");
    }

    @PluginMethod
    public void setAlarm(PluginCall call) {
        Integer hour = integerValue(call, "hour");
        Integer minute = integerValue(call, "minute");
        String label = call.getString("label", "");
        if (
            hour == null ||
            hour < 0 ||
            hour > 23 ||
            minute == null ||
            minute < 0 ||
            minute > 59 ||
            label == null ||
            label.length() > 80
        ) {
            resolveFailure(call, "invalid_input", "闹钟参数无效");
            return;
        }
        Intent intent = new Intent(AlarmClock.ACTION_SET_ALARM);
        intent.putExtra(AlarmClock.EXTRA_HOUR, hour.intValue());
        intent.putExtra(AlarmClock.EXTRA_MINUTES, minute.intValue());
        if (!label.isEmpty()) {
            intent.putExtra(AlarmClock.EXTRA_MESSAGE, label);
        }
        startAlarmIntent(call, intent);
    }

    @PluginMethod
    public void addCalendarEvent(PluginCall call) {
        String title = call.getString("title");
        Long startAt = longValue(call, "startAt");
        Long endAt = longValue(call, "endAt");
        String notes = call.getString("notes");
        String location = call.getString("location");
        if (
            title == null ||
            title.isEmpty() ||
            title.length() > 200 ||
            startAt == null ||
            endAt == null ||
            endAt <= startAt ||
            (notes != null && notes.length() > 2000) ||
            (location != null && location.length() > 200)
        ) {
            resolveFailure(call, "invalid_input", "日历参数无效");
            return;
        }
        boolean allDay = Boolean.TRUE.equals(call.getBoolean("allDay", false));
        Intent intent = new Intent(Intent.ACTION_INSERT);
        intent.setData(CalendarContract.Events.CONTENT_URI);
        intent.putExtra(CalendarContract.Events.TITLE, title);
        intent.putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, startAt.longValue());
        intent.putExtra(CalendarContract.EXTRA_EVENT_END_TIME, endAt.longValue());
        intent.putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, allDay);
        if (notes != null && !notes.isEmpty()) {
            intent.putExtra(CalendarContract.Events.DESCRIPTION, notes);
        }
        if (location != null && !location.isEmpty()) {
            intent.putExtra(CalendarContract.Events.EVENT_LOCATION, location);
        }
        startSystemIntent(call, intent, "未找到系统日历应用");
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
        startSystemIntent(call, intent, "无法打开系统设置");
    }

    private boolean isTokenKind(String kind) {
        return "lan".equals(kind) || "relay".equals(kind);
    }

    private static Long longValue(PluginCall call, String name) {
        Object value = call.getData().opt(name);
        if (!(value instanceof Number)) {
            return null;
        }
        Number number = (Number) value;
        if (number instanceof Double || number instanceof Float) {
            double asDouble = number.doubleValue();
            if (!Double.isFinite(asDouble)) {
                return null;
            }
        }
        return number.longValue();
    }

    private static Integer integerValue(PluginCall call, String name) {
        Long value = longValue(call, name);
        if (
            value == null ||
            value < Integer.MIN_VALUE ||
            value > Integer.MAX_VALUE
        ) {
            return null;
        }
        return value.intValue();
    }

    private boolean hasCamera() {
        return getContext()
            .getPackageManager()
            .hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY);
    }

    private boolean canResolve(Intent intent) {
        return intent.resolveActivity(getContext().getPackageManager()) != null;
    }

    private JSObject capability(boolean supported, String mode, String permission) {
        JSObject result = new JSObject();
        result.put("supported", supported);
        result.put("mode", supported ? mode : "unsupported");
        result.put("permission", permission);
        return result;
    }

    private String notificationPermissionName() {
        if (Build.VERSION.SDK_INT < 33) {
            return "granted";
        }
        return permissionStateName(getPermissionState("notifications"));
    }

    private String permissionStateName(PermissionState state) {
        if (state == null) {
            return "unsupported";
        }
        switch (state) {
            case GRANTED:
                return "granted";
            case DENIED:
                return "denied";
            case PROMPT:
            case PROMPT_WITH_RATIONALE:
                return "prompt";
            default:
                return "unsupported";
        }
    }

    private void resolvePermission(PluginCall call, String state) {
        JSObject result = new JSObject();
        result.put("state", state);
        call.resolve(result);
    }

    private void resolveSuccess(PluginCall call, String outcome) {
        JSObject result = new JSObject();
        result.put("ok", true);
        result.put("outcome", outcome);
        call.resolve(result);
    }

    private void resolveFailure(PluginCall call, String code, String message) {
        JSObject result = new JSObject();
        result.put("ok", false);
        result.put("code", code);
        result.put("message", message);
        call.resolve(result);
    }

    private void startSystemIntent(
        PluginCall call,
        Intent intent,
        String unavailableMessage
    ) {
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            resolveFailure(call, "failed", "应用界面不可用");
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                activity.startActivity(intent);
                resolveSuccess(call, "opened_system_ui");
            } catch (ActivityNotFoundException error) {
                resolveFailure(call, "unsupported", unavailableMessage);
            } catch (Exception error) {
                resolveFailure(call, "failed", "无法打开系统界面");
            }
        });
    }

    /**
     * ACTION_SET_ALARM is guarded by com.android.alarm.permission.SET_ALARM.
     * Batch J intentionally does not declare that extra permission, so fall
     * back to opening the system clock's alarm list without prefilling.
     */
    private void startAlarmIntent(PluginCall call, Intent setAlarmIntent) {
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            resolveFailure(call, "failed", "应用界面不可用");
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                activity.startActivity(setAlarmIntent);
                resolveSuccess(call, "opened_system_ui");
            } catch (Exception error) {
                try {
                    activity.startActivity(
                        new Intent(AlarmClock.ACTION_SHOW_ALARMS)
                    );
                    resolveSuccess(call, "opened_system_ui");
                } catch (Exception fallbackError) {
                    resolveFailure(call, "unsupported", "未找到系统时钟应用");
                }
            }
        });
    }
}

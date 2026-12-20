package com.aibutler.mobile;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class ButlerNotificationReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) {
            return;
        }
        int id = intent.getIntExtra(ButlerNotificationHelper.EXTRA_ID, 0);
        String title = intent.getStringExtra(ButlerNotificationHelper.EXTRA_TITLE);
        String body = intent.getStringExtra(ButlerNotificationHelper.EXTRA_BODY);
        if (id <= 0 || title == null || body == null) {
            return;
        }
        ButlerNotificationHelper.show(context, id, title, body);
    }
}

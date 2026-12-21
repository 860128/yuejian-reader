package com.yuejian.reader

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

class MascotMoodReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        try {
            MascotIconManager.evaluateAndApplyBackground(context.applicationContext)
        } catch (e: Exception) {
            Log.w("MascotMoodReceiver", "Background mascot icon check failed: ${e.message}")
        }
    }
}

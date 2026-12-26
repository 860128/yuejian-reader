package com.yuejian.reader

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

class LanHostForegroundService : Service() {

    companion object {
        private const val CHANNEL_ID = "yuejian_lan_host"
        private const val CHANNEL_NAME = "阅见电脑端保活服务"
        private const val NOTIFICATION_ID = 2101
        private const val EXTRA_URL = "lan_url"
        private const val EXTRA_IDLE_MINUTES = "idle_minutes"
        private const val ACTION_START = "com.yuejian.reader.action.LAN_START"
        private const val ACTION_STOP = "com.yuejian.reader.action.LAN_STOP"

        @Volatile
        var onStopRequested: (() -> Unit)? = null

        fun start(context: Context, url: String, idleMinutes: Int = 120) {
            val intent = Intent(context, LanHostForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_URL, url)
                putExtra(EXTRA_IDLE_MINUTES, idleMinutes)
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, LanHostForegroundService::class.java))
            } catch (_: Exception) {
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            onStopRequested?.invoke()
            stopSelf()
            return START_NOT_STICKY
        }

        ensureNotificationChannel()
        val url = intent?.getStringExtra(EXTRA_URL)?.takeIf { it.isNotBlank() } ?: "局域网服务"
        val idleMinutes = intent?.getIntExtra(EXTRA_IDLE_MINUTES, 120) ?: 120
        val notification = buildNotification(url, idleMinutes)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        return START_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        try {
            onStopRequested?.invoke()
        } catch (_: Exception) {
        }
        stopSelf()
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val existing = nm.getNotificationChannel(CHANNEL_ID)
            if (existing == null) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    CHANNEL_NAME,
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = "保持手机息屏或切换应用时，电脑端可继续访问书架与同步笔记"
                    setShowBadge(false)
                    setSound(null, null)
                }
                nm.createNotificationChannel(channel)
            }
        }
    }

    private fun formatIdleLabel(idleMinutes: Int): String {
        return when {
            idleMinutes >= 60 && idleMinutes % 60 == 0 -> "${idleMinutes / 60} 小时"
            else -> "${idleMinutes} 分钟"
        }
    }

    private fun buildNotification(url: String, idleMinutes: Int): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0
        val openPending = PendingIntent.getActivity(this, 10, openIntent, piFlags)

        val stopIntent = Intent(this, LanHostForegroundService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPending = PendingIntent.getService(this, 11, stopIntent, piFlags)

        val contentText = if (idleMinutes > 0) {
            "电脑访问 $url · 闲置 ${formatIdleLabel(idleMinutes)}自动关闭"
        } else {
            "电脑访问 $url · 息屏保持连接"
        }

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("阅见电脑端服务运行中")
            .setContentText(contentText)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openPending)
            .addAction(0, "停止服务", stopPending)
            .build()
    }
}

package com.yuejian.reader

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Build
import android.os.PowerManager
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

object LanServerController {
    private const val TAG = "YueJianLanController"
    private const val CONFIG_PREFS_NAME = "yuejian_lan_config_prefs"
    private const val KEY_AUTO_START_ON_OPEN = "auto_start_on_open"
    private const val KEY_IDLE_TIMEOUT_MINUTES = "idle_timeout_minutes"
    private const val DEFAULT_IDLE_TIMEOUT_MINUTES = 120 // 2 hours
    private const val MAX_IDLE_TIMEOUT_MINUTES = 480

    private const val ACTIVITY_WAKE_BURST_MS = 3L * 60L * 1000L // 3 min on-demand burst
    private const val WAKE_REFRESH_THROTTLE_MS = 30_000L
    private const val WATCHDOG_INTERVAL_SECONDS = 60L

    private const val PENDING_MANIFEST_FILE = "pending_uploads.json"
    private const val LAN_SYNC_STATE_FILE = "lan_sync_state.json"
    private const val LAN_SYNC_INCOMING_FILE = "lan_sync_incoming.json"
    private const val LAN_SYNC_COVERS_FILE = "lan_sync_covers.json"

    data class StatusSnapshot(
        val running: Boolean,
        val ip: String,
        val port: Int,
        val url: String,
        val uploadedCount: Int,
        val pairingEnabled: Boolean,
        val pairingCode: String,
        val autoStartOnOpen: Boolean,
        val idleTimeoutMinutes: Int
    )

    interface Listener {
        fun onStateChanged(running: Boolean, reason: String)
        fun onSyncPushed(pushedAt: Long)
        fun onBookUploaded(
            fileName: String,
            nativePath: String,
            fileSize: Long,
            uploadedAt: Long,
            bookId: String,
            contentHash: String
        )
    }

    private val serverLock = Any()
    private val pendingLock = Any()
    private val wakeLockGuard = Any()

    @Volatile
    private var wifiServer: WifiTransferServer? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var lastWakeRefreshAt: Long = 0L
    private var watchdogExecutor: ScheduledExecutorService? = null
    @Volatile
    private var lastUploadedCount: Int = 0
    @Volatile
    private var listener: Listener? = null

    fun setListener(next: Listener?) {
        listener = next
    }

    fun getBooksDir(context: Context): File {
        val appContext = context.applicationContext
        val dir = appContext.getExternalFilesDir("books") ?: File(appContext.filesDir, "books")
        if (!dir.exists()) {
            dir.mkdirs()
        }
        return dir
    }

    private fun getPendingManifestFile(context: Context): File {
        return File(context.applicationContext.filesDir, PENDING_MANIFEST_FILE)
    }

    fun isAutoStartOnOpen(context: Context): Boolean {
        val prefs = context.applicationContext.getSharedPreferences(CONFIG_PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getBoolean(KEY_AUTO_START_ON_OPEN, false)
    }

    fun getIdleTimeoutMinutes(context: Context): Int {
        val prefs = context.applicationContext.getSharedPreferences(CONFIG_PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getInt(KEY_IDLE_TIMEOUT_MINUTES, DEFAULT_IDLE_TIMEOUT_MINUTES)
            .coerceIn(0, MAX_IDLE_TIMEOUT_MINUTES)
    }

    fun updateAutoConfig(
        context: Context,
        autoStartOnOpen: Boolean?,
        idleTimeoutMinutes: Int?
    ): StatusSnapshot {
        val appContext = context.applicationContext
        val prefs = appContext.getSharedPreferences(CONFIG_PREFS_NAME, Context.MODE_PRIVATE)
        val editor = prefs.edit()
        if (autoStartOnOpen != null) {
            editor.putBoolean(KEY_AUTO_START_ON_OPEN, autoStartOnOpen)
        }
        if (idleTimeoutMinutes != null) {
            editor.putInt(KEY_IDLE_TIMEOUT_MINUTES, idleTimeoutMinutes.coerceIn(0, MAX_IDLE_TIMEOUT_MINUTES))
        }
        editor.apply()

        synchronized(serverLock) {
            val server = wifiServer
            if (server != null && server.isRunning) {
                val ip = WifiTransferServer.getLanIpAddress(appContext)
                val url = "http://$ip:${server.port}"
                val idleMin = getIdleTimeoutMinutes(appContext)
                try {
                    LanHostForegroundService.start(appContext, url, idleMin)
                } catch (e: Exception) {
                    Log.w(TAG, "Unable to refresh foreground notification: ${e.message}")
                }
            }
        }
        return getStatus(appContext)
    }

    fun getStatus(context: Context): StatusSnapshot {
        val appContext = context.applicationContext
        val server = wifiServer
        val running = server?.isRunning == true
        val port = if (running) server?.port ?: 0 else 0
        val ip = if (running) WifiTransferServer.getLanIpAddress(appContext) else ""
        val url = if (running && port > 0) "http://$ip:$port" else ""
        val uploadedCount = server?.uploadedCount ?: lastUploadedCount
        val pairingEnabled = WifiTransferServer.isPairingEnabled(appContext)
        val pairingCode = if (pairingEnabled) WifiTransferServer.getOrCreatePairingCode(appContext) else ""
        return StatusSnapshot(
            running = running,
            ip = ip,
            port = port,
            url = url,
            uploadedCount = uploadedCount,
            pairingEnabled = pairingEnabled,
            pairingCode = pairingCode,
            autoStartOnOpen = isAutoStartOnOpen(appContext),
            idleTimeoutMinutes = getIdleTimeoutMinutes(appContext)
        )
    }

    fun start(context: Context): StatusSnapshot {
        val appContext = context.applicationContext
        synchronized(serverLock) {
            val existing = wifiServer
            if (existing != null && existing.isRunning) {
                return getStatus(appContext)
            }

            try {
                acquireWifiLock(appContext)
                refreshWakeLockBurst(appContext, force = true)

                val booksDir = getBooksDir(appContext)
                val syncStateFile = File(appContext.filesDir, LAN_SYNC_STATE_FILE)
                val syncIncomingFile = File(appContext.filesDir, LAN_SYNC_INCOMING_FILE)
                val syncCoversFile = File(appContext.filesDir, LAN_SYNC_COVERS_FILE)

                val server = WifiTransferServer(
                    appContext,
                    booksDir,
                    syncStateFile,
                    syncIncomingFile,
                    syncCoversFile,
                    onSyncStatePushed = {
                        listener?.onSyncPushed(System.currentTimeMillis())
                    },
                    onFileUploaded = { file, originalName, fileSize, bookId, contentHash ->
                        val uploadedAt = System.currentTimeMillis()
                        val nativePath = file.absolutePath
                        listener?.onBookUploaded(originalName, nativePath, fileSize, uploadedAt, bookId, contentHash)
                    },
                    onActivity = {
                        refreshWakeLockBurst(appContext, force = false)
                    }
                )

                val boundPort = server.start()
                wifiServer = server

                val ip = WifiTransferServer.getLanIpAddress(appContext)
                val url = "http://$ip:$boundPort"
                val idleMin = getIdleTimeoutMinutes(appContext)

                LanHostForegroundService.onStopRequested = {
                    stop(appContext, "service_stop")
                }
                try {
                    LanHostForegroundService.start(appContext, url, idleMin)
                } catch (e: Exception) {
                    Log.w(TAG, "Foreground service start blocked/deferred: ${e.message}")
                }

                startIdleWatchdog(appContext)
                LanHostTileService.requestTileUpdate(appContext)
                listener?.onStateChanged(true, "started")
                return getStatus(appContext)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to start LAN server", e)
                shutdownWatchdog()
                wifiServer?.stop()
                wifiServer = null
                releaseLocks()
                LanHostTileService.requestTileUpdate(appContext)
                throw e
            }
        }
    }

    fun stop(context: Context, reason: String = "manual"): StatusSnapshot {
        val appContext = context.applicationContext
        synchronized(serverLock) {
            shutdownWatchdog()
            val hadServer = wifiServer != null
            wifiServer?.let { server ->
                lastUploadedCount = server.uploadedCount
                server.stop()
            }
            wifiServer = null
            LanHostForegroundService.onStopRequested = null
            LanHostForegroundService.stop(appContext)
            releaseLocks()
            LanHostTileService.requestTileUpdate(appContext)
            if (hadServer) {
                listener?.onStateChanged(false, reason)
            }
            return getStatus(appContext)
        }
    }

    fun toggle(context: Context): StatusSnapshot {
        val appContext = context.applicationContext
        synchronized(serverLock) {
            return if (wifiServer?.isRunning == true) {
                stop(appContext, "tile_toggle")
            } else {
                start(appContext)
            }
        }
    }

    fun clearPairingSessions(context: Context) {
        val appContext = context.applicationContext
        synchronized(serverLock) {
            wifiServer?.clearPairingSessions()
            WifiTransferServer.clearPersistedPairingSessions(appContext)
        }
    }

    private fun startIdleWatchdog(appContext: Context) {
        shutdownWatchdog()
        val scheduler = Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "YueJian-LanWatchdog").apply { isDaemon = true }
        }
        watchdogExecutor = scheduler
        scheduler.scheduleWithFixedDelay({
            try {
                val server = wifiServer ?: return@scheduleWithFixedDelay
                if (!server.isRunning) return@scheduleWithFixedDelay
                val idleMin = getIdleTimeoutMinutes(appContext)
                if (idleMin <= 0) return@scheduleWithFixedDelay
                val idleMs = System.currentTimeMillis() - server.lastActivityAt
                if (idleMs >= idleMin * 60_000L) {
                    Log.i(TAG, "LAN server idle for ${idleMs / 1000}s (limit ${idleMin}m), stopping cleanly")
                    stop(appContext, "idle_timeout")
                }
            } catch (e: Exception) {
                Log.w(TAG, "Idle watchdog tick error: ${e.message}")
            }
        }, WATCHDOG_INTERVAL_SECONDS, WATCHDOG_INTERVAL_SECONDS, TimeUnit.SECONDS)
    }

    private fun shutdownWatchdog() {
        try {
            watchdogExecutor?.shutdownNow()
        } catch (_: Exception) {
        }
        watchdogExecutor = null
    }

    private fun acquireWifiLock(appContext: Context) {
        try {
            if (wifiLock == null) {
                val wm = appContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                if (wm != null) {
                    val lockMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                    } else {
                        @Suppress("DEPRECATION")
                        WifiManager.WIFI_MODE_FULL_HIGH_PERF
                    }
                    wifiLock = wm.createWifiLock(lockMode, "YueJian:WifiTransferLock").apply {
                        setReferenceCounted(false)
                    }
                }
            }
            if (wifiLock?.isHeld == false) {
                wifiLock?.acquire()
            }
        } catch (e: Exception) {
            Log.w(TAG, "Unable to acquire WifiLock: ${e.message}")
        }
    }

    private fun refreshWakeLockBurst(appContext: Context, force: Boolean) {
        val now = System.currentTimeMillis()
        synchronized(wakeLockGuard) {
            if (!force && now - lastWakeRefreshAt < WAKE_REFRESH_THROTTLE_MS) {
                return
            }
            lastWakeRefreshAt = now
            try {
                if (wakeLock == null) {
                    val pm = appContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
                    if (pm != null) {
                        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "YueJian:TransferWakeLock").apply {
                            setReferenceCounted(false)
                        }
                    }
                }
                wakeLock?.acquire(ACTIVITY_WAKE_BURST_MS)
            } catch (e: Exception) {
                Log.w(TAG, "Unable to refresh burst WakeLock: ${e.message}")
            }
        }
    }

    private fun releaseLocks() {
        try {
            if (wifiLock?.isHeld == true) {
                wifiLock?.release()
            }
        } catch (e: Exception) {
            Log.w(TAG, "Error releasing WifiLock: ${e.message}")
        }

        synchronized(wakeLockGuard) {
            try {
                if (wakeLock?.isHeld == true) {
                    wakeLock?.release()
                }
            } catch (e: Exception) {
                Log.w(TAG, "Error releasing WakeLock: ${e.message}")
            }
            lastWakeRefreshAt = 0L
        }
    }

    private fun fnv1aFeed(bytes: ByteArray, length: Int, seed: Int): Int {
        var h = seed
        for (i in 0 until length) {
            h = h xor (bytes[i].toInt() and 0xFF)
            h *= 0x01000193
        }
        return h
    }

    /**
     * Bit-for-bit identical to src/services/bookIngest.ts `computeBookFingerprint`.
     * Samples up to 64KB from head and tail + exact byte length (~1ms even on 200MB files).
     */
    fun computeBookFingerprint(file: File): String {
        val size = file.length()
        val chunk = minOf(65536L, size).toInt()
        val headBuf = ByteArray(chunk)
        val tailBuf = ByteArray(chunk)
        if (chunk > 0) {
            RandomAccessFile(file, "r").use { raf ->
                raf.seek(0L)
                var readHead = 0
                while (readHead < chunk) {
                    val n = raf.read(headBuf, readHead, chunk - readHead)
                    if (n <= 0) break
                    readHead += n
                }
                val tailStart = (size - chunk).coerceAtLeast(0L)
                raf.seek(tailStart)
                var readTail = 0
                while (readTail < chunk) {
                    val n = raf.read(tailBuf, readTail, chunk - readTail)
                    if (n <= 0) break
                    readTail += n
                }
            }
        }
        var h1 = 0x811c9dc5.toInt()
        h1 = fnv1aFeed(headBuf, chunk, h1)
        h1 = fnv1aFeed(tailBuf, chunk, h1 xor 0x9e3779b9.toInt())

        var h2 = 0x01000193
        h2 = fnv1aFeed(tailBuf, chunk, h2)
        h2 = fnv1aFeed(headBuf, chunk, h2 xor size.toInt())

        return String.format(
            Locale.US,
            "%08x%08x_%d",
            h1.toLong() and 0xFFFFFFFFL,
            h2.toLong() and 0xFFFFFFFFL,
            size
        )
    }

    fun recordPendingUpload(
        context: Context,
        fileName: String,
        nativePath: String,
        fileSize: Long,
        uploadedAt: Long,
        bookId: String = "",
        contentHash: String = "",
        format: String = ""
    ) {
        synchronized(pendingLock) {
            val current = readPendingJsonArray(context)
            val updated = JSONArray()
            for (i in 0 until current.length()) {
                val item = current.optJSONObject(i) ?: continue
                val samePath = item.optString("nativePath", "") == nativePath
                val sameBookId = bookId.isNotEmpty() && item.optString("bookId", "") == bookId
                if (!samePath && !sameBookId) {
                    updated.put(item)
                }
            }
            updated.put(
                JSONObject().apply {
                    put("fileName", fileName)
                    put("nativePath", nativePath)
                    put("fileSize", fileSize)
                    put("uploadedAt", uploadedAt)
                    if (bookId.isNotEmpty()) put("bookId", bookId)
                    if (contentHash.isNotEmpty()) put("contentHash", contentHash)
                    if (format.isNotEmpty()) put("format", format)
                }
            )
            writePendingJsonArray(context, updated)
        }
    }

    fun findPendingByContentHash(context: Context, contentHash: String): JSONObject? {
        if (contentHash.isBlank()) return null
        return synchronized(pendingLock) {
            val current = readPendingJsonArray(context)
            for (i in 0 until current.length()) {
                val item = current.optJSONObject(i) ?: continue
                val path = item.optString("nativePath", "")
                if (item.optString("contentHash", "") == contentHash &&
                    path.isNotEmpty() && File(path).exists()
                ) {
                    return@synchronized item
                }
            }
            null
        }
    }

    fun removePendingUploadByBookId(context: Context, bookId: String): String? {
        if (bookId.isBlank()) return null
        synchronized(pendingLock) {
            val current = readPendingJsonArray(context)
            val updated = JSONArray()
            var removedPath: String? = null
            for (i in 0 until current.length()) {
                val item = current.optJSONObject(i) ?: continue
                if (item.optString("bookId", "") == bookId) {
                    removedPath = item.optString("nativePath", "").takeIf { it.isNotEmpty() }
                } else {
                    updated.put(item)
                }
            }
            if (removedPath != null) {
                writePendingJsonArray(context, updated)
            }
            return removedPath
        }
    }

    fun removePendingUpload(context: Context, nativePath: String) {
        synchronized(pendingLock) {
            val current = readPendingJsonArray(context)
            val updated = JSONArray()
            var removed = false
            for (i in 0 until current.length()) {
                val item = current.optJSONObject(i) ?: continue
                if (item.optString("nativePath", "") == nativePath) {
                    removed = true
                } else {
                    updated.put(item)
                }
            }
            if (removed) {
                writePendingJsonArray(context, updated)
            }
        }
    }

    fun listValidPendingUploads(context: Context): List<JSONObject> {
        val result = mutableListOf<JSONObject>()
        synchronized(pendingLock) {
            val existing = readPendingJsonArray(context)
            val validList = JSONArray()
            var changed = false
            for (i in 0 until existing.length()) {
                val item = existing.optJSONObject(i) ?: continue
                val nativePath = item.optString("nativePath", "")
                if (nativePath.isNotEmpty() && File(nativePath).exists()) {
                    validList.put(item)
                    result.add(item)
                } else {
                    changed = true
                }
            }
            if (changed) {
                writePendingJsonArray(context, validList)
            }
        }
        return result
    }

    private fun readPendingJsonArray(context: Context): JSONArray {
        val file = getPendingManifestFile(context)
        if (!file.exists()) return JSONArray()
        return try {
            val text = file.readText(Charsets.UTF_8).trim()
            if (text.isEmpty()) JSONArray() else JSONArray(text)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to read pending uploads manifest: ${e.message}")
            JSONArray()
        }
    }

    private fun writePendingJsonArray(context: Context, array: JSONArray) {
        val file = getPendingManifestFile(context)
        val temp = File(file.parentFile, ".tmp_$PENDING_MANIFEST_FILE")
        try {
            temp.writeText(array.toString(), Charsets.UTF_8)
            if (!temp.renameTo(file)) {
                file.writeText(array.toString(), Charsets.UTF_8)
                temp.delete()
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to write pending uploads manifest", e)
            if (temp.exists()) temp.delete()
        }
    }
}

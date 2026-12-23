package com.yuejian.reader

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.PowerManager
import android.provider.OpenableColumns
import android.provider.Settings
import android.util.Log
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

@CapacitorPlugin(name = "YueJianNative")
class YueJianNativePlugin : Plugin() {

    companion object {
        private const val TAG = "YueJianNativePlugin"
        private const val COPY_BUFFER_SIZE = 65536
        private const val PENDING_MANIFEST_FILE = "pending_uploads.json"
        private const val LAN_SYNC_STATE_FILE = "lan_sync_state.json"
        private const val LAN_SYNC_INCOMING_FILE = "lan_sync_incoming.json"
        private const val LAN_SYNC_COVERS_FILE = "lan_sync_covers.json"
        private const val WAKE_LOCK_TIMEOUT_MS = 4 * 60 * 60 * 1000L // 4 hours max safety cap
    }

    private val serverLock = Any()
    private val pendingLock = Any()
    private val syncFileLock = Any()
    private val ioExecutor: ExecutorService = Executors.newSingleThreadExecutor()

    private var wifiServer: WifiTransferServer? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var lastUploadedCount: Int = 0

    private fun getBooksDir(): File {
        val dir = context.getExternalFilesDir("books") ?: File(context.filesDir, "books")
        if (!dir.exists()) {
            dir.mkdirs()
        }
        return dir
    }

    private fun getPendingManifestFile(): File {
        return File(context.filesDir, PENDING_MANIFEST_FILE)
    }

    @PluginMethod
    fun startWifiServer(call: PluginCall) {
        synchronized(serverLock) {
            try {
                val existing = wifiServer
                if (existing != null && existing.isRunning) {
                    call.resolve(buildStatusObject())
                    return
                }

                acquireLocks()

                val booksDir = getBooksDir()
                val syncStateFile = File(context.filesDir, LAN_SYNC_STATE_FILE)
                val syncIncomingFile = File(context.filesDir, LAN_SYNC_INCOMING_FILE)
                val syncCoversFile = File(context.filesDir, LAN_SYNC_COVERS_FILE)
                val server = WifiTransferServer(
                    context,
                    booksDir,
                    syncStateFile,
                    syncIncomingFile,
                    syncCoversFile,
                    {
                        val ev = JSObject().apply {
                            put("pushedAt", System.currentTimeMillis())
                        }
                        notifyListeners("lanSyncPushed", ev)
                    }
                ) { file, originalName, fileSize ->
                    val uploadedAt = System.currentTimeMillis()
                    val nativePath = file.absolutePath
                    recordPendingUpload(originalName, nativePath, fileSize, uploadedAt)

                    val eventObj = JSObject().apply {
                        put("fileName", originalName)
                        put("nativePath", nativePath)
                        put("fileSize", fileSize)
                        put("uploadedAt", uploadedAt)
                    }
                    notifyListeners("bookUploaded", eventObj)
                }

                server.start()
                wifiServer = server

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    val granted = ContextCompat.checkSelfPermission(
                        context,
                        Manifest.permission.POST_NOTIFICATIONS
                    ) == PackageManager.PERMISSION_GRANTED
                    if (!granted && activity != null) {
                        ActivityCompat.requestPermissions(
                            activity,
                            arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                            9101
                        )
                    }
                }

                val ip = WifiTransferServer.getLanIpAddress(context)
                val url = "http://$ip:${server.port}"
                LanHostForegroundService.onStopRequested = {
                    synchronized(serverLock) {
                        stopServerInternal()
                        notifyListeners("lanServerStopped", JSObject())
                    }
                }
                LanHostForegroundService.start(context, url)

                call.resolve(buildStatusObject())
            } catch (e: Exception) {
                Log.e(TAG, "Failed to start WiFi transfer server", e)
                releaseLocks()
                wifiServer?.stop()
                wifiServer = null
                call.reject("Failed to start WiFi server: ${e.message}", e)
            }
        }
    }

    @PluginMethod
    fun stopWifiServer(call: PluginCall) {
        synchronized(serverLock) {
            stopServerInternal()
            call.resolve(buildStatusObject())
        }
    }

    @PluginMethod
    fun getWifiServerStatus(call: PluginCall) {
        synchronized(serverLock) {
            call.resolve(buildStatusObject())
        }
    }

    @PluginMethod
    fun pickLocalBookFiles(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        }
        startActivityForResult(call, intent, "onPickFilesResult")
    }

    @ActivityCallback
    fun onPickFilesResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return

        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) {
            call.resolve(JSObject().apply { put("files", JSArray()) })
            return
        }

        val uris = mutableListOf<Uri>()
        val clipData = data.clipData
        if (clipData != null) {
            for (i in 0 until clipData.itemCount) {
                clipData.getItemAt(i)?.uri?.let { uris.add(it) }
            }
        } else {
            data.data?.let { uris.add(it) }
        }

        if (uris.isEmpty()) {
            call.resolve(JSObject().apply { put("files", JSArray()) })
            return
        }

        ioExecutor.execute {
            try {
                val booksDir = getBooksDir()
                val filesArray = JSArray()

                for (uri in uris) {
                    val copied = copyUriToBooksDir(uri, booksDir)
                    if (copied != null) {
                        filesArray.put(copied)
                    }
                }

                call.resolve(JSObject().apply { put("files", filesArray) })
            } catch (e: Exception) {
                Log.e(TAG, "Failed to import local book files", e)
                call.reject("Failed to read selected files: ${e.message}", e)
            }
        }
    }

    @PluginMethod
    fun deleteBookFile(call: PluginCall) {
        val nativePath = call.getString("nativePath")?.trim()
        if (nativePath.isNullOrEmpty()) {
            call.reject("Missing nativePath")
            return
        }

        try {
            val booksDirCanonical = getBooksDir().canonicalPath
            val targetFile = File(nativePath)
            val targetCanonical = targetFile.canonicalPath

            if (!targetCanonical.startsWith(booksDirCanonical + File.separator)) {
                call.reject("Invalid path outside books directory")
                return
            }

            val deleted = if (targetFile.exists() && targetFile.isFile) {
                targetFile.delete()
            } else {
                false
            }
            removePendingUpload(nativePath)

            call.resolve(JSObject().apply { put("deleted", deleted) })
        } catch (e: Exception) {
            Log.e(TAG, "Failed to delete book file: $nativePath", e)
            call.reject("Failed to delete file: ${e.message}", e)
        }
    }

    @PluginMethod
    fun listPendingUploads(call: PluginCall) {
        val resultArray = JSArray()
        synchronized(pendingLock) {
            val existing = readPendingJsonArray()
            val validList = JSONArray()
            var changed = false

            for (i in 0 until existing.length()) {
                val item = existing.optJSONObject(i) ?: continue
                val nativePath = item.optString("nativePath", "")
                if (nativePath.isNotEmpty() && File(nativePath).exists()) {
                    validList.put(item)
                    resultArray.put(
                        JSObject().apply {
                            put("fileName", item.optString("fileName", ""))
                            put("nativePath", nativePath)
                            put("fileSize", item.optLong("fileSize", 0L))
                            put("uploadedAt", item.optLong("uploadedAt", 0L))
                        }
                    )
                } else {
                    changed = true
                }
            }

            if (changed) {
                writePendingJsonArray(validList)
            }
        }

        call.resolve(JSObject().apply { put("uploads", resultArray) })
    }

    @PluginMethod
    fun acknowledgeUpload(call: PluginCall) {
        val nativePath = call.getString("nativePath")?.trim()
        if (nativePath.isNullOrEmpty()) {
            call.reject("Missing nativePath")
            return
        }

        removePendingUpload(nativePath)
        call.resolve()
    }

    @PluginMethod
    fun listStoredBookFiles(call: PluginCall) {
        val filesArray = JSArray()
        val dir = getBooksDir()
        val storedPrefixRegex = Regex("^\\d+_[0-9a-fA-F]{6,12}_")
        val files = dir.listFiles { file ->
            file.isFile && !file.name.startsWith(".tmp_") && !file.name.endsWith(".meta.json")
        }?.sortedBy { it.lastModified() } ?: emptyList()

        for (file in files) {
            val cleanName = file.name.replaceFirst(storedPrefixRegex, "").ifBlank { file.name }
            filesArray.put(
                JSObject().apply {
                    put("fileName", cleanName)
                    put("nativePath", file.absolutePath)
                    put("fileSize", file.length())
                    put("uploadedAt", file.lastModified())
                }
            )
        }
        call.resolve(JSObject().apply { put("files", filesArray) })
    }

    @PluginMethod
    fun updateLanSyncState(call: PluginCall) {
        val stateJson = call.getString("stateJson")
        if (stateJson.isNullOrEmpty()) {
            call.reject("Missing stateJson")
            return
        }

        try {
            val bytes = stateJson.toByteArray(Charsets.UTF_8)
            synchronized(syncFileLock) {
                val target = File(context.filesDir, LAN_SYNC_STATE_FILE)
                val tmp = File(context.filesDir, ".tmp_${LAN_SYNC_STATE_FILE}_${UUID.randomUUID()}")
                FileOutputStream(tmp).use { fos ->
                    fos.write(bytes)
                    fos.flush()
                }
                if (!tmp.renameTo(target)) {
                    tmp.inputStream().use { src ->
                        FileOutputStream(target).use { dst ->
                            src.copyTo(dst, COPY_BUFFER_SIZE)
                        }
                    }
                    tmp.delete()
                }
            }
            call.resolve(JSObject().apply { put("ok", true) })
        } catch (e: Exception) {
            Log.e(TAG, "Failed to update LAN sync state", e)
            call.reject("Failed to write LAN sync state: ${e.message}", e)
        }
    }

    @PluginMethod
    fun updateLanSyncCovers(call: PluginCall) {
        val coversJson = call.getString("coversJson")
        if (coversJson.isNullOrEmpty()) {
            call.reject("Missing coversJson")
            return
        }

        try {
            val bytes = coversJson.toByteArray(Charsets.UTF_8)
            synchronized(syncFileLock) {
                val target = File(context.filesDir, LAN_SYNC_COVERS_FILE)
                val tmp = File(context.filesDir, ".tmp_${LAN_SYNC_COVERS_FILE}_${UUID.randomUUID()}")
                FileOutputStream(tmp).use { fos ->
                    fos.write(bytes)
                    fos.flush()
                }
                if (!tmp.renameTo(target)) {
                    tmp.inputStream().use { src ->
                        FileOutputStream(target).use { dst ->
                            src.copyTo(dst, COPY_BUFFER_SIZE)
                        }
                    }
                    tmp.delete()
                }
            }
            call.resolve(JSObject().apply { put("ok", true) })
        } catch (e: Exception) {
            Log.e(TAG, "Failed to update LAN sync covers", e)
            call.reject("Failed to write LAN sync covers: ${e.message}", e)
        }
    }

    @PluginMethod
    fun consumePendingLanSync(call: PluginCall) {
        try {
            val pendingText = synchronized(syncFileLock) {
                val incoming = File(context.filesDir, LAN_SYNC_INCOMING_FILE)
                if (incoming.exists() && incoming.isFile) {
                    val text = incoming.readText(Charsets.UTF_8)
                    incoming.delete()
                    text
                } else {
                    null
                }
            }
            if (pendingText == null) {
                call.resolve(JSObject().apply { put("hasPending", false) })
            } else {
                call.resolve(JSObject().apply {
                    put("hasPending", true)
                    put("stateJson", pendingText)
                })
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to consume pending LAN sync", e)
            call.reject("Failed to read pending LAN sync: ${e.message}", e)
        }
    }

    override fun handleOnDestroy() {
        synchronized(serverLock) {
            stopServerInternal()
        }
        ioExecutor.shutdownNow()
        super.handleOnDestroy()
    }

    private fun stopServerInternal() {
        wifiServer?.let { server ->
            lastUploadedCount = server.uploadedCount
            server.stop()
        }
        wifiServer = null
        LanHostForegroundService.onStopRequested = null
        LanHostForegroundService.stop(context)
        releaseLocks()
    }

    @PluginMethod
    fun isIgnoringBatteryOptimizations(call: PluginCall) {
        val ignoring = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val pm = context.applicationContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
            pm?.isIgnoringBatteryOptimizations(context.packageName) == true
        } else {
            true
        }
        call.resolve(JSObject().apply { put("ignoring", ignoring) })
    }

    @PluginMethod
    fun openBatteryOptimizationSettings(call: PluginCall) {
        val act = activity
        if (act == null) {
            call.reject("Activity unavailable")
            return
        }
        act.runOnUiThread {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                        data = Uri.parse("package:${context.packageName}")
                    }
                    act.startActivity(intent)
                }
                call.resolve(JSObject().apply { put("opened", true) })
            } catch (_: Exception) {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        act.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                    }
                    call.resolve(JSObject().apply { put("opened", true) })
                } catch (e: Exception) {
                    call.reject("Unable to open battery settings: ${e.message}", e)
                }
            }
        }
    }

    @PluginMethod
    fun setLanPairingConfig(call: PluginCall) {
        synchronized(serverLock) {
            val enabledArg = if (call.data.has("enabled")) call.getBoolean("enabled") else null
            val regenerate = call.getBoolean("regenerate") ?: false
            WifiTransferServer.updatePairingPrefs(context, enabled = enabledArg, regenerate = regenerate)
            if (regenerate || enabledArg != null) {
                wifiServer?.clearPairingSessions()
            }
            call.resolve(buildStatusObject())
        }
    }

    private fun buildStatusObject(): JSObject {
        val server = wifiServer
        val running = server?.isRunning == true
        val port = if (running) server?.port ?: 0 else 0
        val ip = if (running) WifiTransferServer.getLanIpAddress(context) else ""
        val url = if (running && port > 0) "http://$ip:$port" else ""
        val uploadedCount = server?.uploadedCount ?: lastUploadedCount
        val pairingEnabled = WifiTransferServer.isPairingEnabled(context)
        val pairingCode = if (pairingEnabled) WifiTransferServer.getOrCreatePairingCode(context) else ""

        return JSObject().apply {
            put("running", running)
            put("ip", ip)
            put("port", port)
            put("url", url)
            put("uploadedCount", uploadedCount)
            put("pairingEnabled", pairingEnabled)
            put("pairingCode", pairingCode)
        }
    }

    private fun acquireLocks() {
        try {
            if (wifiLock == null) {
                val wm = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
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

        try {
            if (wakeLock == null) {
                val pm = context.applicationContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "YueJian:TransferWakeLock").apply {
                        setReferenceCounted(false)
                    }
                }
            }
            if (wakeLock?.isHeld == false) {
                wakeLock?.acquire(WAKE_LOCK_TIMEOUT_MS)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Unable to acquire WakeLock: ${e.message}")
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

        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (e: Exception) {
            Log.w(TAG, "Error releasing WakeLock: ${e.message}")
        }
    }

    private fun copyUriToBooksDir(uri: Uri, booksDir: File): JSObject? {
        val displayName = resolveDisplayName(uri)
        val safeName = sanitizeFilenameKeepExt(displayName)
        val shortUuid = UUID.randomUUID().toString().substring(0, 8)
        val storedName = "${System.currentTimeMillis()}_${shortUuid}_$safeName"

        val tempFile = File(booksDir, ".tmp_${UUID.randomUUID()}")
        val destFile = File(booksDir, storedName)
        var copiedSuccess = false

        try {
            val inputStream = context.contentResolver.openInputStream(uri) ?: return null
            inputStream.use { input ->
                FileOutputStream(tempFile).use { output ->
                    val buffer = ByteArray(COPY_BUFFER_SIZE)
                    while (true) {
                        val bytesRead = input.read(buffer)
                        if (bytesRead == -1) break
                        output.write(buffer, 0, bytesRead)
                    }
                    output.flush()
                }
            }

            if (!tempFile.renameTo(destFile)) {
                tempFile.inputStream().use { src ->
                    FileOutputStream(destFile).use { dst ->
                        src.copyTo(dst, COPY_BUFFER_SIZE)
                    }
                }
                tempFile.delete()
            }

            copiedSuccess = true
            return JSObject().apply {
                put("fileName", displayName)
                put("nativePath", destFile.absolutePath)
                put("fileSize", destFile.length())
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to copy URI $uri", e)
            return null
        } finally {
            if (!copiedSuccess && tempFile.exists()) {
                tempFile.delete()
            }
        }
    }

    private fun resolveDisplayName(uri: Uri): String {
        var name: String? = null
        try {
            context.contentResolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME),
                null,
                null,
                null
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) {
                        name = cursor.getString(idx)
                    }
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed to query DISPLAY_NAME for $uri: ${e.message}")
        }

        val fallback = uri.lastPathSegment?.substringAfterLast('/')?.substringAfterLast(':')
        val raw = (name ?: fallback ?: "book_${System.currentTimeMillis()}").trim()
        return if (raw.isEmpty()) "book_${System.currentTimeMillis()}" else raw
    }

    private fun sanitizeFilenameKeepExt(name: String): String {
        val cleaned = name
            .replace(Regex("[\\\\/:*?\"<>|\\x00-\\x1F]"), "_")
            .trim()
            .trim('.')

        if (cleaned.isEmpty()) {
            return "book_${System.currentTimeMillis()}.bin"
        }

        val lastDot = cleaned.lastIndexOf('.')
        if (lastDot > 0 && lastDot < cleaned.length - 1 && cleaned.length - lastDot <= 16) {
            val stem = cleaned.substring(0, lastDot).trim().take(90).ifEmpty { "book" }
            val ext = cleaned.substring(lastDot)
            return "$stem$ext"
        }

        return cleaned.take(100)
    }

    private fun recordPendingUpload(fileName: String, nativePath: String, fileSize: Long, uploadedAt: Long) {
        synchronized(pendingLock) {
            val current = readPendingJsonArray()
            val updated = JSONArray()

            for (i in 0 until current.length()) {
                val item = current.optJSONObject(i) ?: continue
                if (item.optString("nativePath", "") != nativePath) {
                    updated.put(item)
                }
            }

            updated.put(
                JSONObject().apply {
                    put("fileName", fileName)
                    put("nativePath", nativePath)
                    put("fileSize", fileSize)
                    put("uploadedAt", uploadedAt)
                }
            )
            writePendingJsonArray(updated)
        }
    }

    private fun removePendingUpload(nativePath: String) {
        synchronized(pendingLock) {
            val current = readPendingJsonArray()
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
                writePendingJsonArray(updated)
            }
        }
    }

    private fun readPendingJsonArray(): JSONArray {
        val file = getPendingManifestFile()
        if (!file.exists()) return JSONArray()
        return try {
            val text = file.readText(Charsets.UTF_8).trim()
            if (text.isEmpty()) JSONArray() else JSONArray(text)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to read pending uploads manifest: ${e.message}")
            JSONArray()
        }
    }

    private fun writePendingJsonArray(array: JSONArray) {
        val file = getPendingManifestFile()
        val temp = File(file.parentFile, ".tmp_${PENDING_MANIFEST_FILE}")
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

    @PluginMethod
    fun setSuppressSelectionMenu(call: PluginCall) {
        val suppressed = call.getBoolean("suppressed") ?: false
        (activity as? MainActivity)?.suppressReaderActionMode = suppressed
        call.resolve(JSObject().apply {
            put("suppressed", suppressed)
        })
    }

    @PluginMethod
    fun setMascotIcon(call: PluginCall) {
        val mood = call.getString("mood") ?: "classic"
        val mode = call.getString("mode") ?: "auto"
        val lastReadDateKey = call.getString("lastReadDateKey")
        val streakDays = call.getInt("streakDays")
        try {
            val changed = MascotIconManager.applyMood(
                context = context.applicationContext,
                mood = mood,
                mode = mode,
                lastReadDateKey = lastReadDateKey,
                streakDays = streakDays
            )
            val state = MascotIconManager.getState(context.applicationContext)
            call.resolve(JSObject().apply {
                put("changed", changed)
                put("activeMood", state.activeMood)
                put("mode", state.mode)
            })
        } catch (e: Exception) {
            call.reject("切换桌面图标失败: ${e.message}", e)
        }
    }

    @PluginMethod
    fun getMascotIconState(call: PluginCall) {
        val state = MascotIconManager.getState(context.applicationContext)
        call.resolve(JSObject().apply {
            put("mode", state.mode)
            put("manualMood", state.manualMood)
            put("activeMood", state.activeMood)
            put("lastReadDateKey", state.lastReadDateKey)
            put("streakDays", state.streakDays)
        })
    }
}

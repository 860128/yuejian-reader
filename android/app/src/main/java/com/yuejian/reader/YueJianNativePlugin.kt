package com.yuejian.reader

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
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
        private const val LAN_SYNC_STATE_FILE = "lan_sync_state.json"
        private const val LAN_SYNC_INCOMING_FILE = "lan_sync_incoming.json"
        private const val LAN_SYNC_COVERS_FILE = "lan_sync_covers.json"
    }

    private val syncFileLock = Any()
    private val ioExecutor: ExecutorService = Executors.newSingleThreadExecutor()

    override fun load() {
        super.load()
        LanServerController.setListener(object : LanServerController.Listener {
            override fun onStateChanged(running: Boolean, reason: String) {
                notifyListeners("lanServerStateChanged", JSObject().apply {
                    put("running", running)
                    put("reason", reason)
                })
                if (!running) {
                    notifyListeners("lanServerStopped", JSObject())
                }
            }

            override fun onSyncPushed(pushedAt: Long) {
                notifyListeners("lanSyncPushed", JSObject().apply {
                    put("pushedAt", pushedAt)
                })
            }

            override fun onBookUploaded(
                fileName: String,
                nativePath: String,
                fileSize: Long,
                uploadedAt: Long,
                bookId: String,
                contentHash: String
            ) {
                notifyListeners("bookUploaded", JSObject().apply {
                    put("fileName", fileName)
                    put("nativePath", nativePath)
                    put("fileSize", fileSize)
                    put("uploadedAt", uploadedAt)
                    put("bookId", bookId)
                    put("contentHash", contentHash)
                })
            }
        })
    }

    private fun getBooksDir(): File = LanServerController.getBooksDir(context)

    @PluginMethod
    fun startWifiServer(call: PluginCall) {
        try {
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
            LanServerController.start(context)
            call.resolve(buildStatusObject())
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start WiFi transfer server", e)
            call.reject("Failed to start WiFi server: ${e.message}", e)
        }
    }

    @PluginMethod
    fun stopWifiServer(call: PluginCall) {
        LanServerController.stop(context, "plugin_stop")
        call.resolve(buildStatusObject())
    }

    @PluginMethod
    fun getWifiServerStatus(call: PluginCall) {
        call.resolve(buildStatusObject())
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
            LanServerController.removePendingUpload(context, nativePath)

            call.resolve(JSObject().apply { put("deleted", deleted) })
        } catch (e: Exception) {
            Log.e(TAG, "Failed to delete book file: $nativePath", e)
            call.reject("Failed to delete file: ${e.message}", e)
        }
    }

    @PluginMethod
    fun listPendingUploads(call: PluginCall) {
        val resultArray = JSArray()
        for (item in LanServerController.listValidPendingUploads(context)) {
            resultArray.put(
                JSObject().apply {
                    put("fileName", item.optString("fileName", ""))
                    put("nativePath", item.optString("nativePath", ""))
                    put("fileSize", item.optLong("fileSize", 0L))
                    put("uploadedAt", item.optLong("uploadedAt", 0L))
                    put("bookId", item.optString("bookId", ""))
                    put("contentHash", item.optString("contentHash", ""))
                }
            )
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

        LanServerController.removePendingUpload(context, nativePath)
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
        LanServerController.setListener(null)
        ioExecutor.shutdownNow()
        super.handleOnDestroy()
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
        val enabledArg = if (call.data.has("enabled")) call.getBoolean("enabled") else null
        val regenerate = call.getBoolean("regenerate") ?: false
        WifiTransferServer.updatePairingPrefs(context, enabled = enabledArg, regenerate = regenerate)
        if (regenerate || enabledArg != null) {
            LanServerController.clearPairingSessions(context)
        }
        call.resolve(buildStatusObject())
    }

    @PluginMethod
    fun setLanAutoConfig(call: PluginCall) {
        val autoStartOnOpen = if (call.data.has("autoStartOnOpen")) call.getBoolean("autoStartOnOpen") else null
        val idleTimeoutMinutes = if (call.data.has("idleTimeoutMinutes")) call.getInt("idleTimeoutMinutes") else null
        LanServerController.updateAutoConfig(context, autoStartOnOpen, idleTimeoutMinutes)
        call.resolve(buildStatusObject())
    }

    private fun buildStatusObject(): JSObject {
        val st = LanServerController.getStatus(context)
        return JSObject().apply {
            put("running", st.running)
            put("ip", st.ip)
            put("port", st.port)
            put("url", st.url)
            put("uploadedCount", st.uploadedCount)
            put("pairingEnabled", st.pairingEnabled)
            put("pairingCode", st.pairingCode)
            put("autoStartOnOpen", st.autoStartOnOpen)
            put("idleTimeoutMinutes", st.idleTimeoutMinutes)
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

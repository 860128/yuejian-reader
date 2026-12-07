package com.yuejian.reader

import android.content.Context
import android.net.wifi.WifiManager
import android.util.Log
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Collections
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONObject

class WifiTransferServer(
    private val context: Context,
    private val booksDir: File,
    private val syncStateFile: File,
    private val syncIncomingFile: File,
    private val syncCoversFile: File,
    private val onSyncStatePushed: () -> Unit,
    private val onFileUploaded: (file: File, originalName: String, fileSize: Long) -> Unit
) {
    companion object {
        private const val TAG = "YueJianWifiServer"
        private const val START_PORT = 8899
        private const val MAX_PORT = 8915
        private const val MAX_HEADER_BYTES = 64 * 1024
        private const val MAX_REQUEST_TARGET_LEN = 4096
        private const val MAX_FILE_PARAM_LEN = 1024
        private const val MAX_SYNC_BODY_BYTES = 30L * 1024 * 1024
        private const val STREAM_BUFFER_SIZE = 65536
        private const val SOCKET_TIMEOUT_MS = 60_000
        private val ALLOWED_BOOK_FORMATS = setOf("epub", "pdf", "txt", "mobi", "azw3", "fb2", "cbz")
        private val ALLOWED_BOOK_EXTS = listOf(".epub", ".pdf", ".mobi", ".azw3", ".azw", ".fb2", ".fbz", ".fb2.zip", ".cbz", ".txt")

        fun getLanIpAddress(context: Context): String {
            data class IpCandidate(val score: Int, val ip: String)
            val candidates = mutableListOf<IpCandidate>()

            try {
                val interfaces = NetworkInterface.getNetworkInterfaces()
                if (interfaces != null) {
                    for (ni in Collections.list(interfaces)) {
                        if (!ni.isUp || ni.isLoopback || ni.isVirtual) continue
                        val name = ni.name.lowercase(Locale.ROOT)
                        val ifaceScore = when {
                            name.startsWith("wlan") -> 100
                            name.startsWith("ap") || name.startsWith("swlan") -> 80
                            name.startsWith("eth") -> 60
                            name.contains("tun") || name.contains("vpn") || name.contains("rmnet") -> -50
                            else -> 10
                        }

                        for (addr in Collections.list(ni.inetAddresses)) {
                            if (addr is Inet4Address && !addr.isLoopbackAddress && !addr.isLinkLocalAddress) {
                                val host = addr.hostAddress ?: continue
                                val rangeScore = when {
                                    host.startsWith("192.168.") -> 50
                                    host.startsWith("10.") -> 40
                                    isPrivate172(host) -> 30
                                    else -> 5
                                }
                                candidates.add(IpCandidate(ifaceScore + rangeScore, host))
                            }
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "NetworkInterface scan failed: ${e.message}")
            }

            val best = candidates.maxByOrNull { it.score }
            if (best != null && best.score > 0) {
                return best.ip
            }

            // Fallback to WifiManager IPv4
            try {
                val wifiManager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                @Suppress("DEPRECATION")
                val ipInt = wifiManager?.connectionInfo?.ipAddress ?: 0
                if (ipInt != 0) {
                    return String.format(
                        Locale.US,
                        "%d.%d.%d.%d",
                        ipInt and 0xff,
                        ipInt shr 8 and 0xff,
                        ipInt shr 16 and 0xff,
                        ipInt shr 24 and 0xff
                    )
                }
            } catch (e: Exception) {
                Log.w(TAG, "WifiManager fallback failed: ${e.message}")
            }

            return candidates.firstOrNull()?.ip ?: "127.0.0.1"
        }

        private fun isPrivate172(ip: String): Boolean {
            if (!ip.startsWith("172.")) return false
            val parts = ip.split('.')
            if (parts.size < 2) return false
            val second = parts[1].toIntOrNull() ?: return false
            return second in 16..31
        }
    }

    private val running = AtomicBoolean(false)
    private val uploadedCounter = AtomicInteger(0)
    private val syncLock = Any()

    private var serverSocket: ServerSocket? = null
    private var executor: ExecutorService? = null
    private var acceptThread: Thread? = null

    @Volatile
    var port: Int = 0
        private set

    val isRunning: Boolean
        get() = running.get()

    val uploadedCount: Int
        get() = uploadedCounter.get()

    @Synchronized
    fun start(): Int {
        if (running.get() && port > 0) {
            return port
        }

        if (!booksDir.exists()) {
            booksDir.mkdirs()
        }

        var boundSocket: ServerSocket? = null
        var boundPort = 0
        var lastError: IOException? = null

        for (candidatePort in START_PORT..MAX_PORT) {
            try {
                val socket = ServerSocket()
                socket.reuseAddress = true
                socket.bind(InetSocketAddress(InetAddress.getByName("0.0.0.0"), candidatePort), 64)
                boundSocket = socket
                boundPort = candidatePort
                break
            } catch (e: IOException) {
                lastError = e
            }
        }

        if (boundSocket == null) {
            throw IOException("Unable to bind HTTP server on ports $START_PORT..$MAX_PORT", lastError)
        }

        serverSocket = boundSocket
        port = boundPort
        running.set(true)

        val pool = Executors.newCachedThreadPool()
        executor = pool

        val thread = Thread({
            while (running.get()) {
                try {
                    val client = boundSocket.accept()
                    if (!running.get()) {
                        client.close()
                        break
                    }
                    pool.execute { handleClient(client) }
                } catch (e: IOException) {
                    if (running.get()) {
                        Log.w(TAG, "Accept error: ${e.message}")
                    }
                }
            }
        }, "YueJian-WifiAccept")
        thread.isDaemon = true
        acceptThread = thread
        thread.start()

        return boundPort
    }

    @Synchronized
    fun stop() {
        running.set(false)
        port = 0
        try {
            serverSocket?.close()
        } catch (_: IOException) {
        }
        serverSocket = null

        try {
            executor?.shutdownNow()
        } catch (_: Exception) {
        }
        executor = null
        acceptThread = null
    }

    private fun handleClient(socket: Socket) {
        try {
            socket.soTimeout = SOCKET_TIMEOUT_MS
            val input = BufferedInputStream(socket.getInputStream(), STREAM_BUFFER_SIZE)
            val output = socket.getOutputStream()

            val headerBytes = try {
                readHeaderBytes(input) ?: return
            } catch (_: HeaderTooLargeException) {
                sendJson(output, 431, "Request Header Fields Too Large", """{"ok":false,"error":"Request headers too large"}""")
                return
            }
            val headerText = String(headerBytes, StandardCharsets.ISO_8859_1)
            val lines = headerText.split("\r\n", "\n")
            if (lines.isEmpty()) {
                sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Empty request"}""")
                return
            }

            val requestParts = lines[0].trim().split(Regex("\\s+"))
            if (requestParts.size < 2) {
                sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Malformed request line"}""")
                return
            }

            val method = requestParts[0].uppercase(Locale.ROOT)
            val rawTarget = requestParts[1]
            if (rawTarget.length > MAX_REQUEST_TARGET_LEN) {
                sendJson(output, 414, "URI Too Long", """{"ok":false,"error":"Request URI too long"}""")
                return
            }

            val headers = HashMap<String, String>()
            for (i in 1 until lines.size) {
                val line = lines[i]
                if (line.isEmpty()) continue
                val colon = line.indexOf(':')
                if (colon > 0) {
                    val key = line.substring(0, colon).trim().lowercase(Locale.ROOT)
                    val value = line.substring(colon + 1).trim()
                    headers[key] = value
                }
            }

            if (method == "OPTIONS") {
                sendCorsPreflight(output)
                return
            }

            val qIndex = rawTarget.indexOf('?')
            val path = if (qIndex >= 0) rawTarget.substring(0, qIndex) else rawTarget
            val query = if (qIndex >= 0) rawTarget.substring(qIndex + 1) else ""

            when {
                method == "GET" && (path == "/" || path == "/index.html") -> servePublicAsset(output, "index.html")
                method == "GET" && path == "/favicon.ico" -> {
                    val header = "HTTP/1.1 204 No Content\r\nCache-Control: public, max-age=86400\r\nConnection: close\r\n\r\n"
                    output.write(header.toByteArray(StandardCharsets.US_ASCII))
                    output.flush()
                }
                method == "GET" && (path == "/upload" || path == "/portal" || path == "/upload.html") -> servePortalHtml(output)
                method == "GET" && path == "/api/ping" -> {
                    val ver = try {
                        context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "2.2.12"
                    } catch (_: Exception) {
                        "2.2.12"
                    }
                    sendJson(output, 200, "OK", """{"ok":true,"app":"YueJian","mode":"lan-host","version":"${jsonEscape(ver)}"}""")
                }
                method == "GET" && path == "/api/books" -> serveBooksList(output)
                method == "GET" && path == "/api/book-file" -> serveBookFile(output, query, headers)
                method == "GET" && path == "/api/sync/state" -> serveSyncState(output)
                method == "GET" && path == "/api/sync/covers" -> serveSyncCovers(output, query, headers)
                method == "POST" && path == "/api/sync/push" -> handleSyncPush(input, output, headers)
                method == "POST" && path == "/api/upload" -> handleUpload(input, output, query, headers)
                method == "GET" -> servePublicAsset(output, path.removePrefix("/"))
                else -> sendJson(output, 404, "Not Found", """{"ok":false,"error":"Route not found"}""")
            }
        } catch (e: SocketTimeoutException) {
            Log.w(TAG, "Client socket timed out: ${e.message}")
        } catch (e: Exception) {
            Log.e(TAG, "Error handling client request", e)
        } finally {
            try {
                socket.close()
            } catch (_: IOException) {
            }
        }
    }

    /**
     * Reads raw HTTP header bytes directly from BufferedInputStream until CRLFCRLF (or LFLF),
     * stopping at the exact first byte of the request body so zero body bytes are lost.
     */
    private fun readHeaderBytes(input: BufferedInputStream): ByteArray? {
        val baos = ByteArrayOutputStream(2048)
        var state = 0 // 1: \r, 2: \r\n, 3: \r\n\r, 4: done; also handles \n\n
        var prevByte = -1

        while (baos.size() < MAX_HEADER_BYTES) {
            val b = input.read()
            if (b == -1) {
                return if (baos.size() == 0) null else baos.toByteArray()
            }
            baos.write(b)

            state = when {
                b == '\r'.code && (state == 0 || state == 2) -> state + 1
                b == '\n'.code && (state == 1 || state == 3) -> state + 1
                b == '\n'.code && prevByte == '\n'.code -> 4
                b == '\r'.code -> 1
                else -> 0
            }
            prevByte = b

            if (state == 4) {
                return baos.toByteArray()
            }
        }
        throw HeaderTooLargeException()
    }

    private class HeaderTooLargeException : IOException("HTTP headers exceed $MAX_HEADER_BYTES bytes")

    private fun servePortalHtml(output: OutputStream) {
        val htmlBytes = try {
            context.assets.open("wifi-portal.html").use { it.readBytes() }
        } catch (e: IOException) {
            Log.e(TAG, "Failed to read wifi-portal.html asset", e)
            sendJson(output, 500, "Internal Server Error", """{"ok":false,"error":"Missing portal asset"}""")
            return
        }
        sendResponse(output, 200, "OK", "text/html; charset=utf-8", htmlBytes)
    }

    private fun servePublicAsset(output: OutputStream, relPath: String) {
        val cleanPath = relPath.trimStart('/')
        if (cleanPath.isEmpty() || cleanPath.contains("..") || cleanPath.contains('\\')) {
            sendJson(output, 403, "Forbidden", """{"ok":false,"error":"Invalid asset path"}""")
            return
        }

        val assetPath = "public/$cleanPath"
        val assetBytes = try {
            context.assets.open(assetPath).use { it.readBytes() }
        } catch (_: IOException) {
            sendJson(output, 404, "Not Found", """{"ok":false,"error":"Asset not found"}""")
            return
        }

        val cacheHeader = when {
            cleanPath == "index.html" -> "no-store"
            cleanPath.startsWith("assets/") -> "public, max-age=31536000, immutable"
            else -> "public, max-age=3600"
        }
        sendResponse(output, 200, "OK", guessContentType(cleanPath), assetBytes, cacheHeader)
    }

    private fun guessContentType(fileName: String): String {
        val lower = fileName.lowercase(Locale.ROOT)
        return when {
            lower.endsWith(".html") || lower.endsWith(".htm") -> "text/html; charset=utf-8"
            lower.endsWith(".js") || lower.endsWith(".mjs") -> "application/javascript; charset=utf-8"
            lower.endsWith(".css") -> "text/css; charset=utf-8"
            lower.endsWith(".json") -> "application/json; charset=utf-8"
            lower.endsWith(".svg") -> "image/svg+xml"
            lower.endsWith(".wasm") -> "application/wasm"
            lower.endsWith(".png") -> "image/png"
            lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
            lower.endsWith(".webp") -> "image/webp"
            lower.endsWith(".woff") -> "font/woff"
            lower.endsWith(".woff2") -> "font/woff2"
            lower.endsWith(".epub") -> "application/epub+zip"
            lower.endsWith(".pdf") -> "application/pdf"
            lower.endsWith(".txt") -> "text/plain; charset=utf-8"
            else -> "application/octet-stream"
        }
    }

    private fun parseByteRange(rangeHeader: String?, totalLength: Long): Pair<Long, Long>? {
        if (rangeHeader.isNullOrBlank() || totalLength <= 0L) return null
        val raw = rangeHeader.trim()
        if (!raw.startsWith("bytes=", ignoreCase = true)) return null
        val spec = raw.substring(6).substringBefore(',').trim()
        val dash = spec.indexOf('-')
        if (dash < 0) return null
        val startPart = spec.substring(0, dash).trim()
        val endPart = spec.substring(dash + 1).trim()

        return if (startPart.isEmpty()) {
            val suffix = endPart.toLongOrNull() ?: return null
            if (suffix <= 0L) return null
            val start = (totalLength - suffix).coerceAtLeast(0L)
            start to (totalLength - 1L)
        } else {
            val start = startPart.toLongOrNull() ?: return null
            if (start < 0L || start >= totalLength) return null
            val end = if (endPart.isEmpty()) {
                totalLength - 1L
            } else {
                val parsedEnd = endPart.toLongOrNull() ?: return null
                parsedEnd.coerceAtMost(totalLength - 1L)
            }
            if (end < start) return null
            start to end
        }
    }

    private fun serveBookFile(output: OutputStream, query: String, headers: Map<String, String>) {
        val requestedPath = extractQueryParam(query, "path")
        val requestedName = extractQueryParam(query, "name")
        if (requestedPath.isNullOrBlank() && requestedName.isNullOrBlank()) {
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Missing path or name parameter"}""")
            return
        }

        val candidateParam = requestedPath ?: requestedName!!
        if (candidateParam.length > MAX_FILE_PARAM_LEN ||
            candidateParam.split('/', '\\').any { it.toByteArray(StandardCharsets.UTF_8).size > 255 }
        ) {
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Invalid or overly long file path"}""")
            return
        }

        if (!booksDir.exists()) {
            booksDir.mkdirs()
        }

        val targetFile = if (!requestedPath.isNullOrBlank()) {
            File(requestedPath)
        } else {
            File(booksDir, requestedName!!)
        }

        val booksDirCanonical: String
        val targetCanonical: String
        try {
            booksDirCanonical = booksDir.canonicalPath
            targetCanonical = targetFile.canonicalPath
        } catch (_: IOException) {
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Invalid file path"}""")
            return
        }

        try {
            if (!targetCanonical.startsWith(booksDirCanonical + File.separator)) {
                sendJson(output, 403, "Forbidden", """{"ok":false,"error":"Access denied"}""")
                return
            }
            if (!targetFile.exists() || !targetFile.isFile) {
                sendJson(output, 404, "Not Found", """{"ok":false,"error":"Book file not found"}""")
                return
            }

            val length = targetFile.length()
            val contentType = guessContentType(targetFile.name)
            val rangeHeader = headers["range"]
            if (!rangeHeader.isNullOrBlank()) {
                val range = parseByteRange(rangeHeader, length)
                if (range == null) {
                    val errHeader = buildString {
                        append("HTTP/1.1 416 Range Not Satisfiable\r\n")
                        append("Content-Range: bytes */").append(length).append("\r\n")
                        append("Accept-Ranges: bytes\r\n")
                        append("Content-Length: 0\r\n")
                        append("Connection: close\r\n\r\n")
                    }
                    output.write(errHeader.toByteArray(StandardCharsets.US_ASCII))
                    output.flush()
                    return
                }

                val (start, end) = range
                val rangeLen = end - start + 1L
                val header = buildString {
                    append("HTTP/1.1 206 Partial Content\r\n")
                    append("Content-Type: ").append(contentType).append("\r\n")
                    append("Accept-Ranges: bytes\r\n")
                    append("Content-Range: bytes ").append(start).append('-').append(end).append('/').append(length).append("\r\n")
                    append("Content-Length: ").append(rangeLen).append("\r\n")
                    append("Cache-Control: private, max-age=300\r\n")
                    append("Connection: close\r\n\r\n")
                }
                output.write(header.toByteArray(StandardCharsets.US_ASCII))

                val buffer = ByteArray(STREAM_BUFFER_SIZE)
                var remaining = rangeLen
                RandomAccessFile(targetFile, "r").use { raf ->
                    raf.seek(start)
                    while (remaining > 0L) {
                        val toRead = remaining.coerceAtMost(buffer.size.toLong()).toInt()
                        val read = raf.read(buffer, 0, toRead)
                        if (read == -1) break
                        output.write(buffer, 0, read)
                        remaining -= read
                    }
                }
                output.flush()
                return
            }

            val header = buildString {
                append("HTTP/1.1 200 OK\r\n")
                append("Content-Type: ").append(contentType).append("\r\n")
                append("Accept-Ranges: bytes\r\n")
                append("Content-Length: ").append(length).append("\r\n")
                append("Cache-Control: private, max-age=300\r\n")
                append("Connection: close\r\n\r\n")
            }
            output.write(header.toByteArray(StandardCharsets.US_ASCII))

            val buffer = ByteArray(STREAM_BUFFER_SIZE)
            FileInputStream(targetFile).use { fis ->
                while (true) {
                    val read = fis.read(buffer)
                    if (read == -1) break
                    output.write(buffer, 0, read)
                }
            }
            output.flush()
        } catch (e: IOException) {
            Log.w(TAG, "Error streaming book file: ${e.message}")
        }
    }

    private fun serveSyncState(output: OutputStream) {
        val bytes = synchronized(syncLock) {
            if (syncStateFile.exists() && syncStateFile.isFile) {
                try {
                    syncStateFile.readBytes()
                } catch (_: IOException) {
                    null
                }
            } else {
                null
            }
        }
        if (bytes == null || bytes.isEmpty()) {
            sendJson(output, 200, "OK", """{"version":2,"empty":true}""")
            return
        }
        sendResponse(output, 200, "OK", "application/json; charset=utf-8", bytes)
    }

    private fun serveSyncCovers(output: OutputStream, query: String, headers: Map<String, String>) {
        val (bytes, mtime) = synchronized(syncLock) {
            if (syncCoversFile.exists() && syncCoversFile.isFile) {
                try {
                    syncCoversFile.readBytes() to syncCoversFile.lastModified()
                } catch (_: IOException) {
                    null to 0L
                }
            } else {
                null to 0L
            }
        }
        val rawIds = extractQueryParam(query, "ids")
            ?: extractQueryParam(query, "bookIds")
            ?: extractQueryParam(query, "id")
        val hasIdsFilter = rawIds != null
        val requestedIds = rawIds
            ?.split(',')
            ?.map { it.trim() }
            ?.filter { it.isNotEmpty() }
            ?.toCollection(LinkedHashSet())
            ?: emptySet()

        val fullBytes = if (bytes == null || bytes.isEmpty()) ByteArray(0) else bytes
        val (payload, etag) = if (hasIdsFilter) {
            val filtered = JSONObject()
            if (requestedIds.isNotEmpty() && fullBytes.isNotEmpty()) {
                try {
                    val src = JSONObject(String(fullBytes, StandardCharsets.UTF_8))
                    for (id in requestedIds) {
                        if (src.has(id)) {
                            filtered.put(id, src.get(id))
                        }
                    }
                } catch (_: Exception) {
                    // ignore malformed cover cache
                }
            }
            val filteredBytes = filtered.toString().toByteArray(StandardCharsets.UTF_8)
            val idsSig = requestedIds.sorted().joinToString(",").hashCode()
            filteredBytes to "W/\"${filteredBytes.size}-$mtime-$idsSig\""
        } else {
            val allBytes = if (fullBytes.isEmpty()) "{}".toByteArray(StandardCharsets.UTF_8) else fullBytes
            allBytes to "W/\"${allBytes.size}-$mtime\""
        }

        val ifNoneMatch = headers["if-none-match"]?.trim()
        if (ifNoneMatch != null && ifNoneMatch == etag) {
            val header = buildString {
                append("HTTP/1.1 304 Not Modified\r\n")
                append("ETag: ").append(etag).append("\r\n")
                append("Cache-Control: private, max-age=600\r\n")
                append("Connection: close\r\n\r\n")
            }
            output.write(header.toByteArray(StandardCharsets.US_ASCII))
            output.flush()
            return
        }

        val header = buildString {
            append("HTTP/1.1 200 OK\r\n")
            append("Content-Type: application/json; charset=utf-8\r\n")
            append("Content-Length: ").append(payload.size).append("\r\n")
            append("ETag: ").append(etag).append("\r\n")
            append("Cache-Control: private, max-age=600\r\n")
            append("Connection: close\r\n\r\n")
        }
        output.write(header.toByteArray(StandardCharsets.US_ASCII))
        output.write(payload)
        output.flush()
    }

    private fun handleSyncPush(
        input: BufferedInputStream,
        output: OutputStream,
        headers: Map<String, String>
    ) {
        val contentLength = headers["content-length"]?.toLongOrNull()
        if (contentLength == null || contentLength < 10L || contentLength > MAX_SYNC_BODY_BYTES) {
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Invalid sync payload size"}""")
            return
        }

        if (headers["expect"]?.equals("100-continue", ignoreCase = true) == true) {
            output.write("HTTP/1.1 100 Continue\r\n\r\n".toByteArray(StandardCharsets.US_ASCII))
            output.flush()
        }

        val bodyBytes = ByteArray(contentLength.toInt())
        var offset = 0
        while (offset < bodyBytes.size) {
            val read = input.read(bodyBytes, offset, bodyBytes.size - offset)
            if (read == -1) {
                throw EOFException("Unexpected EOF reading sync payload")
            }
            offset += read
        }

        val jsonText = String(bodyBytes, StandardCharsets.UTF_8).trim()
        val parsed = try {
            org.json.JSONObject(jsonText)
        } catch (_: Exception) {
            null
        }
        val booksArr = parsed?.optJSONArray("books")
        if (parsed == null || !parsed.has("version") || booksArr == null) {
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Invalid sync snapshot schema"}""")
            return
        }

        val optionalArraysValid = listOf("shelves", "annotations", "readingLogs").all { key ->
            !parsed.has(key) || parsed.isNull(key) || parsed.optJSONArray(key) != null
        }
        if (!optionalArraysValid) {
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Invalid sync collection schema"}""")
            return
        }

        for (i in 0 until booksArr.length()) {
            val b = booksArr.optJSONObject(i)
            val id = b?.optString("id", "")?.trim() ?: ""
            val title = b?.optString("title", "")?.trim() ?: ""
            val format = b?.optString("format", "")?.trim()?.lowercase(Locale.ROOT) ?: ""
            val progressOk = if (b != null && b.has("progress") && !b.isNull("progress")) {
                val pVal = b.optDouble("progress", Double.NaN)
                pVal.isFinite()
            } else {
                true
            }
            if (b == null || id.isEmpty() || title.isEmpty() || format !in ALLOWED_BOOK_FORMATS || !progressOk) {
                sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Invalid book item at index $i"}""")
                return
            }
        }

        val encoded = jsonText.toByteArray(StandardCharsets.UTF_8)
        val wipeBlocked = synchronized(syncLock) {
            val existingCount = if (booksArr.length() == 0 && syncStateFile.exists() && syncStateFile.isFile) {
                try {
                    org.json.JSONObject(String(syncStateFile.readBytes(), StandardCharsets.UTF_8))
                        .optJSONArray("books")?.length() ?: 0
                } catch (_: Exception) {
                    0
                }
            } else {
                0
            }
            if (existingCount > 0 && booksArr.length() == 0) {
                true
            } else {
                syncStateFile.parentFile?.mkdirs()
                writeBytesAtomically(syncIncomingFile, encoded)
                writeBytesAtomically(syncStateFile, encoded)
                false
            }
        }
        if (wipeBlocked) {
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Refusing to overwrite non-empty library with empty books list"}""")
            return
        }

        try {
            onSyncStatePushed()
        } catch (e: Exception) {
            Log.e(TAG, "onSyncStatePushed callback failed", e)
        }

        val now = System.currentTimeMillis()
        sendJson(output, 200, "OK", """{"ok":true,"syncedAt":$now}""")
    }

    private fun writeBytesAtomically(target: File, data: ByteArray) {
        val tmp = File(target.parentFile, ".tmp_${target.name}_${UUID.randomUUID()}")
        FileOutputStream(tmp).use { fos ->
            fos.write(data)
            fos.flush()
        }
        if (!tmp.renameTo(target)) {
            tmp.inputStream().use { src ->
                FileOutputStream(target).use { dst ->
                    src.copyTo(dst, STREAM_BUFFER_SIZE)
                }
            }
            tmp.delete()
        }
    }

    private fun serveBooksList(output: OutputStream) {
        if (!booksDir.exists()) {
            booksDir.mkdirs()
        }

        val files = booksDir.listFiles { file ->
            file.isFile && !file.name.startsWith(".tmp_") && !file.name.endsWith(".meta.json")
        }?.sortedByDescending { it.lastModified() } ?: emptyList()

        val sb = StringBuilder(256)
        sb.append("""{"books":[""")
        files.forEachIndexed { index, file ->
            if (index > 0) sb.append(',')
            sb.append("""{"storedName":"""")
            sb.append(jsonEscape(file.name))
            sb.append("""","size":""")
            sb.append(file.length())
            sb.append(""","modifiedAt":""")
            sb.append(file.lastModified())
            sb.append('}')
        }
        sb.append("]}")

        sendJson(output, 200, "OK", sb.toString())
    }

    private fun handleUpload(
        input: BufferedInputStream,
        output: OutputStream,
        query: String,
        headers: Map<String, String>
    ) {
        val contentLengthStr = headers["content-length"]
        val contentLength = contentLengthStr?.toLongOrNull()
        if (contentLength == null || contentLength < 0L) {
            sendJson(output, 411, "Length Required", """{"ok":false,"error":"Valid Content-Length required"}""")
            return
        }
        if (contentLength == 0L) {
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Empty file upload rejected"}""")
            return
        }

        if (headers["expect"]?.equals("100-continue", ignoreCase = true) == true) {
            output.write("HTTP/1.1 100 Continue\r\n\r\n".toByteArray(StandardCharsets.US_ASCII))
            output.flush()
        }

        val rawName = extractQueryParam(query, "name") ?: "book_${System.currentTimeMillis()}.bin"
        val originalName = sanitizeOriginalName(rawName)
        if (!isSupportedBookFilename(originalName)) {
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Unsupported book format"}""")
            return
        }
        val safeName = sanitizeFilenameKeepExt(originalName)
        val shortUuid = UUID.randomUUID().toString().substring(0, 8)
        val storedFileName = "${System.currentTimeMillis()}_${shortUuid}_$safeName"

        if (!booksDir.exists()) {
            booksDir.mkdirs()
        }

        val tempFile = File(booksDir, ".tmp_${UUID.randomUUID()}")
        val destFile = File(booksDir, storedFileName)
        var completed = false

        try {
            val buffer = ByteArray(STREAM_BUFFER_SIZE)
            var remaining = contentLength

            FileOutputStream(tempFile).use { fos ->
                while (remaining > 0L) {
                    val toRead = minOf(buffer.size.toLong(), remaining).toInt()
                    val read = input.read(buffer, 0, toRead)
                    if (read == -1) {
                        throw EOFException("Unexpected EOF with $remaining bytes remaining")
                    }
                    fos.write(buffer, 0, read)
                    remaining -= read
                }
                fos.flush()
            }

            if (!tempFile.renameTo(destFile)) {
                tempFile.inputStream().use { src ->
                    FileOutputStream(destFile).use { dst ->
                        src.copyTo(dst, STREAM_BUFFER_SIZE)
                    }
                }
                tempFile.delete()
            }

            completed = true
            val actualSize = destFile.length()
            uploadedCounter.incrementAndGet()

            try {
                onFileUploaded(destFile, originalName, actualSize)
            } catch (cbError: Exception) {
                Log.e(TAG, "onFileUploaded callback failed", cbError)
            }

            val json = """{"ok":true,"fileName":"${jsonEscape(originalName)}","nativePath":"${jsonEscape(destFile.absolutePath)}","fileSize":$actualSize}"""
            sendJson(output, 200, "OK", json)
        } catch (e: Exception) {
            Log.e(TAG, "Upload failed for $originalName", e)
            sendJson(output, 500, "Internal Server Error", """{"ok":false,"error":"${jsonEscape(e.message ?: "Upload failed")}"}""")
        } finally {
            if (!completed && tempFile.exists()) {
                tempFile.delete()
            }
        }
    }

    private fun extractQueryParam(query: String, key: String): String? {
        if (query.isEmpty()) return null
        val pairs = query.split('&')
        for (pair in pairs) {
            val eq = pair.indexOf('=')
            val k = if (eq >= 0) pair.substring(0, eq) else pair
            if (k == key) {
                val rawVal = if (eq >= 0) pair.substring(eq + 1) else ""
                return try {
                    URLDecoder.decode(rawVal, "UTF-8")
                } catch (_: Exception) {
                    rawVal
                }
            }
        }
        return null
    }

    private fun isSupportedBookFilename(name: String): Boolean {
        val lower = name.lowercase(Locale.ROOT)
        return ALLOWED_BOOK_EXTS.any { lower.endsWith(it) }
    }

    private fun sanitizeOriginalName(name: String): String {
        val base = name.substringAfterLast('/').substringAfterLast('\\').trim()
        return if (base.isEmpty()) "book_${System.currentTimeMillis()}.bin" else base
    }

    private fun truncateUtf8Stem(stem: String, maxBytes: Int): String {
        val bytes = stem.toByteArray(StandardCharsets.UTF_8)
        if (bytes.size <= maxBytes) return stem
        var out = StringBuilder()
        var used = 0
        var i = 0
        while (i < stem.length) {
            val cp = stem.codePointAt(i)
            val charStr = String(Character.toChars(cp))
            val len = charStr.toByteArray(StandardCharsets.UTF_8).size
            if (used + len > maxBytes) break
            out.append(charStr)
            used += len
            i += Character.charCount(cp)
        }
        return out.toString().trim().ifEmpty { "book" }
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
            val rawStem = cleaned.substring(0, lastDot).trim().ifEmpty { "book" }
            val ext = cleaned.substring(lastDot)
            val stem = truncateUtf8Stem(rawStem, 160)
            return "$stem$ext"
        }

        return truncateUtf8Stem(cleaned, 176)
    }

    private fun sendCorsPreflight(output: OutputStream) {
        val headers = buildString {
            append("HTTP/1.1 204 No Content\r\n")
            append("Connection: close\r\n\r\n")
        }
        output.write(headers.toByteArray(StandardCharsets.US_ASCII))
        output.flush()
    }

    private fun sendJson(output: OutputStream, statusCode: Int, statusText: String, jsonBody: String) {
        sendResponse(output, statusCode, statusText, "application/json; charset=utf-8", jsonBody.toByteArray(StandardCharsets.UTF_8))
    }

    private fun sendResponse(
        output: OutputStream,
        statusCode: Int,
        statusText: String,
        contentType: String,
        body: ByteArray,
        cacheControl: String = "no-store"
    ) {
        val header = buildString {
            append("HTTP/1.1 ").append(statusCode).append(' ').append(statusText).append("\r\n")
            append("Content-Type: ").append(contentType).append("\r\n")
            append("Content-Length: ").append(body.size).append("\r\n")
            append("Cache-Control: ").append(cacheControl).append("\r\n")
            append("Connection: close\r\n\r\n")
        }
        output.write(header.toByteArray(StandardCharsets.US_ASCII))
        output.write(body)
        output.flush()
    }

    private fun jsonEscape(value: String): String {
        val sb = StringBuilder(value.length + 8)
        for (ch in value) {
            when (ch) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> {
                    if (ch.code < 0x20) {
                        sb.append(String.format(Locale.US, "\\u%04x", ch.code))
                    } else {
                        sb.append(ch)
                    }
                }
            }
        }
        return sb.toString()
    }
}

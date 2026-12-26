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
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Collections
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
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
    private val onFileUploaded: (file: File, originalName: String, fileSize: Long, bookId: String, contentHash: String) -> Unit,
    private val onActivity: (() -> Unit)? = null
) {
    companion object {
        private const val TAG = "YueJianWifiServer"
        private const val START_PORT = 8899
        private const val MAX_PORT = 8915
        const val DISCOVERY_UDP_PORT = 18898
        private const val MAX_HEADER_BYTES = 64 * 1024
        private const val MAX_REQUEST_TARGET_LEN = 4096
        private const val MAX_FILE_PARAM_LEN = 1024
        private const val MAX_SYNC_BODY_BYTES = 5L * 1024 * 1024
        private const val MAX_WORKER_THREADS = 24
        private const val MAX_QUEUED_CONNECTIONS = 48
        private const val STREAM_BUFFER_SIZE = 65536
        private const val HEADER_READ_TIMEOUT_MS = 10_000
        private const val BODY_SOCKET_TIMEOUT_MS = 30_000
        private const val AUTH_PREFS_NAME = "yuejian_lan_auth_prefs"
        private const val KEY_PAIRING_ENABLED = "pairing_enabled"
        private const val KEY_PAIRING_CODE = "pairing_code"
        private const val KEY_SESSIONS_JSON = "pairing_sessions_json"
        private const val MAX_PERSISTED_SESSIONS = 20
        private const val PAIR_COOKIE_NAME = "yj_pair"
        private const val SESSION_TTL_MS = 30L * 24L * 60L * 60L * 1000L
        private const val MAX_PAIR_FAILS = 5
        private const val PAIR_LOCKOUT_MS = 30_000L
        private val ALLOWED_BOOK_FORMATS = setOf("epub", "pdf", "txt", "mobi", "azw3", "fb2", "cbz")
        private val secureRandom = SecureRandom()

        fun clearPersistedPairingSessions(context: Context) {
            val prefs = context.applicationContext.getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit().remove(KEY_SESSIONS_JSON).apply()
        }

        fun isPairingEnabled(context: Context): Boolean {
            val prefs = context.applicationContext.getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE)
            return prefs.getBoolean(KEY_PAIRING_ENABLED, false)
        }

        fun getOrCreatePairingCode(context: Context, regenerate: Boolean = false): String {
            val prefs = context.applicationContext.getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE)
            val existing = prefs.getString(KEY_PAIRING_CODE, "")?.trim().orEmpty()
            if (!regenerate && existing.length == 6 && existing.all { it in '0'..'9' }) {
                return existing
            }
            val code = (100000 + secureRandom.nextInt(900000)).toString()
            prefs.edit().putString(KEY_PAIRING_CODE, code).apply()
            return code
        }

        fun updatePairingPrefs(context: Context, enabled: Boolean?, regenerate: Boolean = false): Pair<Boolean, String> {
            val prefs = context.applicationContext.getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE)
            val nextEnabled = enabled ?: prefs.getBoolean(KEY_PAIRING_ENABLED, false)
            val nextCode = getOrCreatePairingCode(context, regenerate = regenerate)
            prefs.edit()
                .putBoolean(KEY_PAIRING_ENABLED, nextEnabled)
                .putString(KEY_PAIRING_CODE, nextCode)
                .apply()
            return nextEnabled to nextCode
        }
        private val ALLOWED_BOOK_EXTS = listOf(".epub", ".pdf", ".mobi", ".azw3", ".azw", ".fb2", ".fbz", ".fb2.zip", ".cbz", ".txt")
        private val SIMPLE_CORS_CONTENT_TYPES = setOf(
            "text/plain",
            "application/x-www-form-urlencoded",
            "multipart/form-data"
        )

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
    private val sessionsLock = Any()
    private val validSessions = ConcurrentHashMap<String, Long>()
    private val pairFailures = ConcurrentHashMap<String, Pair<Int, Long>>()

    @Volatile
    var lastActivityAt: Long = System.currentTimeMillis()
        private set

    init {
        loadPersistedSessions()
    }

    private fun touchActivity() {
        lastActivityAt = System.currentTimeMillis()
        onActivity?.invoke()
    }

    private fun loadPersistedSessions() {
        try {
            val prefs = context.applicationContext.getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE)
            val raw = prefs.getString(KEY_SESSIONS_JSON, "")?.trim().orEmpty()
            if (raw.isEmpty()) return
            val obj = JSONObject(raw)
            val now = System.currentTimeMillis()
            var pruned = false
            val keys = obj.keys()
            while (keys.hasNext()) {
                val token = keys.next()
                val expiresAt = obj.optLong(token, 0L)
                if (token.isNotBlank() && expiresAt > now) {
                    validSessions[token] = expiresAt
                } else {
                    pruned = true
                }
            }
            if (pruned) {
                persistSessions()
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed to load persisted pairing sessions: ${e.message}")
        }
    }

    private fun persistSessions() {
        synchronized(sessionsLock) {
            try {
                val now = System.currentTimeMillis()
                val alive = validSessions.entries
                    .filter { it.value > now }
                    .sortedByDescending { it.value }
                    .take(MAX_PERSISTED_SESSIONS)
                validSessions.keys.retainAll(alive.map { it.key }.toSet())
                val obj = JSONObject()
                for (entry in alive) {
                    obj.put(entry.key, entry.value)
                }
                val prefs = context.applicationContext.getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE)
                prefs.edit().putString(KEY_SESSIONS_JSON, obj.toString()).apply()
            } catch (e: Exception) {
                Log.w(TAG, "Failed to persist pairing sessions: ${e.message}")
            }
        }
    }

    fun clearPairingSessions() {
        validSessions.clear()
        pairFailures.clear()
        clearPersistedPairingSessions(context)
    }

    private fun extractCookieToken(cookieHeader: String?): String? {
        if (cookieHeader.isNullOrBlank()) return null
        for (part in cookieHeader.split(';')) {
            val idx = part.indexOf('=')
            if (idx <= 0) continue
            val k = part.substring(0, idx).trim()
            if (k == PAIR_COOKIE_NAME) {
                return part.substring(idx + 1).trim().takeIf { it.isNotEmpty() }
            }
        }
        return null
    }

    private fun isRequestAuthenticated(headers: Map<String, String>): Boolean {
        if (!isPairingEnabled(context)) return true
        val token = headers["x-pairing-token"]?.trim().takeUnless { it.isNullOrEmpty() }
            ?: extractCookieToken(headers["cookie"])
            ?: return false
        val expiresAt = validSessions[token] ?: return false
        if (System.currentTimeMillis() > expiresAt) {
            validSessions.remove(token)
            persistSessions()
            return false
        }
        return true
    }

    private fun generateSessionToken(): String {
        val bytes = ByteArray(16)
        secureRandom.nextBytes(bytes)
        val sb = StringBuilder(32)
        for (b in bytes) {
            sb.append(String.format(Locale.US, "%02x", b))
        }
        return sb.toString()
    }

    private fun handleAuthPair(
        input: BufferedInputStream,
        output: OutputStream,
        headers: Map<String, String>,
        socket: Socket
    ) {
        val remoteIp = socket.inetAddress?.hostAddress ?: "unknown"
        val now = System.currentTimeMillis()
        val failInfo = pairFailures[remoteIp]
        if (failInfo != null && failInfo.first >= MAX_PAIR_FAILS && now < failInfo.second) {
            drainSmallRequestBody(input, headers, socket)
            sendJson(output, 429, "Too Many Requests", """{"ok":false,"error":"尝试次数过多，请 30 秒后再试"}""")
            return
        }

        val contentLength = headers["content-length"]?.toIntOrNull() ?: 0
        if (contentLength <= 0 || contentLength > 4096) {
            drainSmallRequestBody(input, headers, socket)
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"配对请求无效"}""")
            return
        }

        val bodyBytes = ByteArray(contentLength)
        var read = 0
        while (read < contentLength) {
            val n = input.read(bodyBytes, read, contentLength - read)
            if (n <= 0) break
            read += n
        }

        val submitted = try {
            val obj = JSONObject(String(bodyBytes, 0, read, StandardCharsets.UTF_8))
            obj.optString("code", "").replace(Regex("\\s+"), "").trim()
        } catch (_: Exception) {
            ""
        }

        if (!isPairingEnabled(context)) {
            sendJson(output, 200, "OK", """{"ok":true,"authRequired":false,"authenticated":true}""")
            return
        }

        val expected = getOrCreatePairingCode(context, regenerate = false)
        val matched = submitted.length == 6 && MessageDigest.isEqual(
            submitted.toByteArray(StandardCharsets.UTF_8),
            expected.toByteArray(StandardCharsets.UTF_8)
        )
        if (!matched) {
            val prevCount = if (failInfo != null && now < failInfo.second) failInfo.first else 0
            pairFailures[remoteIp] = (prevCount + 1) to (now + PAIR_LOCKOUT_MS)
            sendJson(output, 401, "Unauthorized", """{"ok":false,"error":"配对码错误，请核对手机上显示的 6 位数字","authRequired":true}""")
            return
        }

        pairFailures.remove(remoteIp)
        val token = generateSessionToken()
        validSessions[token] = now + SESSION_TTL_MS
        persistSessions()
        val cookieHeader = "Set-Cookie: $PAIR_COOKIE_NAME=$token; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000"
        sendJson(
            output,
            200,
            "OK",
            """{"ok":true,"authRequired":true,"authenticated":true}""",
            extraHeaders = listOf(cookieHeader)
        )
    }

    private var serverSocket: ServerSocket? = null
    private var executor: ExecutorService? = null
    private var acceptThread: Thread? = null
    private var discoverySocket: DatagramSocket? = null
    private var discoveryThread: Thread? = null
    private var announceThread: Thread? = null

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
        lastActivityAt = System.currentTimeMillis()
        running.set(true)

        val pool = ThreadPoolExecutor(
            4,
            MAX_WORKER_THREADS,
            60L,
            TimeUnit.SECONDS,
            LinkedBlockingQueue<Runnable>(MAX_QUEUED_CONNECTIONS)
        ).apply {
            allowCoreThreadTimeOut(true)
        }
        executor = pool

        val thread = Thread({
            while (running.get()) {
                try {
                    val client = boundSocket.accept()
                    if (!running.get()) {
                        client.close()
                        break
                    }
                    try {
                        pool.execute { handleClient(client) }
                    } catch (_: RejectedExecutionException) {
                        try {
                            sendJson(
                                client.getOutputStream(),
                                503,
                                "Service Unavailable",
                                """{"ok":false,"error":"Server busy"}"""
                            )
                        } catch (_: Exception) {
                        } finally {
                            try {
                                client.close()
                            } catch (_: IOException) {
                            }
                        }
                    }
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

        startDiscoveryResponder(boundPort)
        broadcastOnlineAnnouncement(boundPort)

        return boundPort
    }

    private fun startDiscoveryResponder(httpPort: Int) {
        try {
            val socket = DatagramSocket(null).apply {
                reuseAddress = true
                broadcast = true
                bind(InetSocketAddress(DISCOVERY_UDP_PORT))
            }
            discoverySocket = socket
            val t = Thread({
                val buf = ByteArray(256)
                while (running.get()) {
                    try {
                        val packet = DatagramPacket(buf, buf.size)
                        socket.receive(packet)
                        val msg = String(packet.data, packet.offset, packet.length, StandardCharsets.UTF_8).trim()
                        if (msg.startsWith("YUEJIAN_DISCOVER")) {
                            val reply = """{"app":"YueJian","event":"discover","port":$httpPort,"authRequired":${isPairingEnabled(context)}}"""
                            val replyBytes = reply.toByteArray(StandardCharsets.UTF_8)
                            val outPacket = DatagramPacket(replyBytes, replyBytes.size, packet.address, packet.port)
                            socket.send(outPacket)
                        }
                    } catch (e: IOException) {
                        if (running.get()) {
                            Log.w(TAG, "UDP discovery receive error: ${e.message}")
                        }
                    }
                }
            }, "YueJian-UdpDiscover").apply {
                isDaemon = true
            }
            discoveryThread = t
            t.start()
        } catch (e: Exception) {
            Log.w(TAG, "Unable to bind UDP discovery responder on port $DISCOVERY_UDP_PORT: ${e.message}")
        }
    }

    private fun broadcastOnlineAnnouncement(httpPort: Int) {
        val t = Thread({
            val delays = longArrayOf(0L, 600L, 1500L)
            var sock: DatagramSocket? = null
            try {
                sock = DatagramSocket().apply { broadcast = true }
                for (delayMs in delays) {
                    if (!running.get()) break
                    if (delayMs > 0L) {
                        try {
                            Thread.sleep(delayMs)
                        } catch (_: InterruptedException) {
                            break
                        }
                    }
                    if (!running.get()) break
                    val payload = """{"app":"YueJian","event":"online","port":$httpPort,"authRequired":${isPairingEnabled(context)}}"""
                        .toByteArray(StandardCharsets.UTF_8)
                    val targets = LinkedHashSet<InetAddress>()
                    try {
                        targets.add(InetAddress.getByName("255.255.255.255"))
                    } catch (_: Exception) {
                    }
                    try {
                        val interfaces = NetworkInterface.getNetworkInterfaces()
                        if (interfaces != null) {
                            for (ni in Collections.list(interfaces)) {
                                if (!ni.isUp || ni.isLoopback || ni.isVirtual) continue
                                for (ia in ni.interfaceAddresses) {
                                    val bcast = ia.broadcast
                                    if (bcast is Inet4Address) {
                                        targets.add(bcast)
                                    }
                                }
                            }
                        }
                    } catch (_: Exception) {
                    }
                    for (addr in targets) {
                        try {
                            val packet = DatagramPacket(payload, payload.size, addr, DISCOVERY_UDP_PORT)
                            sock.send(packet)
                        } catch (_: IOException) {
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "UDP online announce failed: ${e.message}")
            } finally {
                try {
                    sock?.close()
                } catch (_: Exception) {
                }
            }
        }, "YueJian-UdpAnnounce").apply {
            isDaemon = true
        }
        announceThread = t
        t.start()
    }

    @Synchronized
    fun stop() {
        running.set(false)
        port = 0
        try {
            discoverySocket?.close()
        } catch (_: Exception) {
        }
        discoverySocket = null
        discoveryThread = null
        announceThread = null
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
            socket.soTimeout = HEADER_READ_TIMEOUT_MS
            val input = BufferedInputStream(socket.getInputStream(), STREAM_BUFFER_SIZE)
            val output = socket.getOutputStream()

            val headerBytes = try {
                readHeaderBytes(input) ?: return
            } catch (_: HeaderTooLargeException) {
                sendJson(output, 431, "Request Header Fields Too Large", """{"ok":false,"error":"Request headers too large"}""")
                return
            } catch (_: HeaderTimeoutException) {
                sendJson(output, 408, "Request Timeout", """{"ok":false,"error":"Request header timeout"}""")
                return
            } catch (_: SocketTimeoutException) {
                sendJson(output, 408, "Request Timeout", """{"ok":false,"error":"Request header timeout"}""")
                return
            }
            socket.soTimeout = BODY_SOCKET_TIMEOUT_MS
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

            val hostHeader = headers["host"]
            if (!isAllowedHostHeader(hostHeader)) {
                if (method == "POST") drainSmallRequestBody(input, headers, socket)
                sendJson(output, 403, "Forbidden", """{"ok":false,"error":"Invalid Host header"}""")
                return
            }

            touchActivity()

            if (method == "POST" && !isSameOriginPost(headers, hostHeader!!)) {
                drainSmallRequestBody(input, headers, socket)
                sendJson(output, 403, "Forbidden", """{"ok":false,"error":"Cross-site request blocked"}""")
                return
            }

            val qIndex = rawTarget.indexOf('?')
            val path = if (qIndex >= 0) rawTarget.substring(0, qIndex) else rawTarget
            val query = if (qIndex >= 0) rawTarget.substring(qIndex + 1) else ""
            val isHead = method == "HEAD"
            val isRead = method == "GET" || isHead

            val authed = isRequestAuthenticated(headers)
            when {
                isRead && (path == "/" || path == "/index.html") -> servePublicAsset(output, "index.html", isHead)
                isRead && path == "/favicon.ico" -> {
                    val header = "HTTP/1.1 204 No Content\r\nCache-Control: public, max-age=86400\r\nConnection: close\r\n\r\n"
                    output.write(header.toByteArray(StandardCharsets.US_ASCII))
                    output.flush()
                }
                isRead && (path == "/upload" || path == "/portal" || path == "/upload.html") -> servePortalHtml(output, isHead)
                isRead && path == "/api/ping" -> {
                    val ver = try {
                        context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "2.3.3"
                    } catch (_: Exception) {
                        "2.3.3"
                    }
                    val authReq = isPairingEnabled(context)
                    sendJson(
                        output,
                        200,
                        "OK",
                        """{"ok":true,"app":"YueJian","mode":"lan-host","version":"${jsonEscape(ver)}","authRequired":$authReq,"authenticated":$authed}""",
                        isHead
                    )
                }
                method == "POST" && path == "/api/auth/pair" -> handleAuthPair(input, output, headers, socket)
                isRead && path == "/api/books" -> {
                    if (!authed) {
                        sendJson(output, 401, "Unauthorized", """{"ok":false,"error":"请输入手机端 6 位配对码","authRequired":true}""", isHead)
                    } else {
                        serveBooksList(output, isHead)
                    }
                }
                isRead && path == "/api/book-file" -> {
                    if (!authed) {
                        sendJson(output, 401, "Unauthorized", """{"ok":false,"error":"请输入手机端 6 位配对码","authRequired":true}""", isHead)
                    } else {
                        serveBookFile(output, query, headers, isHead)
                    }
                }
                isRead && path == "/api/sync/state" -> {
                    if (!authed) {
                        sendJson(output, 401, "Unauthorized", """{"ok":false,"error":"请输入手机端 6 位配对码","authRequired":true}""", isHead)
                    } else {
                        serveSyncState(output, isHead)
                    }
                }
                isRead && path == "/api/sync/covers" -> {
                    if (!authed) {
                        sendJson(output, 401, "Unauthorized", """{"ok":false,"error":"请输入手机端 6 位配对码","authRequired":true}""", isHead)
                    } else {
                        serveSyncCovers(output, query, headers, isHead)
                    }
                }
                method == "POST" && path == "/api/sync/push" -> {
                    if (!authed) {
                        drainSmallRequestBody(input, headers, socket)
                        sendJson(output, 401, "Unauthorized", """{"ok":false,"error":"请输入手机端 6 位配对码","authRequired":true}""")
                    } else {
                        handleSyncPush(input, output, headers, socket)
                    }
                }
                method == "POST" && path == "/api/sync/cover" -> {
                    if (!authed) {
                        drainSmallRequestBody(input, headers, socket)
                        sendJson(output, 401, "Unauthorized", """{"ok":false,"error":"请输入手机端 6 位配对码","authRequired":true}""")
                    } else {
                        handleSyncCover(input, output, headers, socket)
                    }
                }
                method == "POST" && path == "/api/upload" -> {
                    if (!authed) {
                        drainSmallRequestBody(input, headers, socket)
                        sendJson(output, 401, "Unauthorized", """{"ok":false,"error":"请输入手机端 6 位配对码","authRequired":true}""")
                    } else {
                        handleUpload(input, output, query, headers, socket)
                    }
                }
                isRead -> servePublicAsset(output, path.removePrefix("/"), isHead)
                else -> sendJson(output, 404, "Not Found", """{"ok":false,"error":"Route not found"}""")
            }
        } catch (e: SocketTimeoutException) {
            Log.w(TAG, "Client socket timed out: ${e.message}")
        } catch (e: Exception) {
            Log.e(TAG, "Error handling client request", e)
        } finally {
            try {
                socket.shutdownOutput()
            } catch (_: Exception) {
            }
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
        val deadlineMs = System.currentTimeMillis() + HEADER_READ_TIMEOUT_MS

        while (baos.size() < MAX_HEADER_BYTES) {
            if (System.currentTimeMillis() > deadlineMs) {
                throw HeaderTimeoutException()
            }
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
    private class HeaderTimeoutException : IOException("HTTP headers read timed out")

    private fun isValidIpv4(host: String): Boolean {
        val parts = host.split('.')
        if (parts.size != 4) return false
        for (p in parts) {
            if (p.isEmpty() || p.length > 3 || !p.all { it in '0'..'9' }) return false
            val v = p.toIntOrNull() ?: return false
            if (v !in 0..255) return false
        }
        return true
    }

    private fun isAllowedHostHeader(hostHeader: String?): Boolean {
        if (hostHeader.isNullOrBlank()) return false
        val raw = hostHeader.trim().lowercase(Locale.ROOT)
        if (raw.startsWith("[")) {
            val closeIdx = raw.indexOf(']')
            if (closeIdx <= 1) return false
            val host = raw.substring(1, closeIdx)
            val rest = raw.substring(closeIdx + 1)
            if (rest.isNotEmpty()) {
                if (!rest.startsWith(":")) return false
                val port = rest.substring(1).toIntOrNull() ?: return false
                if (port !in 1..65535) return false
            }
            return host == "::1" || host == "::ffff:127.0.0.1"
        }

        val colonIdx = raw.indexOf(':')
        val hostPart = if (colonIdx >= 0) {
            if (raw.indexOf(':', colonIdx + 1) >= 0) return false
            val port = raw.substring(colonIdx + 1).toIntOrNull() ?: return false
            if (port !in 1..65535) return false
            raw.substring(0, colonIdx)
        } else {
            raw
        }
        return hostPart == "localhost" || isValidIpv4(hostPart)
    }

    private fun extractAuthorityFromUrl(url: String): String? {
        val schemeSep = url.indexOf("://")
        if (schemeSep <= 0) return null
        val start = schemeSep + 3
        var end = url.length
        for (i in start until url.length) {
            val ch = url[i]
            if (ch == '/' || ch == '?' || ch == '#') {
                end = i
                break
            }
        }
        return url.substring(start, end).trim().lowercase(Locale.ROOT).takeIf { it.isNotEmpty() }
    }

    private fun isSameOriginPost(headers: Map<String, String>, hostHeader: String): Boolean {
        val secFetchSite = headers["sec-fetch-site"]?.trim()?.lowercase(Locale.ROOT)
        if (!secFetchSite.isNullOrEmpty() && secFetchSite != "same-origin" && secFetchSite != "none") {
            return false
        }
        val expectedAuthority = hostHeader.trim().lowercase(Locale.ROOT)
        val origin = headers["origin"]?.trim()?.lowercase(Locale.ROOT)
        if (!origin.isNullOrEmpty()) {
            if (origin == "null") return false
            val auth = extractAuthorityFromUrl(origin) ?: return false
            return auth == expectedAuthority
        }
        val referer = headers["referer"]?.trim()?.lowercase(Locale.ROOT)
        if (!referer.isNullOrEmpty()) {
            val auth = extractAuthorityFromUrl(referer) ?: return false
            return auth == expectedAuthority
        }
        return true
    }

    private fun servePortalHtml(output: OutputStream, headOnly: Boolean = false) {
        val htmlBytes = try {
            context.assets.open("wifi-portal.html").use { it.readBytes() }
        } catch (e: IOException) {
            Log.e(TAG, "Failed to read wifi-portal.html asset", e)
            sendJson(output, 500, "Internal Server Error", """{"ok":false,"error":"Missing portal asset"}""")
            return
        }
        sendResponse(output, 200, "OK", "text/html; charset=utf-8", htmlBytes, headOnly = headOnly)
    }

    private fun servePublicAsset(output: OutputStream, relPath: String, headOnly: Boolean = false) {
        val cleanPath = relPath.trimStart('/')
        if (cleanPath.isEmpty() || cleanPath.contains("..") || cleanPath.contains('\\')) {
            sendJson(output, 403, "Forbidden", """{"ok":false,"error":"Invalid asset path"}""")
            return
        }

        val assetPath = "public/$cleanPath"
        val assetBytes = try {
            context.assets.open(assetPath).use { it.readBytes() }
        } catch (_: IOException) {
            sendJson(output, 404, "Not Found", """{"ok":false,"error":"Asset not found"}""", headOnly)
            return
        }

        val cacheHeader = when {
            cleanPath == "index.html" -> "no-store"
            cleanPath.startsWith("assets/") -> "public, max-age=31536000, immutable"
            else -> "public, max-age=3600"
        }
        sendResponse(output, 200, "OK", guessContentType(cleanPath), assetBytes, cacheHeader, headOnly)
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

    private fun serveBookFile(
        output: OutputStream,
        query: String,
        headers: Map<String, String>,
        headOnly: Boolean = false
    ) {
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
                if (!headOnly) {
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

            if (!headOnly) {
                val buffer = ByteArray(STREAM_BUFFER_SIZE)
                FileInputStream(targetFile).use { fis ->
                    while (true) {
                        val read = fis.read(buffer)
                        if (read == -1) break
                        output.write(buffer, 0, read)
                    }
                }
            }
            output.flush()
            touchActivity()
        } catch (e: IOException) {
            Log.w(TAG, "Error streaming book file: ${e.message}")
        }
    }

    private fun detectFormatFromName(name: String): String {
        val lower = name.lowercase(Locale.ROOT)
        return when {
            lower.endsWith(".epub") -> "epub"
            lower.endsWith(".pdf") -> "pdf"
            lower.endsWith(".mobi") -> "mobi"
            lower.endsWith(".azw3") || lower.endsWith(".azw") -> "azw3"
            lower.endsWith(".fb2") || lower.endsWith(".fbz") || lower.endsWith(".fb2.zip") -> "fb2"
            lower.endsWith(".cbz") -> "cbz"
            lower.endsWith(".txt") -> "txt"
            else -> "epub"
        }
    }

    private fun cleanTitleFromFileName(name: String): String {
        val base = name.substringAfterLast('/').substringAfterLast('\\').trim()
        val lower = base.lowercase(Locale.ROOT)
        val stripped = when {
            lower.endsWith(".fb2.zip") -> base.dropLast(8)
            else -> {
                val dot = base.lastIndexOf('.')
                if (dot > 0) base.substring(0, dot) else base
            }
        }
        return stripped.trim().ifEmpty { base.ifEmpty { "未命名书籍" } }
    }

    private fun safeDeleteInsideBooksDir(nativePath: String?) {
        if (nativePath.isNullOrBlank()) return
        try {
            val booksCanonical = booksDir.canonicalPath
            val f = File(nativePath)
            val targetCanonical = f.canonicalPath
            if (targetCanonical.startsWith(booksCanonical + File.separator) && f.exists() && f.isFile) {
                f.delete()
            }
        } catch (_: Exception) {
        }
    }

    private fun serveSyncState(output: OutputStream, headOnly: Boolean = false) {
        val mergedBytes = synchronized(syncLock) {
            val root = try {
                if (syncStateFile.exists() && syncStateFile.isFile) {
                    val text = String(syncStateFile.readBytes(), StandardCharsets.UTF_8).trim()
                    if (text.isNotEmpty()) JSONObject(text) else JSONObject().put("version", 2)
                } else {
                    JSONObject().put("version", 2)
                }
            } catch (_: Exception) {
                JSONObject().put("version", 2)
            }

            val booksArr = root.optJSONArray("books") ?: org.json.JSONArray().also { root.put("books", it) }
            val deletedBookIds = HashSet<String>()
            val delArr = root.optJSONArray("deletedBookIds")
            if (delArr != null) {
                for (i in 0 until delArr.length()) {
                    val did = delArr.optString(i, "").trim()
                    if (did.isNotEmpty()) deletedBookIds.add(did)
                }
            }

            val idToIndex = HashMap<String, Int>()
            val pathToIndex = HashMap<String, Int>()
            val hashToIndex = HashMap<String, Int>()
            for (i in 0 until booksArr.length()) {
                val b = booksArr.optJSONObject(i) ?: continue
                val bid = b.optString("id", "").trim()
                val bp = b.optString("nativePath", "").trim()
                val bh = b.optString("contentHash", "").trim()
                if (bid.isNotEmpty()) idToIndex[bid] = i
                if (bp.isNotEmpty()) pathToIndex[bp] = i
                if (bh.isNotEmpty()) hashToIndex[bh] = i
            }

            val pendingItems = LanServerController.listValidPendingUploads(context)
            for (p in pendingItems) {
                val pPath = p.optString("nativePath", "").trim()
                val pName = p.optString("fileName", "").trim()
                if (pPath.isEmpty() || pName.isEmpty()) continue
                val pSize = p.optLong("fileSize", 0L)
                val pUploadedAt = p.optLong("uploadedAt", System.currentTimeMillis())
                val pBookId = p.optString("bookId", "").trim()
                    .ifEmpty { "book_pending_${pUploadedAt}_${(pPath.hashCode() and 0xFFFF).toString(16)}" }
                val pHash = p.optString("contentHash", "").trim()
                val pFormat = p.optString("format", "").trim().ifEmpty { detectFormatFromName(pName) }

                if (pBookId in deletedBookIds) continue

                val matchedIdx = idToIndex[pBookId]
                    ?: pathToIndex[pPath]
                    ?: (if (pHash.isNotEmpty()) hashToIndex[pHash] else null)

                if (matchedIdx != null) {
                    val existing = booksArr.optJSONObject(matchedIdx) ?: continue
                    val isRemoved = existing.optBoolean("isRemoved", false)
                    if (!isRemoved) {
                        continue
                    }
                    // Soft-removed book re-uploaded: restore provisionally with historical notes intact
                    existing.put("isRemoved", false)
                    existing.remove("removedAt")
                    existing.put("fileKept", false)
                    existing.put("nativePath", pPath)
                    existing.put("fileName", pName)
                    existing.put("fileSize", pSize)
                    existing.put("provisional", true)
                    existing.put("lastReadAt", maxOf(existing.optLong("lastReadAt", 0L), pUploadedAt))
                    if (pHash.isNotEmpty() && existing.optString("contentHash", "").isEmpty()) {
                        existing.put("contentHash", pHash)
                    }
                } else {
                    val isCbz = pFormat == "cbz"
                    val shelfIds = org.json.JSONArray().apply {
                        put(
                            when {
                                pFormat == "pdf" -> "pdf"
                                isCbz -> "manga"
                                else -> "reading"
                            }
                        )
                    }
                    val provisional = JSONObject().apply {
                        put("id", pBookId)
                        put("title", cleanTitleFromFileName(pName))
                        put("author", "未知作者")
                        put("format", pFormat)
                        put("fileSize", pSize)
                        put("nativePath", pPath)
                        put("fileName", pName)
                        put("shelfIds", shelfIds)
                        put("addedAt", pUploadedAt)
                        put("lastReadAt", pUploadedAt)
                        put("progress", 0)
                        put("notesCount", 0)
                        put("readingSeconds", 0)
                        put("isFinished", false)
                        put("isMangaMode", isCbz)
                        put("mangaRtl", isCbz)
                        put("mangaBleed", isCbz)
                        put("provisional", true)
                        if (pHash.isNotEmpty()) put("contentHash", pHash)
                    }
                    val newIdx = booksArr.length()
                    booksArr.put(provisional)
                    idToIndex[pBookId] = newIdx
                    pathToIndex[pPath] = newIdx
                    if (pHash.isNotEmpty()) hashToIndex[pHash] = newIdx
                }
            }

            root.toString().toByteArray(StandardCharsets.UTF_8)
        }
        sendResponse(output, 200, "OK", "application/json; charset=utf-8", mergedBytes, headOnly = headOnly)
    }

    private fun handleSyncCover(
        input: BufferedInputStream,
        output: OutputStream,
        headers: Map<String, String>,
        socket: Socket
    ) {
        val mediaType = headers["content-type"]?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT) ?: ""
        if (mediaType != "application/json") {
            drainSmallRequestBody(input, headers, socket)
            sendJson(output, 415, "Unsupported Media Type", """{"ok":false,"error":"Content-Type must be application/json"}""")
            return
        }
        val contentLength = headers["content-length"]?.toLongOrNull()
        if (contentLength == null || contentLength < 10L || contentLength > 512L * 1024L) {
            drainSmallRequestBody(input, headers, socket)
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Invalid cover payload size"}""")
            return
        }

        val baos = ByteArrayOutputStream(minOf(contentLength.toInt(), 65536))
        val buf = ByteArray(8192)
        var remaining = contentLength
        while (remaining > 0L) {
            val n = input.read(buf, 0, minOf(buf.size.toLong(), remaining).toInt())
            if (n == -1) break
            baos.write(buf, 0, n)
            remaining -= n
        }

        val reqObj = try {
            JSONObject(String(baos.toByteArray(), StandardCharsets.UTF_8))
        } catch (_: Exception) {
            null
        }
        val bookId = reqObj?.optString("bookId", "")?.trim().orEmpty()
        val coverDataUrl = reqObj?.optString("coverDataUrl", "")?.trim().orEmpty()
        if (bookId.isEmpty() || bookId.length > 128 ||
            !coverDataUrl.startsWith("data:image/") || coverDataUrl.length > 350_000
        ) {
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Invalid bookId or coverDataUrl"}""")
            return
        }

        synchronized(syncLock) {
            val coversObj = try {
                if (syncCoversFile.exists() && syncCoversFile.isFile) {
                    val txt = String(syncCoversFile.readBytes(), StandardCharsets.UTF_8).trim()
                    if (txt.isNotEmpty()) JSONObject(txt) else JSONObject()
                } else {
                    JSONObject()
                }
            } catch (_: Exception) {
                JSONObject()
            }
            coversObj.put(bookId, coverDataUrl)
            syncCoversFile.parentFile?.mkdirs()
            writeBytesAtomically(syncCoversFile, coversObj.toString().toByteArray(StandardCharsets.UTF_8))
        }
        sendJson(output, 200, "OK", """{"ok":true}""")
    }

    private fun serveSyncCovers(
        output: OutputStream,
        query: String,
        headers: Map<String, String>,
        headOnly: Boolean = false
    ) {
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
        if (!headOnly) {
            output.write(payload)
        }
        output.flush()
    }

    private fun drainSmallRequestBody(
        input: BufferedInputStream,
        headers: Map<String, String>,
        socket: Socket
    ) {
        val len = headers["content-length"]?.toLongOrNull() ?: return
        if (len <= 0L) return
        val toDrain = minOf(len, 65536L)
        try {
            socket.soTimeout = 500
            val buf = ByteArray(4096)
            var remaining = toDrain
            while (remaining > 0L) {
                val n = input.read(buf, 0, minOf(buf.size.toLong(), remaining).toInt())
                if (n <= 0) break
                remaining -= n
            }
        } catch (_: Exception) {
            // Best-effort drain only
        }
    }

    private fun handleSyncPush(
        input: BufferedInputStream,
        output: OutputStream,
        headers: Map<String, String>,
        socket: Socket
    ) {
        val mediaType = headers["content-type"]?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT) ?: ""
        if (mediaType != "application/json") {
            drainSmallRequestBody(input, headers, socket)
            sendJson(output, 415, "Unsupported Media Type", """{"ok":false,"error":"Content-Type must be application/json"}""")
            return
        }
        val contentLength = headers["content-length"]?.toLongOrNull()
        if (contentLength == null || contentLength < 10L || contentLength > MAX_SYNC_BODY_BYTES) {
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Invalid sync payload size"}""")
            return
        }

        if (headers["expect"]?.equals("100-continue", ignoreCase = true) == true) {
            output.write("HTTP/1.1 100 Continue\r\n\r\n".toByteArray(StandardCharsets.US_ASCII))
            output.flush()
        }

        val bodyBaos = ByteArrayOutputStream(minOf(contentLength.toInt(), 65536))
        val chunkBuf = ByteArray(8192)
        var remaining = contentLength
        try {
            while (remaining > 0L) {
                val toRead = minOf(chunkBuf.size.toLong(), remaining).toInt()
                val read = input.read(chunkBuf, 0, toRead)
                if (read == -1) {
                    throw EOFException("Unexpected EOF reading sync payload ($remaining bytes remaining)")
                }
                bodyBaos.write(chunkBuf, 0, read)
                remaining -= read
            }
        } catch (_: SocketTimeoutException) {
            sendJson(output, 408, "Request Timeout", """{"ok":false,"error":"Request body timeout"}""")
            return
        }
        val bodyBytes = bodyBaos.toByteArray()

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

        val optionalArraysValid = listOf("shelves", "annotations", "readingLogs", "deletedBookIds", "deletedAnnotationIds").all { key ->
            !parsed.has(key) || parsed.isNull(key) || parsed.optJSONArray(key) != null
        }
        if (!optionalArraysValid) {
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Invalid sync collection schema"}""")
            return
        }

        val incomingIds = HashSet<String>(booksArr.length())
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
            incomingIds.add(id)
        }

        val declaredDeletedIds = HashSet<String>()
        val delArr = parsed.optJSONArray("deletedBookIds")
        if (delArr != null) {
            for (i in 0 until delArr.length()) {
                val did = delArr.optString(i, "").trim()
                if (did.isNotEmpty()) declaredDeletedIds.add(did)
            }
        }

        val incomingAnnIds = HashSet<String>()
        val annsArr = parsed.optJSONArray("annotations")
        if (annsArr != null) {
            for (i in 0 until annsArr.length()) {
                val aid = annsArr.optJSONObject(i)?.optString("id", "")?.trim() ?: ""
                if (aid.isNotEmpty()) incomingAnnIds.add(aid)
            }
        }

        val declaredDeletedAnnIds = HashSet<String>()
        val delAnnArr = parsed.optJSONArray("deletedAnnotationIds")
        if (delAnnArr != null) {
            for (i in 0 until delAnnArr.length()) {
                val did = delAnnArr.optString(i, "").trim()
                if (did.isNotEmpty()) declaredDeletedAnnIds.add(did)
            }
        }

        val effectiveIncomingBookIds = incomingIds.filterTo(HashSet()) { it !in declaredDeletedIds }
        val effectiveIncomingAnnIds = incomingAnnIds.filterTo(HashSet()) { it !in declaredDeletedAnnIds }

        val encoded = jsonText.toByteArray(StandardCharsets.UTF_8)
        val wipeBlocked = synchronized(syncLock) {
            val prevDeletedBookIds = HashSet<String>()
            val existingBookIds = HashSet<String>()
            val prevDeletedAnnIds = HashSet<String>()
            val existingAnnIds = HashSet<String>()

            if (syncStateFile.exists() && syncStateFile.isFile) {
                try {
                    val prevObj = org.json.JSONObject(String(syncStateFile.readBytes(), StandardCharsets.UTF_8))
                    val prevDelBookArr = prevObj.optJSONArray("deletedBookIds")
                    if (prevDelBookArr != null) {
                        for (i in 0 until prevDelBookArr.length()) {
                            val did = prevDelBookArr.optString(i, "").trim()
                            if (did.isNotEmpty()) prevDeletedBookIds.add(did)
                        }
                    }
                    val prevArr = prevObj.optJSONArray("books")
                    if (prevArr != null) {
                        for (i in 0 until prevArr.length()) {
                            val pid = prevArr.optJSONObject(i)?.optString("id", "")?.trim() ?: ""
                            if (pid.isNotEmpty() && pid !in prevDeletedBookIds) {
                                existingBookIds.add(pid)
                            }
                        }
                    }
                    val prevDelAnnArr = prevObj.optJSONArray("deletedAnnotationIds")
                    if (prevDelAnnArr != null) {
                        for (i in 0 until prevDelAnnArr.length()) {
                            val did = prevDelAnnArr.optString(i, "").trim()
                            if (did.isNotEmpty()) prevDeletedAnnIds.add(did)
                        }
                    }
                    val prevAnnArr = prevObj.optJSONArray("annotations")
                    if (prevAnnArr != null) {
                        for (i in 0 until prevAnnArr.length()) {
                            val aid = prevAnnArr.optJSONObject(i)?.optString("id", "")?.trim() ?: ""
                            if (aid.isNotEmpty() && aid !in prevDeletedAnnIds) {
                                existingAnnIds.add(aid)
                            }
                        }
                    }
                } catch (_: Exception) {
                    // ignore unreadable existing snapshot
                }
            }

            val prevPending = LanServerController.listValidPendingUploads(context)
            for (p in prevPending) {
                val pBid = p.optString("bookId", "").trim()
                if (pBid.isNotEmpty() && pBid !in prevDeletedBookIds) {
                    existingBookIds.add(pBid)
                }
            }

            val newlyDeletedBooks = declaredDeletedIds.count { it in existingBookIds && it !in prevDeletedBookIds }
            val missingExistingBooks = existingBookIds.count { it !in effectiveIncomingBookIds }
            val suspiciousBookDrop =
                (existingBookIds.isNotEmpty() && effectiveIncomingBookIds.isEmpty()) ||
                    (existingBookIds.size >= 5 &&
                        (effectiveIncomingBookIds.size * 10 < existingBookIds.size * 3 ||
                            missingExistingBooks >= 5 ||
                            newlyDeletedBooks >= 5))

            val newlyDeletedAnns = declaredDeletedAnnIds.count { it in existingAnnIds && it !in prevDeletedAnnIds }
            val missingExistingAnns = existingAnnIds.count { it !in effectiveIncomingAnnIds }
            val suspiciousAnnDrop =
                existingAnnIds.size >= 10 &&
                    (effectiveIncomingAnnIds.size * 10 < existingAnnIds.size * 5 ||
                        missingExistingAnns >= 10 ||
                        newlyDeletedAnns >= 10)

            if (suspiciousBookDrop || suspiciousAnnDrop) {
                true
            } else {
                syncStateFile.parentFile?.mkdirs()
                writeBytesAtomically(syncIncomingFile, encoded)
                writeBytesAtomically(syncStateFile, encoded)

                // Clean up pending entries & files that were deleted before phone ingested them
                for (did in declaredDeletedIds) {
                    val removedPath = LanServerController.removePendingUploadByBookId(context, did)
                    safeDeleteInsideBooksDir(removedPath)
                }
                for (i in 0 until booksArr.length()) {
                    val b = booksArr.optJSONObject(i) ?: continue
                    if (b.optBoolean("isRemoved", false) && !b.optBoolean("fileKept", false)) {
                        val bid = b.optString("id", "").trim()
                        val bPath = b.optString("nativePath", "").trim()
                        if (bid.isNotEmpty()) {
                            val removedPath = LanServerController.removePendingUploadByBookId(context, bid)
                            safeDeleteInsideBooksDir(removedPath)
                        }
                        if (bPath.isNotEmpty()) {
                            LanServerController.removePendingUpload(context, bPath)
                            safeDeleteInsideBooksDir(bPath)
                        }
                    }
                }
                false
            }
        }
        if (wipeBlocked) {
            sendJson(output, 400, "Bad Request", """{"ok":false,"error":"Refusing suspicious bulk library overwrite"}""")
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

    private fun serveBooksList(output: OutputStream, headOnly: Boolean = false) {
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

        sendJson(output, 200, "OK", sb.toString(), headOnly)
    }

    private fun handleUpload(
        input: BufferedInputStream,
        output: OutputStream,
        query: String,
        headers: Map<String, String>,
        socket: Socket
    ) {
        val mediaType = headers["content-type"]?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT) ?: ""
        if (mediaType.isEmpty() || mediaType in SIMPLE_CORS_CONTENT_TYPES) {
            drainSmallRequestBody(input, headers, socket)
            sendJson(output, 415, "Unsupported Media Type", """{"ok":false,"error":"Unsupported Content-Type"}""")
            return
        }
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
            val uploadedAt = System.currentTimeMillis()
            val format = detectFormatFromName(originalName)
            val contentHash = try {
                LanServerController.computeBookFingerprint(destFile)
            } catch (e: Exception) {
                Log.w(TAG, "Fingerprint failed for $originalName: ${e.message}")
                ""
            }

            var resolvedBookId = ""
            var resolvedPath = destFile.absolutePath
            var isDuplicate = false

            synchronized(syncLock) {
                val deletedBookIds = HashSet<String>()
                var matchedActiveId = ""
                var matchedActivePath = ""
                var matchedRemovedId = ""

                if (contentHash.isNotEmpty() && syncStateFile.exists() && syncStateFile.isFile) {
                    try {
                        val root = JSONObject(String(syncStateFile.readBytes(), StandardCharsets.UTF_8))
                        val delArr = root.optJSONArray("deletedBookIds")
                        if (delArr != null) {
                            for (i in 0 until delArr.length()) {
                                val did = delArr.optString(i, "").trim()
                                if (did.isNotEmpty()) deletedBookIds.add(did)
                            }
                        }
                        val booksArr = root.optJSONArray("books")
                        if (booksArr != null) {
                            for (i in 0 until booksArr.length()) {
                                val b = booksArr.optJSONObject(i) ?: continue
                                val bid = b.optString("id", "").trim()
                                if (bid.isEmpty() || bid in deletedBookIds) continue
                                if (b.optString("contentHash", "") == contentHash) {
                                    if (!b.optBoolean("isRemoved", false)) {
                                        val bp = b.optString("nativePath", "").trim()
                                        if (bp.isNotEmpty() && File(bp).exists()) {
                                            matchedActiveId = bid
                                            matchedActivePath = bp
                                            break
                                        }
                                    } else if (matchedRemovedId.isEmpty()) {
                                        matchedRemovedId = bid
                                    }
                                }
                            }
                        }
                    } catch (_: Exception) {
                    }
                }

                if (matchedActiveId.isEmpty() && contentHash.isNotEmpty()) {
                    val existingPending = LanServerController.findPendingByContentHash(context, contentHash)
                    if (existingPending != null) {
                        val pBid = existingPending.optString("bookId", "").trim()
                        val pPath = existingPending.optString("nativePath", "").trim()
                        if (pBid.isNotEmpty() && pBid !in deletedBookIds && pPath.isNotEmpty() && File(pPath).exists()) {
                            matchedActiveId = pBid
                            matchedActivePath = pPath
                        }
                    }
                }

                if (matchedActiveId.isNotEmpty()) {
                    // Exact active duplicate already on disk — reuse ID & path, drop extra copy
                    resolvedBookId = matchedActiveId
                    resolvedPath = matchedActivePath
                    isDuplicate = true
                    safeDeleteInsideBooksDir(destFile.absolutePath)
                } else {
                    resolvedBookId = matchedRemovedId.ifEmpty {
                        "book_${uploadedAt}_${UUID.randomUUID().toString().substring(0, 5)}"
                    }
                    LanServerController.recordPendingUpload(
                        context = context,
                        fileName = originalName,
                        nativePath = destFile.absolutePath,
                        fileSize = actualSize,
                        uploadedAt = uploadedAt,
                        bookId = resolvedBookId,
                        contentHash = contentHash,
                        format = format
                    )
                }
            }

            if (!isDuplicate) {
                uploadedCounter.incrementAndGet()
                try {
                    onFileUploaded(destFile, originalName, actualSize, resolvedBookId, contentHash)
                } catch (cbError: Exception) {
                    Log.e(TAG, "onFileUploaded callback failed", cbError)
                }
            }

            val json = """{"ok":true,"bookId":"${jsonEscape(resolvedBookId)}","contentHash":"${jsonEscape(contentHash)}","duplicate":$isDuplicate,"fileName":"${jsonEscape(originalName)}","nativePath":"${jsonEscape(resolvedPath)}","fileSize":$actualSize}"""
            sendJson(output, 200, "OK", json)
            touchActivity()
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

    private fun sendJson(
        output: OutputStream,
        statusCode: Int,
        statusText: String,
        jsonBody: String,
        headOnly: Boolean = false,
        extraHeaders: List<String> = emptyList()
    ) {
        sendResponse(
            output,
            statusCode,
            statusText,
            "application/json; charset=utf-8",
            jsonBody.toByteArray(StandardCharsets.UTF_8),
            headOnly = headOnly,
            extraHeaders = extraHeaders
        )
    }

    private fun sendResponse(
        output: OutputStream,
        statusCode: Int,
        statusText: String,
        contentType: String,
        body: ByteArray,
        cacheControl: String = "no-store",
        headOnly: Boolean = false,
        extraHeaders: List<String> = emptyList()
    ) {
        val header = buildString {
            append("HTTP/1.1 ").append(statusCode).append(' ').append(statusText).append("\r\n")
            append("Content-Type: ").append(contentType).append("\r\n")
            append("Content-Length: ").append(body.size).append("\r\n")
            append("Cache-Control: ").append(cacheControl).append("\r\n")
            for (h in extraHeaders) {
                append(h).append("\r\n")
            }
            append("Connection: close\r\n\r\n")
        }
        output.write(header.toByteArray(StandardCharsets.US_ASCII))
        if (!headOnly) {
            output.write(body)
        }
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

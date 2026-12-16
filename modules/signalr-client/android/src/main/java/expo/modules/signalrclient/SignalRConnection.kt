package expo.modules.signalrclient

import android.os.Handler
import android.os.HandlerThread
import android.util.Base64
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.microsoft.signalr.HubConnection
import com.microsoft.signalr.HubConnectionBuilder
import com.microsoft.signalr.HubConnectionState
import com.microsoft.signalr.TransportEnum
import expo.modules.kotlin.sharedobjects.SharedObject
import expo.modules.nativeutil.NativeLogger
import io.reactivex.rxjava3.disposables.Disposable
import okhttp3.Dispatcher
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** 一个 JS 连接对象独占 Hub、事件通道以及重连定时器。 */
class SignalRConnection(
    url: String,
    username: String,
    password: String,
    private val onClose: (SignalRConnection) -> Unit
) : SharedObject() {
    private val worker = HandlerThread("SignalRConnection").apply { start() }
    private val handler = Handler(worker.looper)
    private val closed = AtomicBoolean(false)
    private var retryDelay = 2000L
    private var retryPending = false
    private val retry = Runnable {
        retryPending = false
        startIfDisconnected()
    }

    private val hubUrl = url.trimEnd('/') + "/SyncClipboardHub"
    private val authorization = "Basic " + Base64.encodeToString("$username:$password".toByteArray(), Base64.NO_WRAP)
    @Volatile private var hub: HubConnection? = null
    private var dispatcher: Dispatcher? = null
    private var startup: Disposable? = null

    companion object {
        private const val TAG = "SignalRConnection"
    }

    val state: String
        get() = hub?.connectionState?.name ?: "DISCONNECTED"

    private fun subscribe(connection: HubConnection) {
        connection.on("RemoteProfileChanged", { profileJson: JsonObject ->
            NativeLogger.d(TAG, "RemoteProfileChanged received")
            whenCurrent(connection) {
                emit("onProfileChanged", mapOf(
                    "type" to getJsonString(profileJson, "Type", "Text"),
                    "hash" to getJsonString(profileJson, "Hash", ""),
                    "text" to getJsonString(profileJson, "Text", ""),
                    "hasData" to getJsonBoolean(profileJson, "HasData", false),
                    "dataName" to getJsonStringOrNull(profileJson, "DataName"),
                    "transferDataHash" to getJsonStringOrNull(profileJson, "TransferDataHash"),
                    "size" to getJsonLong(profileJson, "Size", 0L)
                ))
            }
        }, JsonObject::class.java)

        connection.on("RemoteHistoryChanged", { historyJson: JsonObject ->
            NativeLogger.d(TAG, "RemoteHistoryChanged received")
            whenCurrent(connection) {
                val title = historyJson.get("Title") ?: historyJson.get("title")
                val tags = historyJson.get("Tags") ?: historyJson.get("tags")
                if (title != null && !title.isJsonNull && !title.isStringValue()) {
                    NativeLogger.d(TAG, "Ignored invalid history title")
                    return@whenCurrent
                }
                val names = tags?.takeUnless { it.isJsonNull }?.let { value ->
                    if (!value.isJsonArray || value.asJsonArray.any { !it.isStringValue() }) {
                        NativeLogger.d(TAG, "Ignored invalid history tags")
                        return@whenCurrent
                    }
                    value.asJsonArray.map { it.asString }
                }
                emit("onHistoryChanged", mapOf(
                    "title" to title?.takeUnless { it.isJsonNull }?.asString,
                    "tags" to names,
                    "hash" to getJsonString(historyJson, "Hash", ""),
                    "text" to getJsonString(historyJson, "Text", ""),
                    "type" to getJsonString(historyJson, "Type", "Text"),
                    "hasData" to getJsonBoolean(historyJson, "HasData", false),
                    "size" to getJsonLong(historyJson, "Size", 0L),
                    "starred" to getJsonBoolean(historyJson, "Starred", false),
                    "pinned" to getJsonBoolean(historyJson, "Pinned", false),
                    "version" to getJsonInt(historyJson, "Version", 0),
                    "isDeleted" to getJsonBoolean(historyJson, "IsDeleted", false),
                    "createTime" to getJsonStringOrNull(historyJson, "CreateTime"),
                    "lastModified" to getJsonStringOrNull(historyJson, "LastModified"),
                    "lastAccessed" to getJsonStringOrNull(historyJson, "LastAccessed")
                ))
            }
        }, JsonObject::class.java)

        connection.onClosed { error ->
            whenCurrent(connection) {
                NativeLogger.d(TAG, "SignalR connection closed: ${error?.message}")
                scheduleReconnect()
            }
        }
    }

    fun connect() {
        whileOpen { startIfDisconnected() }
    }

    // 每个实例在自己的后台线程串行处理 Hub 的启动、重试和关闭。
    private fun startIfDisconnected() {
        if (closed.get() || retryPending || hub != null) {
            return
        }
        try {
            // 每次握手创建新的 Hub，让 negotiate 和 WebSocket 共用本次的 Cookie。
            val transport = Dispatcher()
            val connection = HubConnectionBuilder.create(hubUrl)
                .withHeader("Authorization", authorization)
                .withTransport(TransportEnum.WEBSOCKETS)
                .setHttpClientBuilderCallback { it.dispatcher(transport) }
                .shouldSkipNegotiate(false)
                .build()
            dispatcher = transport
            hub = connection
            subscribe(connection)
            startup = connection.start().timeout(30, TimeUnit.SECONDS).subscribe({
                whenCurrent(connection) {
                    if (connection.connectionState == HubConnectionState.CONNECTED) {
                        retryDelay = 2000L
                        emit("onStateChanged", mapOf("state" to "CONNECTED"))
                    }
                }
            }, { error ->
                whenCurrent(connection) {
                    NativeLogger.e(TAG, "SignalR connection failed", error)
                    scheduleReconnect()
                }
            })
        } catch (error: Exception) {
            if (!closed.get()) {
                NativeLogger.e(TAG, "Failed to start SignalR", error)
                scheduleReconnect()
            }
        }
    }

    private fun whenCurrent(connection: HubConnection, action: () -> Unit) {
        whileOpen {
            if (hub === connection) {
                action()
            }
        }
    }

    private fun scheduleReconnect() {
        closeHub()
        emit("onStateChanged", mapOf("state" to "DISCONNECTED"))
        retryPending = true
        handler.postDelayed(retry, retryDelay)
        retryDelay = minOf(retryDelay * 2, 10000L)
    }

    private fun whileOpen(action: () -> Unit) {
        if (closed.get()) {
            return
        }
        handler.post {
            if (!closed.get()) {
                action()
            }
        }
    }

    override fun sharedObjectDidRelease() = close()

    fun close() {
        if (!closed.compareAndSet(false, true)) {
            return
        }
        onClose(this)
        handler.post {
            handler.removeCallbacksAndMessages(null)
            closeHub()
            worker.quitSafely()
        }
    }

    private fun closeHub() {
        val connection = hub ?: return
        hub = null
        startup?.dispose()
        startup = null
        val transport = dispatcher
        dispatcher = null
        // SignalR 8 的 close() 在协商中会等待 start()。中止此实例的请求，也覆盖没有完成回调的握手。
        if (connection.connectionState == HubConnectionState.CONNECTING) {
            transport?.executorService?.shutdown()
            transport?.cancelAll()
            return
        }
        try {
            connection.close()
        } catch (error: Exception) {
            NativeLogger.e(TAG, "Error closing SignalR", error)
        }
    }

    private fun JsonElement.isStringValue() = isJsonPrimitive && asJsonPrimitive.isString

    private fun getJsonString(json: JsonObject, key: String, default: String): String {
        val element = json.get(key) ?: json.get(key.replaceFirstChar { it.lowercase() })
        return if (element != null && !element.isJsonNull) element.asString else default
    }

    private fun getJsonStringOrNull(json: JsonObject, key: String): String? {
        val element = json.get(key) ?: json.get(key.replaceFirstChar { it.lowercase() })
        return if (element != null && !element.isJsonNull) element.asString else null
    }

    private fun getJsonBoolean(json: JsonObject, key: String, default: Boolean): Boolean {
        val element = json.get(key) ?: json.get(key.replaceFirstChar { it.lowercase() })
        return if (element != null && !element.isJsonNull) element.asBoolean else default
    }

    private fun getJsonLong(json: JsonObject, key: String, default: Long): Long {
        val element = json.get(key) ?: json.get(key.replaceFirstChar { it.lowercase() })
        return if (element != null && !element.isJsonNull) element.asLong else default
    }

    private fun getJsonInt(json: JsonObject, key: String, default: Int): Int {
        val element = json.get(key) ?: json.get(key.replaceFirstChar { it.lowercase() })
        return if (element != null && !element.isJsonNull) element.asInt else default
    }
}

package expo.modules.nativeutil

import java.net.CookieHandler
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.JavaNetCookieJar
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response

/** 原生附件请求的生命周期。取消既能唤醒阻塞的读写，也能覆盖注册请求前的窗口。 */
internal class AttachmentCalls {
    private val active = ConcurrentHashMap<String, Call>()

    fun cancel(jobId: String) { active[jobId]?.cancel() }

    fun finish(jobId: String) { active.remove(jobId) }

    fun execute(
        jobId: String, url: String, headers: Map<String, String>, method: String,
        body: RequestBody?, cancelFlag: AtomicBoolean
    ): Response {
        val request = Request.Builder().url(url).method(method, body).apply {
            headers.forEach { (name, value) -> header(name, value) }
        }.build()
        val client = createClient(isUpload = body != null)
        val call = client.newCall(request)
        active[jobId] = call
        if (cancelFlag.get()) {
            call.cancel()
        }
        return call.execute()
    }

    fun createClient(isUpload: Boolean): OkHttpClient {
        // 上传只限制单次读写的等待时间，大文件持续传输不受总时长限制。
        val idleTimeoutSeconds = if (isUpload) { 60L } else { 0L }
        // Android 切网可更换代理和解析结果。每次按当前系统设置建立连接。
        return OkHttpClient.Builder()
            .connectTimeout(30, TimeUnit.SECONDS)
            .readTimeout(idleTimeoutSeconds, TimeUnit.SECONDS)
            .writeTimeout(idleTimeoutSeconds, TimeUnit.SECONDS)
            .followSslRedirects(false)
            .followRedirects(!isUpload)
            .connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS))
            .apply { CookieHandler.getDefault()?.let { cookieJar(JavaNetCookieJar(it)) } }
            .build()
    }
}

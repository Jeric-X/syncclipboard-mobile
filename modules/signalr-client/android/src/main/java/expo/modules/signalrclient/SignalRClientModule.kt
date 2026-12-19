package expo.modules.signalrclient

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.nativeutil.NativeLogger
import io.reactivex.rxjava3.plugins.RxJavaPlugins
import java.util.concurrent.ConcurrentHashMap

class SignalRClientModule : Module() {
    private val connections = ConcurrentHashMap.newKeySet<SignalRConnection>()

    companion object {
        private const val TAG = "SignalRClientModule"
    }

    override fun definition() = ModuleDefinition {
        Name("SignalRClientModule")

        OnCreate {
            // SignalR Java 客户端在连接失败时（transport 尚未初始化）会触发 NPE，
            // 该异常由 RxJava 作为 undeliverable exception 在 OkHttp 线程上抛出导致崩溃。
            // 设置全局错误处理器捕获此类异常，记录日志而不崩溃。
            if (RxJavaPlugins.getErrorHandler() == null) {
                RxJavaPlugins.setErrorHandler { e ->
                    NativeLogger.e(TAG, "RxJava undeliverable exception (SignalR bug workaround)", e)
                }
            }
        }

        Class("Connection", SignalRConnection::class) {
            Constructor { url: String, username: String, password: String ->
                SignalRConnection(url, username, password) { connections.remove(it) }
                    .also { connections.add(it) }
            }

            Events("onProfileChanged", "onHistoryChanged", "onStateChanged")
            Function("connect") { connection: SignalRConnection -> connection.connect() }
            Function("getState") { connection: SignalRConnection -> connection.state }
        }

        OnDestroy {
            connections.forEach { it.close() }
        }
    }
}

package expo.modules.nativetimer

import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.atomic.AtomicInteger

class NativeTimerModule : Module() {
    private val nextId = AtomicInteger()

    // 每条消息只投递一次。即使取消与投递同时发生，也不会在原生侧重新入队。
    private val handler = Handler(Looper.getMainLooper()) { message ->
        sendEvent("onTick", mapOf("id" to message.what))
        true
    }

    override fun definition() = ModuleDefinition {
        Name("NativeTimerModule")
        Events("onTick")

        Function("scheduleOnce") { delayMs: Int ->
            val id = nextId.incrementAndGet()
            check(handler.sendEmptyMessageDelayed(id, delayMs.toLong())) {
                "Failed to schedule native timer"
            }
            id
        }

        Function("cancel") { id: Int ->
            handler.removeMessages(id)
        }

        OnDestroy {
            handler.removeCallbacksAndMessages(null)
        }
    }
}

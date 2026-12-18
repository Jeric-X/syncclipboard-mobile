package expo.modules.nativeutil

import android.app.Activity
import com.facebook.react.ReactHost
import com.facebook.react.bridge.ReactContext
import com.facebook.react.modules.core.DefaultHardwareBackBtnHandler
import java.lang.ref.WeakReference

/** 参考 react/react-native#54122，多个前台窗口共用宿主时，只在最后一个暂停时通知 RN。 */
class MultiActivityReactHost(private val host: ReactHost) : ReactHost by host {
    private val active = ResumedActivities<Activity>(Activity::hasWindowFocus, host::onHostPause, ::resume)

    override fun onHostResume(activity: Activity?, defaultBackButtonImpl: DefaultHardwareBackBtnHandler?) {
        if (activity == null) {
            host.onHostResume(null, defaultBackButtonImpl)
            return
        }
        active.resume(activity, defaultBackButtonImpl)
    }

    override fun onHostResume(activity: Activity?) =
        onHostResume(activity, activity as? DefaultHardwareBackBtnHandler)

    override fun onHostPause(activity: Activity?) {
        if (activity == null) {
            onHostPause()
        } else {
            active.leave(activity)
        }
    }

    override fun onWindowFocusChange(hasFocus: Boolean) {
        if (hasFocus) {
            active.focus()
        }
        host.onWindowFocusChange(hasFocus)
    }

    override fun onHostPause() {
        active.clear()
        host.onHostPause()
    }

    override fun onHostDestroy() {
        active.clear()
        host.onHostDestroy()
    }

    // RN 0.88 已在前台时只切换 ReactHost，选择器仍会向旧窗口请求结果。
    // 只同步弱引用，避免重放 onHostResume。升级时核对 consumer-rules.pro。
    private fun resume(activity: Activity, back: DefaultHardwareBackBtnHandler?, switching: Boolean) {
        host.onHostResume(activity, back)
        if (!switching) {
            return
        }
        val context = host.currentReactContext ?: return
        if (context.currentActivity === activity) {
            return
        }
        try {
            val field = ReactContext::class.java.getDeclaredField("mCurrentActivity")
            field.isAccessible = true
            field.set(context, WeakReference(activity))
        } catch (error: Exception) {
            NativeLogger.e("MultiActivityReactHost", "Failed to update ReactContext activity", error)
        }
    }
}

/** 主线程上按恢复顺序登记窗口。仅在窗口重叠时按焦点交接，沿用 RN 原有返回键处理器。 */
internal class ResumedActivities<T : Any>(
    private val hasFocus: (T) -> Boolean,
    private val pauseHost: (T) -> Unit,
    private val resumeHost: (T, DefaultHardwareBackBtnHandler?, Boolean) -> Unit
) {
    private val windows = linkedMapOf<T, DefaultHardwareBackBtnHandler?>()
    private var current: T? = null

    fun resume(activity: T, back: DefaultHardwareBackBtnHandler?) {
        windows.remove(activity)
        windows[activity] = back
        focus(activity)
    }

    fun focus(resumed: T? = null) {
        val focused = if (windows.size > 1) { windows.keys.firstOrNull(hasFocus) } else { null }
        val next = focused ?: windows.keys.lastOrNull() ?: return
        val previous = current
        if (next !== previous || next === resumed) {
            current = next
            resumeHost(next, windows[next], previous != null && next !== previous)
        }
    }

    fun leave(activity: T) {
        windows.remove(activity)
        if (current !== activity) {
            return
        }
        if (windows.isEmpty()) {
            current = null
            pauseHost(activity)
        } else {
            focus()
        }
    }

    fun clear() {
        current = null
        windows.clear()
    }
}

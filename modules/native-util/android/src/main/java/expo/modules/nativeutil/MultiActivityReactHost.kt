package expo.modules.nativeutil

import android.app.Activity
import com.facebook.react.ReactHost
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import com.facebook.react.modules.core.DefaultHardwareBackBtnHandler
import java.lang.ref.WeakReference

/**
 * 主界面和透明分享窗口共用 ReactHost。参考 react/react-native#54122，
 * 只在最后一个窗口暂停时暂停宿主，Activity 自身的生命周期仍交给 Expo 处理。
 */
class MultiActivityReactHost(private val host: ReactHost) : ReactHost by host {
    private val active = ResumedActivities<Activity>(::resume, host::onHostPause) { it.hasWindowFocus() }

    private fun resume(activity: Activity, handler: DefaultHardwareBackBtnHandler?) {
        host.onHostResume(activity, handler)
        // RN 0.88 在已恢复时只切换宿主和返回键，ReactContext 可能仍指向旧窗口。
        val context = host.currentReactContext ?: return
        if (context.lifecycleState == LifecycleState.RESUMED && context.currentActivity !== activity) {
            // 重放 onHostResume 会重复注册监听器并向 JS 发送 active。RN 没有单独的
            // setter，升级时需同步核对字段和 consumer-rules.pro。
            try {
                val field = ReactContext::class.java.getDeclaredField("mCurrentActivity")
                field.isAccessible = true
                field.set(context, WeakReference(activity))
            } catch (error: Exception) {
                NativeLogger.e("MultiActivityReactHost", "Failed to update ReactContext activity", error)
            }
        }
    }

    override fun onHostResume(activity: Activity?, defaultBackButtonImpl: DefaultHardwareBackBtnHandler?) {
        if (activity == null) {
            host.onHostResume(null, defaultBackButtonImpl)
            return
        }
        active.resume(activity, defaultBackButtonImpl)
    }

    override fun onHostResume(activity: Activity?) {
        onHostResume(activity, activity as? DefaultHardwareBackBtnHandler)
    }

    override fun onWindowFocusChange(hasFocus: Boolean) {
        if (hasFocus) {
            active.focus()
        }
        host.onWindowFocusChange(hasFocus)
    }

    override fun onHostPause(activity: Activity?) {
        if (activity == null) {
            onHostPause()
            return
        }
        active.leave(activity)
    }

    override fun onHostDestroy(activity: Activity?) {
        if (activity != null) {
            active.leave(activity)
        }
        host.onHostDestroy(activity)
    }

    override fun onHostPause() {
        active.clear()
        host.onHostPause()
    }

    override fun onHostDestroy() {
        active.clear()
        host.onHostDestroy()
    }
}

/** 在主线程按恢复顺序保存仍活跃的窗口和各自的返回键处理器。 */
internal class ResumedActivities<T : Any>(
    private val resumeHost: (T, DefaultHardwareBackBtnHandler?) -> Unit,
    private val pauseHost: (T) -> Unit,
    private val hasFocus: (T) -> Boolean
) {
    private val windows = linkedMapOf<T, DefaultHardwareBackBtnHandler?>()

    fun resume(activity: T, handler: DefaultHardwareBackBtnHandler?) {
        windows.remove(activity)
        windows[activity] = handler
        val focused = windows.keys.firstOrNull(hasFocus)
        if (focused != null && focused !== activity) {
            select(focused)
        } else {
            resumeHost(activity, handler)
        }
    }

    // 分屏切换焦点时，两边可能一直处于 resumed，没有新的 onHostResume。
    fun focus() {
        if (windows.size < 2) {
            return
        }
        val focused = windows.keys.firstOrNull(hasFocus) ?: return
        if (windows.keys.last() !== focused) {
            select(focused)
        }
    }

    private fun select(activity: T) {
        val handler = windows.remove(activity)
        windows[activity] = handler
        resumeHost(activity, handler)
    }

    fun leave(activity: T) {
        val current = windows.keys.lastOrNull()
        windows.remove(activity)
        if (current !== activity) {
            return
        }
        val previous = windows.entries.lastOrNull()
        if (previous == null) {
            pauseHost(activity)
        } else {
            resumeHost(previous.key, previous.value)
        }
    }

    fun clear() = windows.clear()
}

package expo.modules.nativeutil

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import expo.modules.kotlin.Promise

/** 系统设置和 Expo Sharing 的兼容处理。 */
internal object SystemActions {
    /**
     * 重置 expo-sharing 的 pendingPromise 状态。
     * 用于解决 expo-sharing 的 bug：当分享对话框被取消或 Activity 重建时，
     * pendingPromise 不会被清除，导致后续分享请求被拒绝。
     * 会先 reject 旧的 Promise，避免资源泄露。
     *
     * 注意：此方法基于反射访问 expo-sharing 的私有字段 pendingPromise，
     * 升级 expo-sharing 版本可能导致字段名变更或结构变化，从而使此方法失效。
     * 如遇失效，需检查 expo-sharing 源码并更新反射逻辑。
     */
    fun resetSharingState(getModule: () -> Any?): Boolean {
        try {
            val sharingModule = getModule()
            if (sharingModule == null) {
                NativeLogger.w("NativeUtilModule", "ExpoSharing module not found")
                return false
            }

            // 通过反射获取 pendingPromise 字段
            val sharingModuleClass = sharingModule::class.java
            val pendingPromiseField = sharingModuleClass.getDeclaredField("pendingPromise")
            pendingPromiseField.isAccessible = true

            // 先 reject 旧的 Promise，避免永远 pending
            val oldPromise = pendingPromiseField.get(sharingModule) as? Promise
            if (oldPromise != null) {
                oldPromise.reject("SHARE_CANCELLED", "Share was interrupted", null)
                NativeLogger.d("NativeUtilModule", "Rejected old pending Promise")
            }

            // 再清除状态
            pendingPromiseField.set(sharingModule, null)
            NativeLogger.d("NativeUtilModule", "ExpoSharing pendingPromise reset to null")
            return true
        } catch (e: Exception) {
            NativeLogger.e("NativeUtilModule", "Failed to reset ExpoSharing state", e)
            return false
        }
    }

    fun isIgnoringBatteryOptimizations(context: Context?): Boolean {
        context ?: return false
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
            ?: return false
        return pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    fun requestIgnoreBatteryOptimizations(context: Context?): Boolean {
        context ?: return false
        val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
            data = Uri.parse("package:${context.packageName}")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return try {
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    fun setExcludeFromRecents(activity: Activity?, exclude: Boolean): Boolean {
        activity ?: return false
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            val am = activity.getSystemService(Context.ACTIVITY_SERVICE) as? android.app.ActivityManager
                ?: return false
            am.appTasks.firstOrNull()?.setExcludeFromRecents(exclude)
            true
        } else {
            false
        }
    }

    // 通过 Context 定位旧库，不依赖用户编号、包名或硬编码沙盒路径。
    fun legacyHistoryDatabasePath(context: Context?): String? {
        context ?: throw IllegalStateException("React context unavailable")
        val database = context.getDatabasePath("RKStorage")
        return if (database.exists()) Uri.fromFile(database).toString() else null
    }
}

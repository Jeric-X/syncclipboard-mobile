package expo.modules.shortcut

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.drawable.Icon
import android.os.Build
import android.service.quicksettings.TileService
import android.view.View
import androidx.core.content.res.ResourcesCompat
import com.facebook.react.ReactRootView
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ShortcutModule : Module() {
    private data class ShortcutColors(val background: String, val foreground: String)

    companion object {
        private const val APP_PACKAGE = "com.jericx.syncclipboardmobile"
        private const val DOWNLOAD_SHORTCUT_ID = "shortcut_download"
        private const val DOWNLOAD_DIRECTION = "download"
        private const val DOWNLOAD_ICON_RES = "ic_tile_download"

        private const val UPLOAD_SHORTCUT_ID = "shortcut_upload"
        private const val UPLOAD_DIRECTION = "upload"
        private const val UPLOAD_ICON_RES = "ic_tile_upload"

        private const val QUICK_ACTION_ACTIVITY = "com.jericx.syncclipboardmobile.quickaction.QuickActionActivity"

        private fun getAppString(context: Context, name: String): String {
            val resId = context.resources.getIdentifier(name, "string", APP_PACKAGE)
            return if (resId != 0) context.getString(resId) else name
        }
    }

    override fun definition() = ModuleDefinition {
        Name("ShortcutModule")
        Events("onTileLongPress")

        OnNewIntent { intent ->
            if (intent.action == TileService.ACTION_QS_TILE_PREFERENCES) {
                sendEvent("onTileLongPress")
            }
        }

        // 多个 Activity 共用 ReactHost，当前前台窗口可能已切回主应用。
        AsyncFunction("finishQuickAction") { rootTag: Int ->
            val root = appContext.findView<View>(rootTag) as? ReactRootView ?: return@AsyncFunction
            if (root.getJSModuleName() != "quickAction") {
                return@AsyncFunction
            }
            val activity = root.context as? Activity ?: return@AsyncFunction
            if (!activity.isFinishing && !activity.isDestroyed) {
                activity.finish()
            }
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("requestPinDownloadShortcut") { primary: String, onPrimary: String, promise: Promise ->
            val reactContext = appContext.reactContext ?: run {
                promise.reject(ReactContextMissingError())
                return@AsyncFunction
            }
            val label = getAppString(reactContext, "shortcut_download_label")
            requestPinShortcutInternal(DOWNLOAD_SHORTCUT_ID, label, DOWNLOAD_DIRECTION, DOWNLOAD_ICON_RES, ShortcutColors(primary, onPrimary), promise)
        }

        AsyncFunction("requestPinUploadShortcut") { primary: String, onPrimary: String, promise: Promise ->
            val reactContext = appContext.reactContext ?: run {
                promise.reject(ReactContextMissingError())
                return@AsyncFunction
            }
            val label = getAppString(reactContext, "shortcut_upload_label")
            requestPinShortcutInternal(UPLOAD_SHORTCUT_ID, label, UPLOAD_DIRECTION, UPLOAD_ICON_RES, ShortcutColors(primary, onPrimary), promise)
        }

        AsyncFunction("setDynamicShortcuts") { primary: String, onPrimary: String ->
            val reactContext = appContext.reactContext ?: return@AsyncFunction false
            val shortcutManager = reactContext.getSystemService(ShortcutManager::class.java)
                ?: return@AsyncFunction false

            val colors = ShortcutColors(primary, onPrimary)
            val downloadLabel = getAppString(reactContext, "shortcut_download_label")
            val uploadLabel = getAppString(reactContext, "shortcut_upload_label")
            val downloadShortcut = createShortcutInfo(reactContext, DOWNLOAD_SHORTCUT_ID, downloadLabel, DOWNLOAD_DIRECTION, DOWNLOAD_ICON_RES, colors)
            val uploadShortcut = createShortcutInfo(reactContext, UPLOAD_SHORTCUT_ID, uploadLabel, UPLOAD_DIRECTION, UPLOAD_ICON_RES, colors)

            // 复用相同的 ID，系统会一并更新已固定的快捷方式。
            shortcutManager.setDynamicShortcuts(listOf(uploadShortcut, downloadShortcut))
        }
    }

    private fun requestPinShortcutInternal(
        shortcutId: String,
        label: String,
        direction: String,
        iconResName: String,
        colors: ShortcutColors,
        promise: Promise
    ) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                promise.reject(UnsupportedError("Pinned shortcuts require Android 8.0 (API 26) or higher"))
                return
            }

            val reactContext = appContext.reactContext ?: run {
                promise.reject(ReactContextMissingError())
                return
            }

            val shortcutManager = reactContext.getSystemService(ShortcutManager::class.java)
            if (shortcutManager == null || !shortcutManager.isRequestPinShortcutSupported) {
                promise.reject(UnsupportedError("The current launcher does not support pinned shortcuts"))
                return
            }

            val shortcutInfo = createShortcutInfo(reactContext, shortcutId, label, direction, iconResName, colors)
            shortcutManager.requestPinShortcut(shortcutInfo, null)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject(CodedException("${e.javaClass.simpleName}: ${e.message}"))
        }
    }

    private fun createShortcutInfo(
        reactContext: android.content.Context,
        shortcutId: String,
        label: String,
        direction: String,
        iconResName: String,
        colors: ShortcutColors
    ): ShortcutInfo {
        val launchIntent = Intent(Intent.ACTION_MAIN).apply {
            component = ComponentName(reactContext, QUICK_ACTION_ACTIVITY)
            putExtra("direction", direction)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP)
            addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }

        val icon = buildIcon(reactContext, iconResName, colors)

        return ShortcutInfo.Builder(reactContext, shortcutId)
            .setShortLabel(label)
            .setLongLabel(label)
            .setIcon(icon)
            .setIntent(launchIntent)
            .build()
    }

    private fun buildIcon(
        reactContext: android.content.Context,
        iconResName: String,
        colors: ShortcutColors
    ): Icon {
        val density = reactContext.resources.displayMetrics.density
        val size = (108 * density + 0.5f).toInt()

        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)

        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor(colors.background)
        }
        val radius = size / 2f
        canvas.drawCircle(radius, radius, radius, bgPaint)

        val iconResId = reactContext.resources.getIdentifier(
            iconResName, "drawable", reactContext.packageName
        )
        if (iconResId != 0) {
            val drawable = ResourcesCompat.getDrawable(
                reactContext.resources, iconResId, null
            )
            drawable?.mutate()?.let {
                val pad = (size * 0.33f).toInt()
                it.setBounds(pad, pad, size - pad, size - pad)
                it.setTint(Color.parseColor(colors.foreground))
                it.draw(canvas)
            }
        }

        return Icon.createWithAdaptiveBitmap(bitmap)
    }

    private class UnsupportedError(message: String) : CodedException(message)
    private class ReactContextMissingError : CodedException("React context is not available")
}

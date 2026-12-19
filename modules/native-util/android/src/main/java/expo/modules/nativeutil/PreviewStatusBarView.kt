package expo.modules.nativeutil

import android.content.Context
import android.os.Build
import android.view.View
import android.view.WindowInsets
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/** React Native 的 StatusBar 控制 Activity；预览另有自己的 Dialog 窗口。 */
class PreviewStatusBarView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
    private var hidden = false

    fun setHidden(value: Boolean) {
        hidden = value
        if (isAttachedToWindow) {
            applyVisibility()
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        post {
            if (isAttachedToWindow) {
                applyVisibility()
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun applyVisibility() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bars = WindowInsets.Type.statusBars()
            if (hidden) {
                windowInsetsController?.hide(bars)
            } else {
                windowInsetsController?.show(bars)
            }
        } else {
            val root = rootView
            val flags = root.systemUiVisibility
            root.systemUiVisibility = if (hidden) {
                flags or View.SYSTEM_UI_FLAG_FULLSCREEN
            } else {
                flags and View.SYSTEM_UI_FLAG_FULLSCREEN.inv()
            }
        }
    }
}

package com.jericx.syncclipboardmobile.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapRegionDecoder
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Shader
import android.util.Log
import android.widget.RemoteViews
import java.io.IOException
import com.jericx.syncclipboardmobile.R
import com.jericx.syncclipboardmobile.quickaction.QuickActionActivity

/** 三种小组件使用同一套按钮，剪贴板操作由前台快捷界面完成。 */
abstract class QuickWidget(private val layout: Int) : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val views = RemoteViews(context.packageName, layout)
        val dual = layout == R.layout.widget_actions
        val download = layout == R.layout.widget_download
        try {
            val bitmap = artwork(context, dual, download)
            views.setImageViewBitmap(R.id.widget_art, bitmap)
            if (dual) {
                // 预览图只在系统组件选择器及资源加载失败时显示。
                views.setImageViewResource(R.id.widget_upload, 0)
                views.setImageViewResource(R.id.widget_download, 0)
            }
        } catch (error: IOException) {
            Log.w("QuickWidgets", "Widget artwork unavailable", error)
        }
        if (dual) {
            views.setOnClickPendingIntent(R.id.widget_upload, action(context, "upload"))
            views.setOnClickPendingIntent(R.id.widget_download, action(context, "download"))
        } else {
            val direction = if (download) "download" else "upload"
            views.setOnClickPendingIntent(R.id.widget_art, action(context, direction))
        }
        manager.updateAppWidget(ids, views)
    }

    // 图稿后四行为小尺寸专用的中英文双按钮和单按钮。仅解码当前区域，避免把整张图传给桌面。
    @Suppress("DEPRECATION")
    private fun artwork(context: Context, dual: Boolean, download: Boolean): Bitmap {
        val prefs = context.getSharedPreferences("QuickWidgets", Context.MODE_PRIVATE)
        val style = prefs.getString("style", "classic")
        val chinese = context.resources.configuration.locales[0].language == "zh"
        val top = (if (chinese) 1312 else 1968) + (if (dual) 0 else 328)
        val left = if (download) 372 else 0
        val width = if (dual) 700 else 328
        val region = Rect(left, top, left + width, top + 328)
        val source = context.assets.open("QuickWidgetArt/$style.webp").use { stream ->
            val decoder = BitmapRegionDecoder.newInstance(stream, false)
                ?: throw IOException("Unsupported widget artwork")
            try {
                decoder.decodeRegion(region, null) ?: throw IOException("Missing widget region")
            } finally {
                decoder.recycle()
            }
        }
        val result = Bitmap.createBitmap(source.width, source.height, Bitmap.Config.ARGB_8888)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = BitmapShader(source, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
        }
        Canvas(result).drawRoundRect(0f, 0f, width.toFloat(), 328f, 68f, 68f, paint)
        return result
    }

    private fun action(context: Context, direction: String): PendingIntent {
        val intent = Intent(context, QuickActionActivity::class.java).apply {
            // PendingIntent 不按 extras 区分方向，使用独立的 action 避免互相覆盖。
            action = "${context.packageName}.widget.$direction"
            putExtra(QuickActionActivity.EXTRA_DIRECTION, direction)
            // 只重建独立的快捷任务，避免 singleTask 沿用上一次的启动参数。
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK
        }
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    }
}

class ActionsWidget : QuickWidget(R.layout.widget_actions)
class UploadWidget : QuickWidget(R.layout.widget_upload)
class DownloadWidget : QuickWidget(R.layout.widget_download)

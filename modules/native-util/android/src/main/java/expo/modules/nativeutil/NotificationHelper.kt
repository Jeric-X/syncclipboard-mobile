package expo.modules.nativeutil

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.os.Build
import androidx.core.app.NotificationCompat

internal data class NativeNotificationOptions(
    val id: Int,
    val channelId: String,
    val channelName: String,
    val title: String,
    val content: String,
    val importance: String,
    val timeoutMs: Long,
    val autoCancel: Boolean,
    val openApp: Boolean
)

/** Shared Android system-notification implementation exposed by native-util. */
internal object NotificationHelper {
    fun show(context: Context?, options: Map<String, Any?>): Boolean {
        val id = (options["id"] as? Number)?.toInt() ?: return false
        val channelId = options["channelId"] as? String ?: return false
        val channelName = options["channelName"] as? String ?: return false
        val title = options["title"] as? String ?: return false
        val content = options["content"] as? String ?: return false
        return show(
            context,
            NativeNotificationOptions(
                id = id,
                channelId = channelId,
                channelName = channelName,
                title = title,
                content = content,
                importance = options["importance"] as? String ?: "low",
                timeoutMs = ((options["timeoutMs"] as? Number)?.toLong() ?: 0L)
                    .coerceAtLeast(0L),
                autoCancel = options["autoCancel"] as? Boolean ?: true,
                openApp = options["openApp"] as? Boolean ?: true
            )
        )
    }

    fun show(context: Context?, options: NativeNotificationOptions): Boolean {
        if (context == null || options.channelId.isBlank()) return false

        return try {
            val manager =
                context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            ensureChannel(manager, options)

            val builder = NotificationCompat.Builder(context, options.channelId)
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle(options.title)
                .setContentText(options.content)
                .setStyle(NotificationCompat.BigTextStyle().bigText(options.content))
                .setAutoCancel(options.autoCancel)
                .setOnlyAlertOnce(true)
                .setPriority(resolvePriority(options.importance))

            if (options.timeoutMs > 0) {
                builder.setTimeoutAfter(options.timeoutMs)
            }
            if (options.openApp) {
                createLaunchIntent(context, options.id)?.let(builder::setContentIntent)
            }

            manager.notify(options.id, builder.build())
            true
        } catch (_: SecurityException) {
            NativeLogger.w("NotificationHelper", "Notification permission unavailable")
            false
        } catch (error: IllegalArgumentException) {
            NativeLogger.e("NotificationHelper", "Invalid notification options", error)
            false
        }
    }

    fun cancel(context: Context?, notificationId: Int): Boolean {
        if (context == null) return false

        return try {
            val manager =
                context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            manager.cancel(notificationId)
            true
        } catch (_: SecurityException) {
            false
        }
    }

    private fun createLaunchIntent(context: Context, notificationId: Int): PendingIntent? =
        context.packageManager
            .getLaunchIntentForPackage(context.packageName)
            ?.let { launchIntent ->
                PendingIntent.getActivity(
                    context,
                    notificationId,
                    launchIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            }

    private fun ensureChannel(
        manager: NotificationManager,
        options: NativeNotificationOptions
    ) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return

        manager.createNotificationChannel(
            NotificationChannel(
                options.channelId,
                options.channelName,
                resolveChannelImportance(options.importance)
            )
        )
    }

    private fun resolveChannelImportance(importance: String): Int = when (importance) {
        "min" -> NotificationManager.IMPORTANCE_MIN
        "default" -> NotificationManager.IMPORTANCE_DEFAULT
        "high" -> NotificationManager.IMPORTANCE_HIGH
        else -> NotificationManager.IMPORTANCE_LOW
    }

    private fun resolvePriority(importance: String): Int = when (importance) {
        "min" -> NotificationCompat.PRIORITY_MIN
        "default" -> NotificationCompat.PRIORITY_DEFAULT
        "high" -> NotificationCompat.PRIORITY_HIGH
        else -> NotificationCompat.PRIORITY_LOW
    }
}

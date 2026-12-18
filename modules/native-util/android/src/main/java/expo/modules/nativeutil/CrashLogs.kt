package expo.modules.nativeutil

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.util.Log
import androidx.annotation.RequiresApi
import java.io.File
import java.time.Instant

/** 仅读取本应用的异常退出。系统记录可以反复读取，按退出时刻和进程号去重。 */
@RequiresApi(Build.VERSION_CODES.R)
internal object CrashLogs {
    private fun exits(context: Context): List<ApplicationExitInfo> {
        val manager = checkNotNull(context.getSystemService(ActivityManager::class.java))
        return manager.getHistoricalProcessExitReasons(context.packageName, 0, 0)
    }

    private fun fileName(exit: ApplicationExitInfo) = "crash_${exit.timestamp}_${exit.pid}.txt"

    fun currentNames(context: Context): Set<String> = exits(context).mapTo(mutableSetOf(), ::fileName)

    // 原始 tombstone 及 ANR 转储可能包含进程内存或其他敏感信息，仅保存退出摘要。
    fun collect(context: Context, directory: File, since: Long, systemInfo: String, cleared: Set<String>) {
        for (exit in exits(context)) {
            if (exit.timestamp < since) {
                continue
            }
            val reason = when (exit.reason) {
                ApplicationExitInfo.REASON_CRASH -> "CRASH"
                ApplicationExitInfo.REASON_CRASH_NATIVE -> "CRASH_NATIVE"
                ApplicationExitInfo.REASON_ANR -> "ANR"
                else -> continue
            }
            val target = File(directory, fileName(exit))
            if (target.name in cleared || target.exists()) {
                continue
            }

            // 完整写入后再发布，进程中断时下次启动仍能补录。
            val pending = File(directory, "${target.name}.tmp")
            try {
                pending.bufferedWriter().use { out ->
                    out.appendLine("Exit: ${Instant.ofEpochMilli(exit.timestamp)} | $reason | status=${exit.status}")
                    out.appendLine("Process: ${exit.processName} | pid=${exit.pid} | importance=${exit.importance}")
                    out.appendLine("Memory: pss=${exit.pss} KiB | rss=${exit.rss} KiB")
                    out.appendLine("Collected by: $systemInfo")
                }
                check(pending.renameTo(target)) { "Cannot publish ${target.name}" }
            } catch (e: Exception) {
                Log.w("NativeLogger", "Failed to save ${target.name}", e)
            } finally {
                pending.delete()
            }
        }
    }
}

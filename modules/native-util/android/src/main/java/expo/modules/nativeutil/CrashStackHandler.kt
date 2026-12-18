package expo.modules.nativeutil

import java.io.File
import java.io.Writer
import java.util.concurrent.atomic.AtomicBoolean

private const val MAX_CAUSES = 16
private const val MAX_FRAMES = 128

/** 进程退出前同步保存 Java/Kotlin 异常，不依赖可能已经停止的日志队列。 */
internal class CrashStackHandler(
    private val directory: File,
    private val pid: Int,
    private val systemInfo: String,
    private val previous: Thread.UncaughtExceptionHandler
) : Thread.UncaughtExceptionHandler {
    private val writing = AtomicBoolean()

    override fun uncaughtException(thread: Thread, error: Throwable) {
        val acquired = writing.compareAndSet(false, true)
        try {
            if (acquired) {
                save(thread, error)
            }
        } catch (_: Throwable) {
            // 空间不足、内存耗尽等情况也必须交还原始异常，避免再调用日志系统。
        } finally {
            if (acquired) {
                writing.set(false)
            }
            previous.uncaughtException(thread, error)
        }
    }

    private fun save(thread: Thread, error: Throwable) {
        val timestamp = System.currentTimeMillis()
        val target = File(directory, "crash_${timestamp}_${pid}_java.txt")
        val pending = File(directory, "${target.name}.tmp")
        try {
            pending.bufferedWriter().use { out ->
                val name = thread.name.take(128).replace('\n', ' ').replace('\r', ' ')
                out.appendLine("Uncaught exception: $timestamp | pid=$pid | thread=$name")
                out.appendLine(systemInfo)
                writeStack(out, error)
            }
            // 与退出摘要分开保存，导出只读取写完的 .txt。
            pending.renameTo(target)
        } finally {
            pending.delete()
        }
    }

    // 异常消息可能包含剪贴板内容、请求地址或凭据，只写类型和栈帧。
    private fun writeStack(out: Writer, error: Throwable) {
        var current: Throwable? = error
        val seen = mutableListOf<Throwable>()
        while (current != null) {
            if (seen.size >= MAX_CAUSES || seen.any { it === current }) {
                out.appendLine("... cause chain truncated")
                break
            }
            if (seen.isNotEmpty()) {
                out.append("Caused by: ")
            }
            seen.add(current)
            out.appendLine(current.javaClass.name)
            val frames = current.stackTrace
            for (i in 0 until minOf(frames.size, MAX_FRAMES)) {
                out.appendLine("    at ${frames[i]}")
            }
            if (frames.size > MAX_FRAMES) {
                out.appendLine("    ... ${frames.size - MAX_FRAMES} more")
            }
            current = current.cause
        }
    }
}

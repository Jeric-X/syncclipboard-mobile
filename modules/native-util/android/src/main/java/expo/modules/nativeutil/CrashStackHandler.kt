package expo.modules.nativeutil

import java.io.File
import java.io.Writer
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock

private const val MAX_CAUSES = 16
private const val MAX_FRAMES = 128

/** 进程退出前同步保存 Java/Kotlin 异常，不依赖可能已经停止的日志队列。 */
internal class CrashStackHandler(
    private val directory: File,
    private val pid: Int,
    private val systemInfo: String,
    private val previous: Thread.UncaughtExceptionHandler
) : Thread.UncaughtExceptionHandler {
    private val writer = ReentrantLock()

    override fun uncaughtException(thread: Thread, error: Throwable) {
        try {
            if (writer.isHeldByCurrentThread) {
                return
            }
            if (writer.tryLock()) {
                try {
                    save(thread, error)
                } finally {
                    writer.unlock()
                }
            } else {
                awaitFirstStack()
            }
        } catch (_: Throwable) {
            // 空间不足、内存耗尽等情况也必须交还原始异常，避免再调用日志系统。
        } finally {
            previous.uncaughtException(thread, error)
        }
    }

    // 原处理器可能立即终止进程。中断不能跳过等待，也不能延长一秒的总期限。
    private fun awaitFirstStack() {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(1)
        var interrupted = false
        try {
            var remaining = deadline - System.nanoTime()
            while (remaining > 0) {
                try {
                    if (writer.tryLock(remaining, TimeUnit.NANOSECONDS)) {
                        writer.unlock()
                    }
                    return
                } catch (_: InterruptedException) {
                    interrupted = true
                    remaining = deadline - System.nanoTime()
                }
            }
        } finally {
            if (interrupted) {
                Thread.currentThread().interrupt()
            }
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
            val failure = current
            seen.add(failure)
            out.append(failure.javaClass.name)
            // 自定义异常的消息读取可能再次抛错，仍需保留原始调用栈。
            val message = runCatching { failure.message }.getOrNull()
            if (message != null) {
                out.append(": ").append(message)
            }
            out.appendLine()
            val frames = failure.stackTrace
            for (i in 0 until minOf(frames.size, MAX_FRAMES)) {
                out.appendLine("    at ${frames[i]}")
            }
            if (frames.size > MAX_FRAMES) {
                out.appendLine("    ... ${frames.size - MAX_FRAMES} more")
            }
            current = failure.cause
        }
    }
}

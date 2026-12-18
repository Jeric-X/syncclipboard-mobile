package expo.modules.nativeutil

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class CrashStackHandlerTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun concurrentCrashWaitsForFirstStackBeforeDelegating() = verifyConcurrentCrash(false)

    @Test fun interruptedCrashWaitsAndRestoresInterruptBeforeDelegating() = verifyConcurrentCrash(true)

    private fun verifyConcurrentCrash(interrupted: Boolean) {
        val writing = CountDownLatch(1)
        val release = CountDownLatch(1)
        val secondStarted = CountDownLatch(1)
        val delegated = CountDownLatch(2)
        val earlyDelegation = CountDownLatch(1)
        var interruptedAtDelegation: Boolean? = null
        val first = object : RuntimeException() {
            override val message: String get() {
                writing.countDown()
                release.await(5, TimeUnit.SECONDS)
                return "first failure"
            }
        }
        val handler = CrashStackHandler(folder.root, 123, "test") { worker, error ->
            if (error !== first) {
                interruptedAtDelegation = worker.isInterrupted
            }
            val published = folder.root.listFiles()!!.any {
                it.extension == "txt" && it.readText().contains("first failure")
            }
            if (!published) {
                earlyDelegation.countDown()
            }
            delegated.countDown()
        }
        thread { handler.uncaughtException(Thread.currentThread(), first) }
        try {
            assertTrue(writing.await(2, TimeUnit.SECONDS))
            thread {
                if (interrupted) {
                    Thread.currentThread().interrupt()
                }
                secondStarted.countDown()
                handler.uncaughtException(Thread.currentThread(), AssertionError())
            }
            assertTrue(secondStarted.await(2, TimeUnit.SECONDS))
            assertFalse(earlyDelegation.await(150, TimeUnit.MILLISECONDS))
        } finally {
            release.countDown()
        }
        assertTrue(delegated.await(2, TimeUnit.SECONDS))
        assertEquals(interrupted, interruptedAtDelegation)
        assertEquals(1L, earlyDelegation.count)
    }

    @Test fun publishesStackWithOriginalMessagesBeforeDelegation() {
        val cause = IllegalArgumentException("invalid value: 42")
        cause.stackTrace = arrayOf(StackTraceElement("Activity", "onPause", "Activity.kt", 42))
        val error = IllegalStateException("操作失败\nsecond line", cause)
        cause.initCause(error)
        val thread = Thread("test\nworker")
        var calls = 0
        val handler = CrashStackHandler(folder.root, 123, "version: test") { actualThread, actualError ->
            calls++
            assertSame(thread, actualThread)
            assertSame(error, actualError)
            val file = folder.root.listFiles()!!.single()
            assertTrue(file.name.matches(Regex("""crash_\d+_123_java\.txt""")))
            val text = file.readText()
            assertTrue(text.contains("thread=test worker"))
            assertTrue(text.contains("version: test"))
            assertTrue(text.contains("java.lang.IllegalStateException: 操作失败\nsecond line"))
            assertTrue(text.contains("Caused by: java.lang.IllegalArgumentException: invalid value: 42"))
            assertTrue(text.contains("at Activity.onPause(Activity.kt:42)"))
            assertTrue(text.contains("cause chain truncated"))
        }
        handler.uncaughtException(thread, error)
        assertEquals(1, calls)
    }

    @Test fun throwingMessageGetterPreservesStackAndCauseWithoutMessage() {
        val error = object : RuntimeException(null, IllegalArgumentException()) {
            override val message: String get() = error("message unavailable")
        }
        error.stackTrace = arrayOf(StackTraceElement("Worker", "run", "Worker.kt", 17))
        val handler = CrashStackHandler(folder.root, 123, "test") { _, actual -> assertSame(error, actual) }
        handler.uncaughtException(Thread.currentThread(), error)
        val lines = folder.root.listFiles()!!.single().readLines()
        assertTrue(lines.contains(error.javaClass.name))
        assertTrue(lines.contains("    at Worker.run(Worker.kt:17)"))
        assertTrue(lines.contains("Caused by: java.lang.IllegalArgumentException"))
    }

    @Test fun failedWriteStillDelegatesOriginalFailureOnce() {
        val error = AssertionError()
        var calls = 0
        val handler = CrashStackHandler(folder.newFile(), 123, "test") { _, actual ->
            calls++
            assertSame(error, actual)
        }
        handler.uncaughtException(Thread.currentThread(), error)
        assertEquals(1, calls)
    }

    @Test fun failureDuringFormattingDoesNotPublishPartialStack() {
        val error = object : RuntimeException() {
            override val cause: Throwable get() = throw OutOfMemoryError()
        }
        var delegated: Throwable? = null
        val handler = CrashStackHandler(folder.root, 123, "test") { _, actual -> delegated = actual }
        handler.uncaughtException(Thread.currentThread(), error)
        assertSame(error, delegated)
        assertTrue(folder.root.listFiles()!!.isEmpty())
    }
}

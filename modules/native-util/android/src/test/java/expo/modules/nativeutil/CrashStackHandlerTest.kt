package expo.modules.nativeutil

import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CrashStackHandlerTest {
    @get:Rule val folder = TemporaryFolder()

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

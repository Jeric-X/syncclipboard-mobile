package expo.modules.nativeutil

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CrashStackHandlerTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun publishesStackBeforeDelegationWithoutExceptionMessages() {
        val cause = IllegalArgumentException("private clipboard text")
        cause.stackTrace = arrayOf(StackTraceElement("Activity", "onPause", "Activity.kt", 42))
        val error = IllegalStateException("private URL", cause)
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
            assertTrue(text.contains("java.lang.IllegalStateException"))
            assertTrue(text.contains("Caused by: java.lang.IllegalArgumentException"))
            assertTrue(text.contains("at Activity.onPause(Activity.kt:42)"))
            assertTrue(text.contains("cause chain truncated"))
            assertFalse(text.contains("private"))
        }
        handler.uncaughtException(thread, error)
        assertEquals(1, calls)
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

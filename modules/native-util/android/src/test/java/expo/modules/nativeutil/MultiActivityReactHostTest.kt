package expo.modules.nativeutil

import com.facebook.react.bridge.ReactContext
import com.facebook.react.modules.core.DefaultHardwareBackBtnHandler
import java.lang.ref.WeakReference
import org.junit.Assert.assertEquals
import org.junit.Test

class MultiActivityReactHostTest {
    private val main = Any()
    private val share = Any()
    private var focused: Any? = null
    private val events = mutableListOf<String>()
    private val mainBack = DefaultHardwareBackBtnHandler { events.add("main") }
    private val shareBack = DefaultHardwareBackBtnHandler { events.add("share") }
    private val active = ResumedActivities<Any>(
        resumeHost = { _, handler -> handler?.invokeDefaultOnBackPressed() },
        pauseHost = { events.add(if (it === main) "pause main" else "pause share") },
        hasFocus = { it === focused }
    )

    @Test fun reactContextStillStoresTheActivityAsAWeakReference() {
        val field = ReactContext::class.java.getDeclaredField("mCurrentActivity")
        assertEquals(WeakReference::class.java, field.type)
    }

    @Test fun lateSharePauseAndDestroyDoNotPauseTheResumedMainWindow() {
        active.resume(share, shareBack)
        active.resume(main, mainBack)
        active.leave(share)
        active.leave(share)
        active.leave(main)
        assertEquals(listOf("share", "main", "pause main"), events)
    }

    @Test fun closingCurrentWindowRestoresPreviousBackHandlerUntilLastPause() {
        active.resume(main, mainBack)
        active.resume(share, shareBack)
        active.leave(share)
        active.leave(main)
        assertEquals(listOf("main", "share", "main", "pause main"), events)
    }

    @Test fun focusCanReturnToMainWithoutAnotherResumeInSplitScreen() {
        active.resume(main, mainBack)
        active.resume(share, shareBack)
        focused = main
        active.focus()
        active.focus()
        active.leave(share)
        active.leave(main)
        assertEquals(listOf("main", "share", "main", "pause main"), events)
    }

    @Test fun adjacentWindowCanResumeWithoutTakingFocus() {
        focused = main
        active.resume(main, mainBack)
        active.resume(share, shareBack)
        active.leave(share)
        active.leave(main)
        assertEquals(listOf("main", "main", "pause main"), events)
    }

    @Test fun repeatedResumeChangesOrderWithoutKeepingADuplicateWindow() {
        active.resume(main, mainBack)
        active.resume(share, shareBack)
        active.resume(main, mainBack)
        active.leave(main)
        active.leave(share)
        assertEquals(listOf("main", "share", "main", "share", "pause share"), events)
    }
}

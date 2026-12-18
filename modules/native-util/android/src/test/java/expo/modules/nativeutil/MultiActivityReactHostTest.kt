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
    private val active = ResumedActivities<Any>({ it === focused }, { events.add("pause") }) { _, back, switching ->
        if (switching) {
            events.add("switch")
        }
        back?.invokeDefaultOnBackPressed()
    }

    @Test fun reactContextStillStoresTheActivityAsAWeakReference() {
        val field = ReactContext::class.java.getDeclaredField("mCurrentActivity")
        assertEquals(WeakReference::class.java, field.type)
    }

    @Test fun lateSharePauseDoesNotPauseMainOrReplayResume() {
        active.resume(share, shareBack)
        active.resume(main, mainBack)
        active.leave(share)
        active.leave(share)
        active.leave(main)
        assertEquals(listOf("share", "switch", "main", "pause"), events)
    }

    @Test fun mainResumingBehindFocusedShareWaitsUntilShareCloses() {
        focused = share
        active.resume(share, shareBack)
        active.resume(main, mainBack)
        assertEquals(listOf("share"), events)
        active.leave(share)
        active.leave(main)
        assertEquals(listOf("share", "switch", "main", "pause"), events)
    }

    @Test fun repeatedResumeKeepsOneEntryAndRestoresThePreviousWindow() {
        active.resume(main, mainBack)
        active.resume(share, shareBack)
        active.resume(main, mainBack)
        active.leave(main)
        active.leave(share)
        assertEquals(listOf("main", "switch", "share", "switch", "main", "switch", "share", "pause"), events)
    }

    @Test fun splitScreenFocusRestoresBackHandlerWithoutAnotherResume() {
        active.resume(main, mainBack)
        active.resume(share, shareBack)
        focused = main
        active.focus()
        active.focus()
        active.leave(share)
        active.leave(main)
        assertEquals(listOf("main", "switch", "share", "switch", "main", "pause"), events)
    }
}

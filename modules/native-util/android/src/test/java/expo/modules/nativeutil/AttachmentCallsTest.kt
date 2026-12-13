package expo.modules.nativeutil

import org.junit.Assert.assertEquals
import org.junit.Test

class AttachmentCallsTest {
    @Test fun uploadLimitsIdleReadsAndWritesWithoutLimitingTotalDuration() {
        val client = AttachmentCalls().createClient(isUpload = true)
        assertEquals(60_000, client.readTimeoutMillis)
        assertEquals(60_000, client.writeTimeoutMillis)
        assertEquals(0, client.callTimeoutMillis)
        assertEquals(30_000, client.connectTimeoutMillis)
    }

    @Test fun downloadKeepsUnlimitedReadsAndWrites() {
        val client = AttachmentCalls().createClient(isUpload = false)
        assertEquals(0, client.readTimeoutMillis)
        assertEquals(0, client.writeTimeoutMillis)
        assertEquals(0, client.callTimeoutMillis)
        assertEquals(30_000, client.connectTimeoutMillis)
    }
}

package expo.modules.nativeutil

import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AttachmentCallsTest {
    @Test fun cancelInterruptsBlockedReadBeforePeerCloses() {
        val calls = AttachmentCalls()
        val cancelled = AtomicBoolean(false)
        val firstByte = CountDownLatch(1)
        val releasePeer = CountDownLatch(1)
        val executor = Executors.newFixedThreadPool(2)
        try {
            ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
                val peer = executor.submit {
                    server.accept().use { socket ->
                        val reader = socket.getInputStream().bufferedReader()
                        while (!reader.readLine().isNullOrEmpty()) { /* consume request headers */ }
                        val header = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nx"
                        socket.getOutputStream().write(header.toByteArray(Charsets.US_ASCII))
                        socket.getOutputStream().flush()
                        releasePeer.await(20, TimeUnit.SECONDS)
                    }
                }
                val request = executor.submit<Boolean> {
                    try {
                        val url = "http://127.0.0.1:${server.localPort}/"
                        calls.execute("job", url, emptyMap(), "GET", null, cancelled).use { response ->
                            val input = checkNotNull(response.body).byteStream()
                            assertEquals('x'.code, input.read())
                            firstByte.countDown()
                            input.read()
                        }
                        false
                    } catch (_: IOException) {
                        true
                    } finally {
                        calls.finish("job")
                    }
                }
                try {
                    assertTrue(firstByte.await(5, TimeUnit.SECONDS))
                    cancelled.set(true)
                    calls.cancel("job")
                    assertTrue(request.get(5, TimeUnit.SECONDS))
                } finally {
                    releasePeer.countDown()
                }
                peer.get(5, TimeUnit.SECONDS)
            }
        } finally {
            releasePeer.countDown()
            executor.shutdownNow()
        }
    }
}

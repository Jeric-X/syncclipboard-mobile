package expo.modules.nativeutil

import android.net.Uri
import android.content.ContentValues
import android.os.Build
import android.provider.MediaStore
import androidx.documentfile.provider.DocumentFile
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

class ArchiveCancellationTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private lateinit var root: File
    private val module = NativeUtilModule()
    private val cancelled = AtomicBoolean()
    private val bytes = ByteArray(1024 * 1024) { it.toByte() }

    @Before fun setUp() {
        root = File(context.cacheDir, "zip-test-" + java.util.UUID.randomUUID())
        assertTrue(root.mkdir())
    }

    @After fun tearDown() { root.deleteRecursively() }

    @Test fun cancelZipPreservesOldArchiveAndAllowsRetry() {
        val input = File(root, "input").apply { writeBytes(bytes) }
        val zip = File(root, "group.zip").apply { writeText("original") }
        fun pack() = module.writeArchive(context, listOf(input), Uri.fromFile(zip), cancelled) { done, total ->
            if (done < total) {
                cancelled.set(true)
            }
        }
        cancelled.set(true)
        assertThrows(CancelledException::class.java) { pack() }
        assertArrayEquals("original".toByteArray(), zip.readBytes())
        cancelled.set(false)
        assertThrows(CancelledException::class.java) { pack() }
        assertArrayEquals("original".toByteArray(), zip.readBytes())
        assertEquals(setOf("input", "group.zip"), root.list()!!.toSet())
        cancelled.set(false)
        module.writeArchive(context, listOf(input), Uri.fromFile(zip), cancelled) { _, _ -> }
        java.util.zip.ZipFile(zip).use { archive ->
            archive.getInputStream(archive.getEntry("input")).use { assertArrayEquals(bytes, it.readBytes()) }
        }
    }

    @Test fun cancelUnzipRestoresWholeGroupAndAllowsRetry() {
        val zip = File(root, "group.zip")
        ZipOutputStream(zip.outputStream()).use { out ->
            for (name in listOf("old", "nested/new", "last")) {
                out.putNextEntry(ZipEntry(name))
                out.write(bytes)
                out.closeEntry()
            }
        }
        val output = File(root, "out").apply { mkdir() }
        val old = File(output, "old").apply { writeText("original") }
        moduleRunCancelled(zip, output)
        assertArrayEquals("original".toByteArray(), old.readBytes())
        assertEquals(listOf("old"), output.list()!!.toList())
        cancelled.set(false)
        var final = -1L to -1L
        module.extractArchive(context, zip, Uri.fromFile(output), cancelled) { done, total -> final = done to total }
        assertArrayEquals(bytes, old.readBytes())
        assertArrayEquals(bytes, File(output, "nested/new").readBytes())
        assertEquals(3L * bytes.size to 3L * bytes.size, final)
    }

    private fun moduleRunCancelled(zip: File, output: File) {
        assertThrows(CancelledException::class.java) {
            module.extractArchive(context, zip, Uri.fromFile(output), cancelled) { done, _ ->
                if (done > 0) {
                    cancelled.set(true)
                }
            }
        }
    }

    @Test fun cancelBeforeCommitRestoresOldFileAndRemovesNewTree() {
        val directory = DocumentFile.fromFile(root)
        val old = File(root, "old.txt").apply { writeText("original") }
        assertThrows(CancelledException::class.java) {
            ArchiveOutput.run(context, directory.uri, { if (cancelled.get()) { throw CancelledException() } }) { transaction ->
                transaction.file(directory, old.name, "text/plain", null).use { it.write(bytes) }
                val child = transaction.directory(directory, "nested")
                transaction.file(child, "new.bin", "application/octet-stream", null).use { it.write(bytes) }
                cancelled.set(true)
            }
        }
        assertEquals(listOf("old.txt"), root.list()!!.toList())
        assertEquals("original", old.readText())
    }

    @Test fun laterFailureRollsBackNewDirectoriesAndEarlierOverwrites() {
        val archive = File(root, "group.zip")
        ZipOutputStream(archive.outputStream()).use { out ->
            for (name in listOf("original.txt", "nested/new.bin", "blocked")) {
                out.putNextEntry(ZipEntry(name))
                out.write(bytes)
                out.closeEntry()
            }
        }
        val target = File(root, "out").apply { mkdir() }
        val original = File(target, "original.txt").apply { writeText("keep") }
        File(target, "blocked").mkdir()
        assertThrows(java.io.IOException::class.java) {
            module.extractArchive(context, archive, Uri.fromFile(target), cancelled) { _, _ -> }
        }
        assertEquals("keep", original.readText())
        assertEquals(setOf("original.txt", "blocked"), target.list()!!.toSet())
    }

    @Test fun existingFileCanBecomeDirectoryAndRollbackRestoresIt() {
        val target = File(root, "out").apply { mkdir() }
        val previous = File(target, "notes").apply { writeText("old contents") }
        val archive = File(root, "group.zip")
        ZipOutputStream(archive.outputStream()).use { stream ->
            stream.putNextEntry(ZipEntry("notes/page.txt"))
            stream.write(bytes)
        }
        moduleRunCancelled(archive, target)
        assertEquals("old contents", previous.readText())
        cancelled.set(false)
        module.extractArchive(context, archive, Uri.fromFile(target), cancelled) { _, _ -> }
        assertArrayEquals(bytes, File(previous, "page.txt").readBytes())
    }

    @Test fun contentUriZipPreservesOldBytesOnCancelAndTruncatesOnSuccess() {
        org.junit.Assume.assumeTrue(Build.VERSION.SDK_INT >= 29)
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, "group-" + root.name + ".zip")
            put(MediaStore.MediaColumns.MIME_TYPE, "application/zip")
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)!!
        try {
            resolver.openOutputStream(uri)!!.use { it.write(bytes) }
            val source = File(root, "item").apply { writeBytes(bytes) }
            assertThrows(CancelledException::class.java) {
                module.writeArchive(context, listOf(source), uri, cancelled) { done, total ->
                    if (done < total) {
                        cancelled.set(true)
                    }
                }
            }
            resolver.openInputStream(uri)!!.use { assertArrayEquals(bytes, it.readBytes()) }
            cancelled.set(false)
            assertThrows(CancelledException::class.java) {
                ArchiveOutput.run(context, uri, { if (cancelled.get()) { throw CancelledException() } }) { transaction ->
                    transaction.overwrite(uri).use { it.write(42) }
                    cancelled.set(true)
                }
            }
            resolver.openInputStream(uri)!!.use { assertArrayEquals(bytes, it.readBytes()) }
            cancelled.set(false)
            module.writeArchive(context, listOf(source), uri, cancelled) { _, _ -> }
            val archive = File(root, "saved.zip")
            resolver.openInputStream(uri)!!.use { input -> archive.outputStream().use { input.copyTo(it) } }
            assertTrue(archive.length() < bytes.size)
            java.util.zip.ZipFile(archive).use { zip ->
                zip.getInputStream(zip.getEntry("item")).use { assertArrayEquals(bytes, it.readBytes()) }
            }
        } finally {
            resolver.delete(uri, null, null)
        }
    }

    @Test fun emptyGroupReportsZeroExpandedBytes() {
        val zip = File(root, "empty.zip")
        ZipOutputStream(zip.outputStream()).use { it.putNextEntry(ZipEntry("empty")) }
        var final = -1L to -1L
        module.extractArchive(context, zip, Uri.fromFile(root), cancelled) { done, total -> final = done to total }
        assertEquals(0L to 0L, final)
        assertEquals(0L, File(root, "empty").length())
    }
}

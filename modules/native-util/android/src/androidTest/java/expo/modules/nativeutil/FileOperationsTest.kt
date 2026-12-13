package expo.modules.nativeutil

import android.net.Uri
import androidx.test.platform.app.InstrumentationRegistry
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class FileOperationsTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val root = File(context.cacheDir, UUID.randomUUID().toString())
    private val target = File(root, "target").apply { check(mkdirs()) }
    private val job = NativeJob("test", AtomicBoolean(), {}, { _, _, _ -> })

    @After
    fun cleanUp() {
        root.deleteRecursively()
    }

    @Test
    fun copyToFileUriPreservesRequestedName() {
        val source = File(root, "source").apply { writeText("new") }
        FileCopy.toDirectory(context, source.path, Uri.fromFile(target).toString(), "out.txt", false, job)

        assertEquals(listOf("out.txt"), target.list()!!.toList())
        assertEquals("new", File(target, "out.txt").readText())
    }

    @Test
    fun copyOnlyOverwritesExactNameWhenAllowed() {
        val source = File(root, "source").apply { writeText("new") }
        val existing = File(target, "out.txt").apply { writeText("original") }
        val other = File(target, "out.txt.txt").apply { writeText("other") }

        val error = runCatching {
            FileCopy.toDirectory(context, source.path, target.path, existing.name, false, job)
        }.exceptionOrNull()
        assertTrue(error is CodedException)
        assertEquals("original", existing.readText())

        FileCopy.toDirectory(context, source.path, target.path, existing.name, true, job)
        assertEquals("other", other.readText())
        assertEquals("new", existing.readText())
    }

    @Test
    fun overwriteReplacesOnlyTheDestinationDirectoryEntry() {
        val source = File(root, "source").apply { writeText("new") }
        val destination = File(target, "out.txt").apply { writeText("original") }

        // 用打开的句柄观察旧文件，避免依赖应用创建硬链接的权限。
        destination.inputStream().use { original ->
            FileCopy.toDirectory(context, source.path, target.path, destination.name, true, job)

            assertEquals("original", original.bufferedReader().readText())
            assertEquals("new", destination.readText())
        }
    }

    @Test
    fun copyCannotTruncateItsOwnSource() {
        val source = File(target, "out.txt").apply { writeText("original") }
        val error = runCatching {
            FileCopy.toDirectory(context, source.path, target.path, source.name, true, job)
        }.exceptionOrNull()

        assertEquals("original", source.readText())
        assertTrue(error is CodedException)
    }

    @Test
    fun unzipCannotTruncateItsOwnArchive() {
        checkArchiveConflict("group.zip")
    }

    @Test
    fun unzipCannotReplaceItsOwnArchiveWithDirectory() {
        checkArchiveConflict("group.zip/entry.txt")
    }

    private fun checkArchiveConflict(entryName: String) {
        val archive = File(target, "group.zip")
        ZipOutputStream(archive.outputStream()).use { zip ->
            zip.putNextEntry(ZipEntry(entryName))
            zip.write("replacement".toByteArray())
        }
        val original = archive.readBytes()
        val error = runCatching {
            FileArchive.unzip(context, archive.path, target.path, job)
        }.exceptionOrNull()

        assertTrue(archive.isFile)
        assertTrue(original.contentEquals(archive.readBytes()))
        assertTrue(error is ZipErrorException)
    }

    @Test
    fun unzipKeepsNestedNamesAndOverwritesExistingFile() {
        val archive = File(root, "group.zip")
        ZipOutputStream(archive.outputStream()).use { zip ->
            zip.putNextEntry(ZipEntry("sub/a.txt"))
            zip.write("new".toByteArray())
            zip.putNextEntry(ZipEntry("sub/empty"))
        }
        val sub = File(target, "sub").apply { check(mkdir()) }
        File(sub, "a.txt").writeText("original")

        FileArchive.unzip(context, archive.path, Uri.fromFile(target).toString(), job)

        assertEquals(listOf("a.txt", "empty"), sub.list()!!.sorted())
        assertEquals("new", File(sub, "a.txt").readText())
        assertEquals("", File(sub, "empty").readText())
    }
}

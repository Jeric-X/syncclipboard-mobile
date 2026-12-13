package expo.modules.nativeutil

import android.content.Context
import android.net.Uri
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.nio.channels.Channels

/** 普通 URI 复制、可取消的本地复制和目录导出。 */
internal object FileCopy {
    fun toDirectory(
        context: Context?, srcUri: String, directoryUri: String,
        fileName: String, overwrite: Boolean, job: NativeJob
    ): String {
        try {
            val path = resolveFilePath(srcUri)
            val src = File(path)
            if (!src.exists()) {
                throw FileNotFoundException(path)
            }
            val resolvedName = fileName.ifEmpty { src.name }
            context ?: throw CodedException("Context not available")
            val root = WritableLocation.fromUri(context, Uri.parse(directoryUri), src)
                ?: throw CodedException("Destination directory does not exist: $directoryUri")

            // createFile 内部自动处理 SAF → MediaStore 回退
            // overwrite=false 且同名文件存在时抛出 IOException
            val output = root.createFile(resolvedName, guessMimeType(resolvedName), overwrite)

            output.use { out ->
                var lastReportTime = 0L
                copyChunks(src, out, job) { copied, size ->
                    val now = System.currentTimeMillis()
                    if (now - lastReportTime >= 500) {
                        lastReportTime = now
                        job.report(copied.toDouble() / size, copied, size)
                    }
                }
            }

            job.stopAcceptingCancellation()
            val size = src.length()
            job.report(1.0, size, size)
            return "success"
        } catch (e: CodedException) {
            throw e
        } catch (e: Exception) {
            NativeLogger.e("NativeCopyFileToDirectory", "Copy file failed", e)
            throw CodedException(e.message ?: "Unknown error")
        }
    }

    fun toUri(context: Context?, srcUri: String, destUri: String) {
        val path = resolveFilePath(srcUri)
        val src = File(path)
        if (!src.exists()) {
            throw FileNotFoundException(path)
        }
        val output = context?.contentResolver?.openOutputStream(Uri.parse(destUri))
            ?: throw OpenFailedException(destUri)
        output.use { copyChunks(src, it) }
    }

    fun local(srcUri: String, destUri: String, job: NativeJob): String {
        try {
            val dest = Uri.parse(destUri)
            if (dest.scheme != "file" || dest.path == null) {
                throw CopyErrorException("Cancellable copy requires a local file destination")
            }
            val source = File(resolveFilePath(srcUri))
            val destination = File(dest.path!!)
            job.checkCancelled()
            if (!source.isFile) {
                throw FileNotFoundException(source.path)
            }
            val temporary = File.createTempFile(".copy-", ".tmp", destination.absoluteFile.parentFile)
            try {
                FileOutputStream(temporary).use { copyChunks(source, it, job) }
                job.commitFile(temporary, destination)
            } finally {
                temporary.delete()
            }
            return "success"
        } catch (e: CodedException) {
            throw e
        } catch (e: Exception) {
            throw CopyErrorException(e.message ?: "Copy failed", e)
        }
    }

    private fun copyChunks(
        source: File,
        output: OutputStream,
        job: NativeJob? = null,
        progress: ((Long, Long) -> Unit)? = null
    ) {
        FileInputStream(source).channel.use { input ->
            val destination = Channels.newChannel(output)
            val size = input.size()
            var copied = 0L
            while (copied < size) {
                job?.checkCancelled()
                val count = input.transferTo(copied, minOf(size - copied, CHUNK_SIZE.toLong()), destination)
                if (count == 0L) {
                    throw IOException("Source ended before the copy completed")
                }
                copied += count
                progress?.invoke(copied, size)
            }
        }
    }
}

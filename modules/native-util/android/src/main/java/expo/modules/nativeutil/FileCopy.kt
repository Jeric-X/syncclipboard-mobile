package expo.modules.nativeutil

import android.content.Context
import android.net.Uri
import android.os.SystemClock
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.OutputStream
import java.nio.channels.Channels

/** 本地文件和目录导出共用取消、分块复制和进度，目标决定如何提交。 */
internal object FileCopy {
    fun toDirectory(
        context: Context?, srcUri: String, directoryUri: String,
        fileName: String, overwrite: Boolean, job: NativeJob
    ): String = copy(srcUri, job) { source ->
        val uri = Uri.parse(directoryUri)
        val name = fileName.ifEmpty { source.name }
        if (name == "." || name == ".." || '/' in name || '\u0000' in name) {
            throw CopyErrorException("Invalid file name")
        }
        // 新建文件沿用目录的同名保护，SAF 和 MediaStore 通过提供方打开输出流。
        if (!overwrite || uri.scheme == "content") {
            context ?: throw CodedException("Context not available")
            val root = WritableLocation.fromUri(context, uri, source)
                ?: throw CodedException("Destination directory does not exist: $directoryUri")
            job.checkCancelled()
            root.createFile(name, guessMimeType(name), overwrite).use { copyChunks(source, it, job) }
        } else {
            val directory = File(uri.path ?: throw CopyErrorException("Invalid destination directory"))
            val destination = File(directory, name)
            checkExportTarget(source, destination)
            writeLocal(source, destination, job)
        }
    }

    // 和目录写入策略一样，拒绝覆盖符号链接和源文件的硬链接。
    private fun checkExportTarget(source: File, destination: File) {
        val target = try {
            Os.lstat(destination.path)
        } catch (e: ErrnoException) {
            if (e.errno == OsConstants.ENOENT) {
                return
            }
            throw e
        }
        if (!OsConstants.S_ISREG(target.st_mode)) {
            throw IOException("Not a regular file: ${destination.name}")
        }
        val src = Os.stat(source.path)
        if (src.st_dev == target.st_dev && src.st_ino == target.st_ino) {
            throw IOException("Cannot overwrite source file: ${destination.name}")
        }
    }

    fun local(srcUri: String, destUri: String, job: NativeJob): String = copy(srcUri, job) { source ->
        val dest = Uri.parse(destUri)
        val path = dest.path
        if (dest.scheme != "file" || path == null) {
            throw CopyErrorException("Copy requires a local file destination")
        }
        writeLocal(source, File(path), job)
    }

    private fun writeLocal(source: File, destination: File, job: NativeJob): Long {
        val temporary = File.createTempFile(".copy-", ".tmp", destination.absoluteFile.parentFile)
        try {
            val copied = temporary.outputStream().use { copyChunks(source, it, job) }
            job.commitFile(temporary, destination)
            return copied
        } finally {
            temporary.delete()
        }
    }

    private fun copy(srcUri: String, job: NativeJob, write: (File) -> Long): String {
        try {
            job.checkCancelled()
            val source = File(resolveFilePath(srcUri))
            if (!source.isFile) {
                throw FileNotFoundException(source.path)
            }
            val copied = write(source)
            // 关闭输出流并提交成功后才报告完成，空文件也只报告一次。
            job.stopAcceptingCancellation()
            job.report(1.0, copied, copied)
            return "success"
        } catch (e: CodedException) {
            throw e
        } catch (e: Exception) {
            throw CopyErrorException(e.message ?: "Copy failed", e)
        }
    }

    private fun copyChunks(source: File, output: OutputStream, job: NativeJob): Long {
        FileInputStream(source).channel.use { input ->
            val destination = Channels.newChannel(output)
            val size = input.size()
            var copied = 0L
            var nextReport = 0L
            while (copied < size) {
                job.checkCancelled()
                val count = input.transferTo(copied, minOf(size - copied, CHUNK_SIZE.toLong()), destination)
                if (count == 0L) {
                    throw IOException("Source ended before the copy completed")
                }
                copied += count
                val now = SystemClock.elapsedRealtime()
                if (copied < size && now >= nextReport) {
                    job.report(copied.toDouble() / size, copied, size)
                    nextReport = now + 500
                }
            }
            return copied
        }
    }
}

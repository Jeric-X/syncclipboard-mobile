package expo.modules.nativeutil

import android.system.Os
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

/** 每个任务独立持有取消标志，文件替换与 cancelJob 使用同一把锁。 */
internal class NativeJob(
    val id: String,
    val cancelFlag: AtomicBoolean,
    val stopAcceptingCancellation: () -> Unit,
    val report: (progress: Double, bytes: Long, total: Long) -> Unit
) {
    fun checkCancelled() {
        if (cancelFlag.get()) {
            throw CancelledException()
        }
    }

    fun commitFile(temporary: File, destination: File) {
        synchronized(cancelFlag) {
            checkCancelled()
            Os.rename(temporary.path, destination.path)
        }
    }
}

class JobNotFoundException(jobId: String) : CodedException("Job not found: $jobId")

class FileNotFoundException(path: String) : CodedException("File not found: $path")

class OpenFailedException(uri: String) : CodedException("Cannot open output stream for: $uri")

class CopyErrorException(message: String, cause: Throwable? = null) : CodedException(message, cause)

class HashErrorException(message: String, cause: Throwable? = null) : CodedException(message, cause)

class CancelledException : CodedException("Operation was cancelled")

class HttpErrorException(statusCode: Int, body: String) : CodedException("HTTP $statusCode: $body")

class UploadErrorException(message: String, cause: Throwable? = null) : CodedException(message, cause)

class DownloadErrorException(message: String, cause: Throwable? = null) : CodedException(message, cause)

class UnexpectedResultException(type: String) : CodedException("Unexpected result type: $type")

class WaitForJobException(message: String, cause: Throwable? = null) : CodedException(message, cause)

class ZipErrorException(message: String, cause: Throwable? = null) : CodedException(message, cause)

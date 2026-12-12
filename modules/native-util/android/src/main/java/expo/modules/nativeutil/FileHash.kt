package expo.modules.nativeutil

import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest
import java.util.Base64

/** 文件按块读取，只有 SHA-256 向 JS 报告进度。 */
internal object FileHash {
    fun stringMD5Base64(data: String): String {
        val digest = MessageDigest.getInstance("MD5")
        val hashBytes = digest.digest(data.toByteArray(Charsets.UTF_8))
        return Base64.getEncoder().encodeToString(hashBytes)
    }

    fun md5Base64(uri: String, job: NativeJob): String =
        calculate(uri, "MD5", job) { Base64.getEncoder().encodeToString(it) }

    fun sha256(uri: String, job: NativeJob): String =
        calculate(uri, "SHA-256", job) { bytes ->
            bytes.joinToString("") { "%02x".format(it) }.uppercase()
        }

    private fun calculate(uri: String, algorithm: String, job: NativeJob, encode: (ByteArray) -> String): String {
        try {
            val path = resolveFilePath(uri)
            val file = File(path)
            if (!file.exists()) {
                throw FileNotFoundException(path)
            }

            val total = if (algorithm == "SHA-256") file.length() else 0L
            val digest = MessageDigest.getInstance(algorithm)
            val buffer = ByteArray(CHUNK_SIZE)
            var bytesRead = 0L
            FileInputStream(file).use { stream ->
                while (true) {
                    val read = stream.read(buffer)
                    if (read == -1) {
                        break
                    }
                    job.checkCancelled()
                    digest.update(buffer, 0, read)
                    bytesRead += read
                    if (total > 0) {
                        job.report(bytesRead.toDouble() / total, bytesRead, total)
                    }
                }
            }
            job.stopAcceptingCancellation()
            job.checkCancelled()
            return encode(digest.digest())
        } catch (e: CodedException) {
            throw e
        } catch (e: Exception) {
            throw HashErrorException(e.message ?: "Unknown error", e)
        }
    }
}

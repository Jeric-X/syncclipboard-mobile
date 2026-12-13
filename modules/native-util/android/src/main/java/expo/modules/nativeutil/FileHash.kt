package expo.modules.nativeutil

import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.io.FileInputStream
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.util.Base64
import org.json.JSONTokener

/** 文件按块读取，SHA-256 和 MD5 共用取消检查和字节进度。 */
internal object FileHash {
    fun stringMD5Base64(data: String): String {
        val digest = MessageDigest.getInstance("MD5")
        val hashBytes = digest.digest(data.toByteArray(Charsets.UTF_8))
        return Base64.getEncoder().encodeToString(hashBytes)
    }

    /** 分块编码，摘要与长度共用同一批 UTF-8 字节。 */
    fun textSHA256(value: String, escaped: Boolean, job: NativeJob): String {
        job.checkCancelled()
        val text = if (escaped) JSONTokener(value).nextValue() as String else value
        val encoder = Charsets.UTF_8.newEncoder()
            .onMalformedInput(CodingErrorAction.REPLACE)
            .replaceWith("\uFFFD".toByteArray(Charsets.UTF_8))
        val digest = MessageDigest.getInstance("SHA-256")
        var byteLength = 0L
        var start = 0
        while (start < text.length) {
            job.checkCancelled()
            var end = start + minOf(text.length - start, 16 * 1024)
            // 每块独立完成编码和 flush，避免切开跨块的代理对。
            if (end < text.length && text[end - 1].isHighSurrogate()) {
                end--
            }
            val bytes = encoder.encode(CharBuffer.wrap(text, start, end))
            byteLength += bytes.remaining()
            digest.update(bytes)
            start = end
        }
        job.checkCancelled()
        val hash = digest.digest().joinToString("") { "%02X".format(it) }
        return "$hash:$byteLength"
    }

    fun md5Base64(uri: String, job: NativeJob): String =
        calculate(uri, "MD5", job) { Base64.getEncoder().encodeToString(it) }

    fun sha256(uri: String, job: NativeJob): String =
        calculate(uri, "SHA-256", job) { bytes ->
            bytes.joinToString("") { "%02x".format(it) }.uppercase()
        }

    private fun calculate(uri: String, algorithm: String, job: NativeJob, encode: (ByteArray) -> String): String {
        try {
            job.checkCancelled()
            val path = resolveFilePath(uri)
            val file = File(path)
            if (!file.exists()) {
                throw FileNotFoundException(path)
            }

            val total = file.length()
            val digest = MessageDigest.getInstance(algorithm)
            val buffer = ByteArray(CHUNK_SIZE)
            var bytesRead = 0L
            FileInputStream(file).use { stream ->
                while (true) {
                    job.checkCancelled()
                    val read = stream.read(buffer)
                    if (read == -1) {
                        break
                    }
                    job.checkCancelled()
                    digest.update(buffer, 0, read)
                    bytesRead += read
                    if (total == 0L) {
                        job.report(0.0, bytesRead, 0L)
                    } else if (bytesRead < total) {
                        job.report(bytesRead.toDouble() / total, bytesRead, total)
                    }
                }
            }
            job.checkCancelled()
            val result = encode(digest.digest())
            job.checkCancelled()
            job.report(1.0, bytesRead, bytesRead)
            return result
        } catch (e: CodedException) {
            throw e
        } catch (e: Exception) {
            throw HashErrorException(e.message ?: "Unknown error", e)
        }
    }
}

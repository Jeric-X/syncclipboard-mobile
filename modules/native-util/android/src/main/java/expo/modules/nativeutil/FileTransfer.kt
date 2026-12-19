package expo.modules.nativeutil

import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.security.DigestInputStream
import java.security.MessageDigest
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink

/** 传输保持一次性流式请求，阻塞读写的取消由 AttachmentCalls 执行。 */
internal class FileTransfer(private val calls: AttachmentCalls) {
    fun upload(url: String, headers: Map<String, String>, fileUri: String, job: NativeJob): String =
        uploadRequest(url, headers, "PUT", job) {
            val file = uploadFile(fileUri)
            val type = headers.entries.firstOrNull { it.key.equals("Content-Type", true) }?.value
            streamingBody(file.length(), type) { output ->
                FileInputStream(file).use { input ->
                    val total = file.length()
                    val written = stream(input, output, total, job)
                    output.flush()
                    job.report(if (total > 0) 1.0 else -1.0, written, total)
                }
            }
        }

    fun uploadMultipart(
        url: String, headers: Map<String, String>, fields: Map<String, String>,
        fileUri: String?, job: NativeJob
    ): String = uploadRequest(url, headers, "POST", job) {
        val file = fileUri?.let { uploadFile(it) }
        val boundary = "----NativeUtilFormBoundary${System.currentTimeMillis()}"
        fun field(name: String, value: String) =
            "--$boundary\r\nContent-Disposition: form-data; name=\"$name\"\r\n\r\n$value\r\n".toByteArray(Charsets.UTF_8)

        val fieldBytes = fields.entries.sumOf { (name, value) -> field(name, value).size.toLong() }
        val header = if (file != null) {
            ("--$boundary\r\nContent-Disposition: form-data; name=\"data\"; filename=\"${file.name}\"\r\n" +
                "Content-Type: application/octet-stream\r\n\r\n").toByteArray(Charsets.UTF_8)
        } else {
            byteArrayOf()
        }
        val suffix = (if (file == null) "--$boundary--\r\n" else "\r\n--$boundary--\r\n")
            .toByteArray(Charsets.UTF_8)
        val prefixSize = fieldBytes + header.size
        val length = prefixSize + (file?.length() ?: 0L) + suffix.size
        streamingBody(length, "multipart/form-data; boundary=$boundary") { output ->
            for ((name, value) in fields) {
                output.write(field(name, value))
            }
            if (file != null) {
                output.write(header)
                FileInputStream(file).use { input ->
                    stream(input, output, length, job, prefixSize)
                }
            }
            output.write(suffix)
            output.flush()
            job.report(1.0, length, length)
        }
    }

    private fun uploadFile(uri: String): File {
        val path = resolveFilePath(uri)
        val file = File(path)
        if (!file.exists()) {
            throw FileNotFoundException(path)
        }
        return file
    }

    private fun uploadRequest(
        url: String, headers: Map<String, String>, method: String, job: NativeJob, body: () -> RequestBody
    ): String {
        try {
            calls.execute(job.id, url, headers, method, body(), job.cancelFlag).use { response ->
                requireSuccess(response)
            }
            return "success"
        } catch (e: FileNotFoundException) {
            job.stopAcceptingCancellation()
            throw e
        } catch (e: Exception) {
            job.checkCancelled()
            if (e is HttpErrorException) {
                throw e
            }
            throw UploadErrorException(e.message ?: "Unknown error", e)
        }
    }

    private fun expectedHash(response: Response, header: String): String? {
        val values = response.headers(header)
        if (values.isEmpty()) {
            return null
        }
        val value = values.singleOrNull()
        if (value == null || !value.matches(Regex("[0-9A-Fa-f]{64}"))) {
            throw IOException("Invalid SHA-256 header: $header")
        }
        return value
    }

    fun download(
        url: String, headers: Map<String, String>, fileUri: String, sha256Header: String?, job: NativeJob
    ): String {
        var staging: File? = null
        try {
            val path = resolveFilePath(fileUri)
            val file = File(path).absoluteFile
            val parentDir = file.parentFile

            if (parentDir != null && !parentDir.exists()) {
                parentDir.mkdirs()
            }

            val temporary = File.createTempFile(".syncclipboard-download-", ".tmp", parentDir)
            staging = temporary
            calls.execute(job.id, url, headers, "GET", null, job.cancelFlag).use { response ->
                requireSuccess(response)
                val body = checkNotNull(response.body)
                val expected = sha256Header?.let { expectedHash(response, it) }
                val digest = expected?.let { MessageDigest.getInstance("SHA-256") }
                val input = if (digest == null) body.byteStream() else DigestInputStream(body.byteStream(), digest)
                job.checkCancelled()
                temporary.outputStream().use { output ->
                    val total = body.contentLength()
                    val read = stream(input, output, total, job)
                    output.flush()
                    if (digest != null) {
                        val actual = digest.digest().joinToString("") { "%02X".format(it) }
                        if (!actual.equals(expected, ignoreCase = true)) {
                            throw IOException("Downloaded file SHA-256 hash mismatch")
                        }
                    }
                    job.report(if (total > 0) 1.0 else -1.0, read, total)
                }
            }
            job.commitFile(temporary, file)
            return "success"
        } catch (e: Exception) {
            runCatching { staging?.delete() }
            job.checkCancelled()
            if (e is HttpErrorException) {
                throw e
            }
            throw DownloadErrorException(e.message ?: "Unknown error", e)
        }
    }

    private fun stream(
        input: InputStream, output: OutputStream, total: Long, job: NativeJob, initial: Long = 0L
    ): Long {
        val buffer = ByteArray(STREAM_BUFFER_SIZE)
        var bytes = initial
        var lastReportTime = 0L
        while (true) {
            val read = input.read(buffer)
            if (read == -1) {
                return bytes
            }
            job.checkCancelled()
            output.write(buffer, 0, read)
            bytes += read
            val now = System.currentTimeMillis()
            if (now - lastReportTime >= 1000) {
                lastReportTime = now
                val progress = if (total > 0) bytes.toDouble() / total else -1.0
                job.report(progress, bytes, total)
            }
        }
    }

    private fun streamingBody(length: Long, type: String?, write: (OutputStream) -> Unit) = object : RequestBody() {
        override fun contentLength() = length
        override fun contentType() = type?.toMediaTypeOrNull()
        override fun isOneShot() = true
        override fun writeTo(sink: BufferedSink) = write(sink.outputStream())
    }

    private fun requireSuccess(response: Response) {
        if (!response.isSuccessful) {
            val message = try { response.body?.string().orEmpty() } catch (_: IOException) { "" }
            throw HttpErrorException(response.code, message)
        }
    }
}

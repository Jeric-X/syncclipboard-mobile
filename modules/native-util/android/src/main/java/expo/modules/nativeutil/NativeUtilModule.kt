package expo.modules.nativeutil

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.os.PowerManager
import android.provider.DocumentsContract
import android.provider.Settings
import android.system.Os
import android.webkit.MimeTypeMap
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import androidx.core.content.FileProvider
import androidx.documentfile.provider.DocumentFile
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink
import java.nio.channels.Channels
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import java.util.zip.CheckedInputStream
import java.util.zip.CRC32
import java.util.zip.ZipFile
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class NativeUtilModule : Module() {
    companion object {
        private const val CHUNK_SIZE = 4 * 1024 * 1024
        private const val UPLOAD_BUFFER_SIZE = 8 * 1024
        private const val EVENT_HASH_PROGRESS = "onHashProgress"
        private const val EVENT_UPLOAD_PROGRESS = "onUploadProgress"
        private const val EVENT_DOWNLOAD_PROGRESS = "onDownloadProgress"
        private const val EVENT_ZIP_PROGRESS = "onZipProgress"
        private const val EVENT_COPY_PROGRESS = "onCopyProgress"
        private const val EVENT_NETWORK_CHANGED = "onNetworkChanged"

        private fun guessMimeType(fileName: String): String {
            val extension = fileName.substringAfterLast('.', "").lowercase()
            return if (extension.isNotEmpty()) {
                MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
                    ?: "application/octet-stream"
            } else {
                "application/octet-stream"
            }
        }

        /**
         * Zip Slip 防护：检查 zip 条目名是否安全。
         * 拒绝包含 `..` 路径段、反斜杠、或以 `/` 开头的条目名，
         * 防止恶意 zip 文件通过路径遍历将文件写入目标目录之外。
         */
        private fun isSafeZipEntry(entryName: String): Boolean {
            // 拒绝空名称
            if (entryName.isEmpty()) return false
            // 拒绝绝对路径
            if (entryName.startsWith("/")) return false
            // 拒绝包含反斜杠的路径（zip 规范使用正斜杠）
            if (entryName.contains("\\")) return false
            // 拒绝包含 ".." 路径段的条目，防止路径遍历 (Zip Slip)
            val parts = entryName.split("/")
            for (part in parts) {
                if (part == "..") return false
            }
            return true
        }
    }

    private val executor = Executors.newCachedThreadPool()
    private val cancelFlags = ConcurrentHashMap<String, AtomicBoolean>()
    private val transfers = AttachmentCalls()
    private val pendingJobs = ConcurrentHashMap<String, CompletableFuture<Any>>()
    private val currentNetworkObserver = CurrentNetworkObserver {
        sendEvent(EVENT_NETWORK_CHANGED, mapOf("capturedAt" to System.currentTimeMillis().toDouble()))
    }

    override fun definition() = ModuleDefinition {
        Name("NativeUtilModule")

        View(PreviewStatusBarView::class) {
            Prop("hidden") { view: PreviewStatusBarView, hidden: Boolean ->
                view.setHidden(hidden)
            }
        }

        Events(
            EVENT_HASH_PROGRESS,
            EVENT_UPLOAD_PROGRESS,
            EVENT_DOWNLOAD_PROGRESS,
            EVENT_ZIP_PROGRESS,
            EVENT_COPY_PROGRESS,
            EVENT_NETWORK_CHANGED
        )

        OnStartObserving(EVENT_NETWORK_CHANGED) {
            currentNetworkObserver.start(appContext.reactContext)
        }

        OnStopObserving(EVENT_NETWORK_CHANGED) {
            currentNetworkObserver.stop()
        }

        OnDestroy {
            currentNetworkObserver.stop()
        }

        Function("moveTaskToBack") {
            appContext.currentActivity?.moveTaskToBack(true) ?: false
            true
        }

        Function("getCurrentNetworkInfo") {
            CurrentNetworkInfoReader.read(appContext.reactContext)
        }

        Function("isLocationServicesEnabled") {
            NetworkSettingsHelper.isLocationServicesEnabled(appContext.reactContext)
        }

        Function("openLocationSettings") {
            NetworkSettingsHelper.openLocationSettings(appContext.reactContext)
        }

        Function("showNotification") { options: Map<String, Any?> ->
            val id = (options["id"] as? Number)?.toInt() ?: return@Function false
            val channelId = options["channelId"] as? String ?: return@Function false
            val channelName = options["channelName"] as? String ?: return@Function false
            val title = options["title"] as? String ?: return@Function false
            val content = options["content"] as? String ?: return@Function false
            NotificationHelper.show(
                appContext.reactContext,
                NativeNotificationOptions(
                    id = id,
                    channelId = channelId,
                    channelName = channelName,
                    title = title,
                    content = content,
                    importance = options["importance"] as? String ?: "low",
                    timeoutMs = ((options["timeoutMs"] as? Number)?.toLong() ?: 0L)
                        .coerceAtLeast(0L),
                    autoCancel = options["autoCancel"] as? Boolean ?: true,
                    openApp = options["openApp"] as? Boolean ?: true
                )
            )
        }

        Function("cancelNotification") { id: Int ->
            NotificationHelper.cancel(appContext.reactContext, id)
        }

        /**
         * 重置 expo-sharing 的 pendingPromise 状态。
         * 用于解决 expo-sharing 的 bug：当分享对话框被取消或 Activity 重建时，
         * pendingPromise 不会被清除，导致后续分享请求被拒绝。
         * 会先 reject 旧的 Promise，避免资源泄露。
         *
         * 注意：此方法基于反射访问 expo-sharing 的私有字段 pendingPromise，
         * 升级 expo-sharing 版本可能导致字段名变更或结构变化，从而使此方法失效。
         * 如遇失效，需检查 expo-sharing 源码并更新反射逻辑。
         */
        Function("resetSharingState") {
            try {
                val sharingModule = appContext.registry.getModule("ExpoSharing")
                if (sharingModule == null) {
                    NativeLogger.w("NativeUtilModule", "ExpoSharing module not found")
                    return@Function false
                }

                // 通过反射获取 pendingPromise 字段
                val sharingModuleClass = sharingModule::class.java
                val pendingPromiseField = sharingModuleClass.getDeclaredField("pendingPromise")
                pendingPromiseField.isAccessible = true

                // 先 reject 旧的 Promise，避免永远 pending
                val oldPromise = pendingPromiseField.get(sharingModule) as? Promise
                if (oldPromise != null) {
                    oldPromise.reject("SHARE_CANCELLED", "Share was interrupted", null)
                    NativeLogger.d("NativeUtilModule", "Rejected old pending Promise")
                }

                // 再清除状态
                pendingPromiseField.set(sharingModule, null)
                NativeLogger.d("NativeUtilModule", "ExpoSharing pendingPromise reset to null")
                return@Function true
            } catch (e: Exception) {
                NativeLogger.e("NativeUtilModule", "Failed to reset ExpoSharing state", e)
                return@Function false
            }
        }

        Function("calculateStringMD5Base64") { data: String ->
            val digest = MessageDigest.getInstance("MD5")
            val hashBytes = digest.digest(data.toByteArray(Charsets.UTF_8))
            Base64.getEncoder().encodeToString(hashBytes)
        }

        Function("startCalculateFileMD5Base64") { fileUri: String ->
            val jobId = UUID.randomUUID().toString()
            val cancelFlag = AtomicBoolean(false)
            cancelFlags[jobId] = cancelFlag
            val future = CompletableFuture<Any>()
            pendingJobs[jobId] = future

            executor.submit {
                try {
                    val path = resolveFilePath(fileUri)
                    val file = File(path)

                    if (!file.exists()) {
                        cancelFlags.remove(jobId)
                        future.complete(FileNotFoundException(path))
                        return@submit
                    }

                    val digest = MessageDigest.getInstance("MD5")
                    val buffer = ByteArray(CHUNK_SIZE)

                    FileInputStream(file).use { stream ->
                        var read: Int
                        while (stream.read(buffer).also { read = it } != -1) {
                            if (cancelFlag.get()) {
                                cancelFlags.remove(jobId)
                                future.complete(CancelledException())
                                return@submit
                            }
                            digest.update(buffer, 0, read)
                        }
                    }

                    cancelFlags.remove(jobId)

                    if (cancelFlag.get()) {
                        future.complete(CancelledException())
                        return@submit
                    }

                    val hashBytes = digest.digest()
                    val base64 = Base64.getEncoder().encodeToString(hashBytes)
                    future.complete(base64)
                } catch (e: Exception) {
                    cancelFlags.remove(jobId)
                    future.complete(HashErrorException(e.message ?: "Unknown error", e))
                }
            }

            return@Function jobId
        }

        Function("startCalculateFileHash") { fileUri: String ->
            val jobId = UUID.randomUUID().toString()
            val cancelFlag = AtomicBoolean(false)
            cancelFlags[jobId] = cancelFlag
            val future = CompletableFuture<Any>()
            pendingJobs[jobId] = future

            executor.submit {
                try {
                    val path = resolveFilePath(fileUri)
                    val file = File(path)

                    if (!file.exists()) {
                        cancelFlags.remove(jobId)
                        future.complete(FileNotFoundException(path))
                        return@submit
                    }

                    val totalBytes = file.length()
                    val digest = MessageDigest.getInstance("SHA-256")
                    val buffer = ByteArray(CHUNK_SIZE)
                    var bytesRead = 0L

                    FileInputStream(file).use { stream ->
                        var read: Int
                        while (stream.read(buffer).also { read = it } != -1) {
                            if (cancelFlag.get()) {
                                cancelFlags.remove(jobId)
                                future.complete(CancelledException())
                                return@submit
                            }

                            digest.update(buffer, 0, read)
                            bytesRead += read

                            if (totalBytes > 0) {
                                val progress = bytesRead.toDouble() / totalBytes.toDouble()
                                sendEvent(EVENT_HASH_PROGRESS, mapOf(
                                    "jobId" to jobId,
                                    "progress" to progress,
                                    "bytesRead" to bytesRead.toDouble(),
                                    "totalBytes" to totalBytes.toDouble()
                                ))
                            }
                        }
                    }

                    cancelFlags.remove(jobId)

                    if (cancelFlag.get()) {
                        future.complete(CancelledException())
                        return@submit
                    }

                    val hashBytes = digest.digest()
                    val hashHex = hashBytes.joinToString("") { "%02x".format(it) }.uppercase()
                    future.complete(hashHex)
                } catch (e: Exception) {
                    cancelFlags.remove(jobId)
                    future.complete(HashErrorException(e.message ?: "Unknown error", e))
                }
            }

            return@Function jobId
        }

        AsyncFunction("waitForJob") { jobId: String, promise: Promise ->
            val future = pendingJobs.remove(jobId)
            if (future == null) {
                promise.reject(JobNotFoundException(jobId))
                return@AsyncFunction
            }

            executor.submit {
                try {
                    val result = future.get()
                    when (result) {
                        is String -> promise.resolve(result)
                        is CodedException -> promise.reject(result)
                        else -> promise.reject(UnexpectedResultException(result?.javaClass?.simpleName ?: "null"))
                    }
                } catch (e: Exception) {
                    promise.reject(WaitForJobException(e.message ?: "Unknown error", e))
                }
            }
        }

        AsyncFunction("cancelJob") { jobId: String ->
            cancelFlags[jobId]?.let { flag ->
                synchronized(flag) { flag.set(true) }
            }
            transfers.cancel(jobId)
        }

        Function("startCopyFileToDirectory") { srcUri: String, directoryUri: String, fileName: String, overwrite: Boolean ->
            val jobId = UUID.randomUUID().toString()
            val cancelFlag = AtomicBoolean(false)
            cancelFlags[jobId] = cancelFlag
            val future = CompletableFuture<Any>()
            pendingJobs[jobId] = future

            executor.submit {
                try {
                    val srcPath = resolveFilePath(srcUri)
                    val src = File(srcPath)
                    if (!src.exists()) {
                        cancelFlags.remove(jobId)
                        future.complete(FileNotFoundException(srcPath))
                        return@submit
                    }

                    val resolvedName = fileName.ifEmpty { src.name }

                    val context = appContext.reactContext ?: run {
                        cancelFlags.remove(jobId)
                        future.complete(CodedException("Context not available"))
                        return@submit
                    }

                    val destUri = Uri.parse(directoryUri)
                    val root = WritableLocation.fromUri(context, destUri)
                        ?: run {
                            cancelFlags.remove(jobId)
                            future.complete(CodedException("Destination directory does not exist: $directoryUri"))
                            return@submit
                        }

                    ArchiveOutput.singleFileWrite(destUri, { checkCancellation(cancelFlag) }) {
                        // createFile 内部自动处理 SAF → MediaStore 回退
                        // overwrite=false 且同名文件存在时抛出 IOException
                        val output = root.createFile(resolvedName, guessMimeType(resolvedName), overwrite)

                        output.use { out ->
                            var lastReportTime = 0L
                            copyChunks(src, out, cancelFlag) { copied, size ->
                                val now = System.currentTimeMillis()
                                if (now - lastReportTime >= 500) {
                                    lastReportTime = now
                                    sendEvent(EVENT_COPY_PROGRESS, mapOf(
                                        "jobId" to jobId,
                                        "progress" to copied.toDouble() / size.toDouble(),
                                        "bytesCopied" to copied.toDouble(),
                                        "totalBytes" to size.toDouble()
                                    ))
                                }
                            }
                        }

                    }

                    cancelFlags.remove(jobId)
                    sendEvent(EVENT_COPY_PROGRESS, mapOf(
                        "jobId" to jobId,
                        "progress" to 1.0,
                        "bytesCopied" to src.length().toDouble(),
                        "totalBytes" to src.length().toDouble()
                    ))
                    future.complete("success")
                } catch (e: CancelledException) {
                    cancelFlags.remove(jobId)
                    future.complete(e)
                } catch (e: Exception) {
                    NativeLogger.e("NativeCopyFileToDirectory", "Copy file failed", e)
                    cancelFlags.remove(jobId)
                    future.complete(CodedException(e.message ?: "Unknown error"))
                }
            }

            return@Function jobId
        }

        AsyncFunction("copyFile") { srcUri: String, destUri: String, promise: Promise ->
            executor.submit {
                try {
                    val srcPath = resolveFilePath(srcUri)
                    val src = File(srcPath)
                    if (!src.exists()) {
                        promise.reject(FileNotFoundException(srcPath))
                        return@submit
                    }

                    val dest = Uri.parse(destUri)
                    ArchiveOutput.singleFileWrite(dest, {}) {
                        val output = appContext.reactContext?.contentResolver?.openOutputStream(dest)
                            ?: throw OpenFailedException(destUri)
                        output.use { copyChunks(src, it) }
                    }
                    promise.resolve(null)
                } catch (e: OpenFailedException) {
                    promise.reject(e)
                } catch (e: Exception) {
                    promise.reject(CopyErrorException(e.message ?: "Unknown error", e))
                }
            }
        }

        Function("startCopyFile") { srcUri: String, destUri: String ->
            val jobId = UUID.randomUUID().toString()
            val cancelFlag = AtomicBoolean(false)
            val future = CompletableFuture<Any>()
            cancelFlags[jobId] = cancelFlag
            pendingJobs[jobId] = future
            executor.submit {
                val result = try {
                    val dest = Uri.parse(destUri)
                    if (dest.scheme != "file" || dest.path == null) {
                        throw CopyErrorException("Cancellable copy requires a local file destination")
                    }
                    copyLocalFile(File(resolveFilePath(srcUri)), File(dest.path!!), cancelFlag)
                    "success"
                } catch (e: CodedException) {
                    e
                } catch (e: Exception) {
                    CopyErrorException(e.message ?: "Copy failed", e)
                }
                cancelFlags.remove(jobId)
                future.complete(result)
            }
            jobId
        }

        Function("startZipFiles") { fileUris: List<String>, destUri: String ->
            startArchiveJob { context, flag, report ->
                writeArchive(context, fileUris.map { File(resolveFilePath(it)) }, Uri.parse(destUri), flag, report)
            }
        }

        Function("startUnzipFile") { zipUri: String, destDirUri: String ->
            startArchiveJob { context, flag, report ->
                extractArchive(context, File(resolveFilePath(zipUri)), Uri.parse(destDirUri), flag, report)
            }
        }

        Function("startUploadFile") { url: String, headers: Map<String, String>, fileUri: String ->
            val jobId = UUID.randomUUID().toString()
            val cancelFlag = AtomicBoolean(false)
            cancelFlags[jobId] = cancelFlag
            val future = CompletableFuture<Any>()
            pendingJobs[jobId] = future

            executor.submit {
                try {
                    val path = resolveFilePath(fileUri)
                    val file = File(path)

                    if (!file.exists()) {
                        cancelFlags.remove(jobId)
                        future.complete(FileNotFoundException(path))
                        return@submit
                    }

                    val body = streamingBody(file.length(), headers.entries.firstOrNull { it.key.equals("Content-Type", true) }?.value) { output ->
                        FileInputStream(file).use { input ->
                            val buffer = ByteArray(UPLOAD_BUFFER_SIZE)
                            var read: Int
                            var bytesWritten = 0L
                            val totalBytes = file.length()
                            var lastReportTime = 0L
                            while (input.read(buffer).also { read = it } != -1) {
                                if (cancelFlag.get()) {
                                    throw CancelledException()
                                }
                                output.write(buffer, 0, read)
                                bytesWritten += read

                                val currentTime = System.currentTimeMillis()
                                if (currentTime - lastReportTime >= 1000) {
                                    lastReportTime = currentTime
                                    val progress = if (totalBytes > 0) {
                                        bytesWritten.toDouble() / totalBytes.toDouble()
                                    } else {
                                        -1.0
                                    }
                                    sendEvent(EVENT_UPLOAD_PROGRESS, mapOf(
                                        "jobId" to jobId,
                                        "progress" to progress,
                                        "bytesWritten" to bytesWritten.toDouble(),
                                        "totalBytes" to totalBytes.toDouble()
                                    ))
                                }
                            }
                            output.flush()

                            val progress = if (totalBytes > 0) 1.0 else -1.0
                            sendEvent(EVENT_UPLOAD_PROGRESS, mapOf(
                                "jobId" to jobId,
                                "progress" to progress,
                                "bytesWritten" to bytesWritten.toDouble(),
                                "totalBytes" to totalBytes.toDouble()
                            ))
                        }
                    }

                    transfers.execute(jobId, url, headers, "PUT", body, cancelFlag).use { response ->
                        requireSuccess(response)
                    }
                    future.complete("success")
                } catch (e: Exception) {
                    future.complete(when {
                        cancelFlag.get() -> CancelledException()
                        e is HttpErrorException -> e
                        else -> UploadErrorException(e.message ?: "Unknown error", e)
                    })
                } finally {
                    transfers.finish(jobId)
                    cancelFlags.remove(jobId)
                }
            }

            return@Function jobId
        }

        Function("startDownloadFile") { url: String, headers: Map<String, String>, fileUri: String ->
            val jobId = UUID.randomUUID().toString()
            val cancelFlag = AtomicBoolean(false)
            cancelFlags[jobId] = cancelFlag
            val future = CompletableFuture<Any>()
            pendingJobs[jobId] = future

            executor.submit {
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
                    transfers.execute(jobId, url, headers, "GET", null, cancelFlag).use { response ->
                        requireSuccess(response)
                        val body = checkNotNull(response.body)
                        val input = body.byteStream()
                        if (cancelFlag.get()) {
                            throw CancelledException()
                        }
                        temporary.outputStream().use { output ->
                            val buffer = ByteArray(UPLOAD_BUFFER_SIZE)
                            var read: Int
                            var bytesRead = 0L
                            val totalBytes = body.contentLength()
                            var lastReportTime = 0L
                            while (input.read(buffer).also { read = it } != -1) {
                                if (cancelFlag.get()) {
                                    throw CancelledException()
                                }
                                output.write(buffer, 0, read)
                                bytesRead += read

                                val currentTime = System.currentTimeMillis()
                                if (currentTime - lastReportTime >= 1000) {
                                    lastReportTime = currentTime
                                    val progress = if (totalBytes > 0) {
                                        bytesRead.toDouble() / totalBytes.toDouble()
                                    } else {
                                        -1.0
                                    }
                                    sendEvent(EVENT_DOWNLOAD_PROGRESS, mapOf(
                                        "jobId" to jobId,
                                        "progress" to progress,
                                        "bytesRead" to bytesRead.toDouble(),
                                        "totalBytes" to totalBytes.toDouble()
                                    ))
                                }
                            }
                            output.flush()

                            val progress = if (totalBytes > 0) 1.0 else -1.0
                            sendEvent(EVENT_DOWNLOAD_PROGRESS, mapOf(
                                "jobId" to jobId,
                                "progress" to progress,
                                "bytesRead" to bytesRead.toDouble(),
                                "totalBytes" to totalBytes.toDouble()
                            ))
                        }
                    }

                    publishLocalFile(temporary, file, cancelFlag)
                    future.complete("success")
                } catch (e: Exception) {
                    runCatching { staging?.delete() }
                    future.complete(when {
                        cancelFlag.get() -> CancelledException()
                        e is HttpErrorException -> e
                        else -> DownloadErrorException(e.message ?: "Unknown error", e)
                    })
                } finally {
                    transfers.finish(jobId)
                    cancelFlags.remove(jobId)
                }
            }

            return@Function jobId
        }

        Function("startUploadMultipart") { url: String, headers: Map<String, String>, formFields: Map<String, String>, fileUri: String? ->
            val jobId = UUID.randomUUID().toString()
            val cancelFlag = AtomicBoolean(false)
            cancelFlags[jobId] = cancelFlag
            val future = CompletableFuture<Any>()
            pendingJobs[jobId] = future

            executor.submit {
                try {
                    val boundary = "----NativeUtilFormBoundary${System.currentTimeMillis()}"
                    val CRLF = "\r\n"
                    val boundaryBytes = "--$boundary".toByteArray(Charsets.UTF_8)
                    val endBoundary = "--$boundary--$CRLF".toByteArray(Charsets.UTF_8)

                    // 计算总内容长度
                    var contentLength = 0L
                    for ((name, value) in formFields) {
                        val partHeader = "Content-Disposition: form-data; name=\"$name\"$CRLF$CRLF$value$CRLF"
                        contentLength += boundaryBytes.size + CRLF.length + partHeader.toByteArray(Charsets.UTF_8).size
                    }

                    var file: File? = null
                    var filePartHeader: String? = null

                    if (fileUri != null) {
                        val path = resolveFilePath(fileUri)
                        file = File(path)

                        if (!file.exists()) {
                            cancelFlags.remove(jobId)
                            future.complete(FileNotFoundException(path))
                            return@submit
                        }

                        val fileName = file.name
                        filePartHeader = "Content-Disposition: form-data; name=\"data\"; filename=\"$fileName\"${CRLF}Content-Type: application/octet-stream${CRLF}${CRLF}"
                        contentLength += boundaryBytes.size + CRLF.length + filePartHeader.toByteArray(Charsets.UTF_8).size
                        contentLength += file.length()
                        contentLength += CRLF.length + endBoundary.size
                    } else {
                        contentLength += endBoundary.size
                    }

                    var totalBytesWritten = 0L
                    var lastReportTime = 0L

                    val body = streamingBody(contentLength, "multipart/form-data; boundary=$boundary") { output ->
                        fun writePart(name: String, value: String) {
                            val partHeader = "Content-Disposition: form-data; name=\"$name\"$CRLF$CRLF$value$CRLF"
                            output.write(boundaryBytes)
                            output.write(CRLF.toByteArray(Charsets.UTF_8))
                            output.write(partHeader.toByteArray(Charsets.UTF_8))
                            totalBytesWritten += boundaryBytes.size + CRLF.length + partHeader.toByteArray(Charsets.UTF_8).size
                        }

                        for ((name, value) in formFields) {
                            writePart(name, value)
                        }

                        if (file != null && filePartHeader != null) {
                            output.write(boundaryBytes)
                            output.write(CRLF.toByteArray(Charsets.UTF_8))
                            output.write(filePartHeader.toByteArray(Charsets.UTF_8))
                            totalBytesWritten += boundaryBytes.size + CRLF.length + filePartHeader.toByteArray(Charsets.UTF_8).size

                            FileInputStream(file).use { input ->
                                val buffer = ByteArray(UPLOAD_BUFFER_SIZE)
                                var read: Int
                                while (input.read(buffer).also { read = it } != -1) {
                                    if (cancelFlag.get()) {
                                        throw CancelledException()
                                    }
                                    output.write(buffer, 0, read)
                                    totalBytesWritten += read

                                    val currentTime = System.currentTimeMillis()
                                    if (currentTime - lastReportTime >= 1000) {
                                        lastReportTime = currentTime
                                        val progress = if (contentLength > 0) {
                                            totalBytesWritten.toDouble() / contentLength.toDouble()
                                        } else {
                                            -1.0
                                        }
                                        sendEvent(EVENT_UPLOAD_PROGRESS, mapOf(
                                            "jobId" to jobId,
                                            "progress" to progress,
                                            "bytesWritten" to totalBytesWritten.toDouble(),
                                            "totalBytes" to contentLength.toDouble()
                                        ))
                                    }
                                }
                            }

                            output.write(CRLF.toByteArray(Charsets.UTF_8))
                            totalBytesWritten += CRLF.length
                        }

                        output.write(endBoundary)
                        output.flush()
                        totalBytesWritten += endBoundary.size

                        sendEvent(EVENT_UPLOAD_PROGRESS, mapOf(
                            "jobId" to jobId,
                            "progress" to 1.0,
                            "bytesWritten" to contentLength.toDouble(),
                            "totalBytes" to contentLength.toDouble()
                        ))
                    }

                    transfers.execute(jobId, url, headers, "POST", body, cancelFlag).use { response ->
                        requireSuccess(response)
                    }
                    future.complete("success")
                } catch (e: Exception) {
                    future.complete(when {
                        cancelFlag.get() -> CancelledException()
                        e is HttpErrorException -> e
                        else -> UploadErrorException(e.message ?: "Unknown error", e)
                    })
                } finally {
                    transfers.finish(jobId)
                    cancelFlags.remove(jobId)
                }
            }

            return@Function jobId
        }

        Function("isIgnoringBatteryOptimizations") {
            val context = appContext.reactContext ?: return@Function false
            val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
                ?: return@Function false
            pm.isIgnoringBatteryOptimizations(context.packageName)
        }

        Function("requestIgnoreBatteryOptimizations") {
            val context = appContext.reactContext ?: return@Function false
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:${context.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            try {
                context.startActivity(intent)
                true
            } catch (_: Exception) {
                false
            }
        }

        Function("setExcludeFromRecents") { exclude: Boolean ->
            val activity = appContext.currentActivity ?: return@Function false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                val am = activity.getSystemService(Context.ACTIVITY_SERVICE) as? android.app.ActivityManager
                    ?: return@Function false
                am.appTasks.firstOrNull()?.setExcludeFromRecents(exclude)
                true
            } else {
                false
            }
        }

        Function("getSupportedAbis") {
            Build.SUPPORTED_ABIS.toList()
        }

        // 通过 Context 定位旧库，不依赖用户编号、包名或硬编码沙盒路径。
        Function("getLegacyHistoryDatabasePath") {
            val context = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
            val database = context.getDatabasePath("RKStorage")
            if (database.exists()) Uri.fromFile(database).toString() else null
        }

        AsyncFunction("saveClipboardImageToFile") { destDirPath: String, promise: Promise ->
            executor.submit {
                try {
                    val context = appContext.reactContext
                    if (context == null) {
                        promise.resolve(null)
                        return@submit
                    }
                    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    if (clipboard == null) {
                        promise.resolve(null)
                        return@submit
                    }
                    val clip = clipboard.primaryClip
                    if (clip == null || clip.itemCount == 0) {
                        promise.resolve(null)
                        return@submit
                    }
                    val item = clip.getItemAt(0)
                    val uri = item.uri
                    if (uri == null) {
                        promise.resolve(null)
                        return@submit
                    }
                    val mimeType = context.contentResolver.getType(uri)
                    if (mimeType == null || !mimeType.startsWith("image/")) {
                        promise.resolve(null)
                        return@submit
                    }
                    val inputStream = context.contentResolver.openInputStream(uri)
                    if (inputStream == null) {
                        promise.resolve(null)
                        return@submit
                    }
                    // 根据 mimeType 确定扩展名
                    val ext = when {
                        mimeType.contains("png") -> "png"
                        mimeType.contains("jpeg") || mimeType.contains("jpg") -> "jpg"
                        mimeType.contains("gif") -> "gif"
                        mimeType.contains("webp") -> "webp"
                        mimeType.contains("bmp") -> "bmp"
                        else -> "png"
                    }
                    val dirPath = resolveFilePath(destDirPath)
                    val dir = File(dirPath)
                    dir.mkdirs()
                    val fileName = "tmp_${System.currentTimeMillis()}_${(Math.random() * 100000).toInt()}.$ext"
                    val file = File(dir, fileName)
                    FileOutputStream(file).use { fos ->
                        inputStream.copyTo(fos, bufferSize = 8192)
                    }
                    inputStream.close()
                    // 仅读取尺寸（不分配像素内存）
                    val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeFile(file.absolutePath, opts)
                    promise.resolve(mapOf(
                        "width" to (opts.outWidth),
                        "height" to (opts.outHeight),
                        "filePath" to "file://" + file.absolutePath,
                        "mimeType" to mimeType
                    ))
                } catch (e: Exception) {
                    NativeLogger.e("NativeUtilModule", "saveClipboardImageToFile failed", e)
                    promise.resolve(null)
                }
            }
        }

        AsyncFunction("setClipboardImageFromFile") { fileUri: String, promise: Promise ->
            executor.submit {
                try {
                    val context = appContext.reactContext
                    if (context == null) {
                        NativeLogger.e("NativeUtilModule", "setClipboardImageFromFile: context is null")
                        promise.resolve(false)
                        return@submit
                    }
                    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    if (clipboard == null) {
                        NativeLogger.e("NativeUtilModule", "setClipboardImageFromFile: clipboard is null")
                        promise.resolve(false)
                        return@submit
                    }
                    val srcPath = resolveFilePath(fileUri)
                    val srcFile = File(srcPath)
                    NativeLogger.d("NativeUtilModule", "setClipboardImageFromFile: srcPath=$srcPath exists=${srcFile.exists()} size=${srcFile.length()}")
                    if (!srcFile.exists()) {
                        NativeLogger.e("NativeUtilModule", "setClipboardImageFromFile: src file not found: $srcPath")
                        promise.resolve(false)
                        return@submit
                    }
                    // 推断 mimeType
                    val ext = srcFile.extension.lowercase()
                    val mimeType = when (ext) {
                        "png" -> "image/png"
                        "jpg", "jpeg" -> "image/jpeg"
                        "gif" -> "image/gif"
                        "webp" -> "image/webp"
                        "bmp" -> "image/bmp"
                        else -> "image/png"
                    }
                    // 复制文件到 NativeUtilFileProvider 缓存目录
                    val cacheDir = File(context.cacheDir, ".native_util_clipboard")
                    cacheDir.mkdirs()
                    // 清除旧缓存
                    cacheDir.listFiles()?.forEach { it.delete() }
                    val destFile = File(cacheDir, srcFile.name)
                    srcFile.copyTo(destFile, overwrite = true)
                    NativeLogger.d("NativeUtilModule", "setClipboardImageFromFile: copied to ${destFile.absolutePath} size=${destFile.length()}")
                    // 通过 NativeUtilFileProvider 获取 content:// URI
                    val authority = context.applicationInfo.packageName + ".NativeUtilFileProvider"
                    NativeLogger.d("NativeUtilModule", "setClipboardImageFromFile: authority=$authority")
                    val contentUri = FileProvider.getUriForFile(context, authority, destFile)
                    NativeLogger.d("NativeUtilModule", "setClipboardImageFromFile: contentUri=$contentUri")
                    val clip = ClipData.newUri(context.contentResolver, "image", contentUri)
                    clip.description.extras = android.os.PersistableBundle().apply {
                        putStringArray("android.content.extra.MIME_TYPES", arrayOf(mimeType))
                    }
                    clipboard.setPrimaryClip(clip)
                    promise.resolve(true)
                } catch (e: Exception) {
                    NativeLogger.e("NativeUtilModule", "setClipboardImageFromFile failed", e)
                    promise.resolve(false)
                }
            }
        }

    }

    private fun startArchiveJob(work: (Context, AtomicBoolean, (Long, Long) -> Unit) -> Unit): String {
        val id = UUID.randomUUID().toString()
        val flag = AtomicBoolean()
        val future = CompletableFuture<Any>()
        cancelFlags[id] = flag
        pendingJobs[id] = future
        executor.submit {
            val result = try {
                val context = appContext.reactContext ?: throw IOException("No context available")
                work(context, flag) { bytes, total ->
                    sendEvent(EVENT_ZIP_PROGRESS, mapOf(
                        "jobId" to id, "progress" to when {
                            total > 0 -> bytes.toDouble() / total
                            total == 0L -> 1.0
                            else -> -1.0
                        },
                        "bytesWritten" to bytes.toDouble(), "totalBytes" to total.toDouble()
                    ))
                }
                "success"
            } catch (e: CodedException) {
                e
            } catch (e: Exception) {
                ZipErrorException(e.message ?: "Archive operation failed", e)
            } finally {
                cancelFlags.remove(id)
            }
            future.complete(result)
        }
        return id
    }

    private fun checkCancellation(flag: AtomicBoolean) {
        if (flag.get()) {
            throw CancelledException()
        }
    }

    private class ArchiveProgress(val total: Long, val report: (Long, Long) -> Unit) {
        var bytes = 0L
            private set
        private var nextReport = 0L

        fun advance(count: Int) {
            bytes += count
            val now = SystemClock.elapsedRealtime()
            if (bytes != total && now >= nextReport) {
                report(bytes, total)
                nextReport = now + 500
            }
        }

        fun complete() = report(bytes, bytes)
    }

    internal fun writeArchive(
        context: Context, files: List<File>, destination: Uri,
        cancelFlag: AtomicBoolean, report: (Long, Long) -> Unit
    ) {
        fun checkCancelled() = checkCancellation(cancelFlag)
        checkCancelled()
        val sizes = files.map {
            checkCancelled()
            if (!it.isFile) {
                throw FileNotFoundException(it.path)
            }
            it.length()
        }
        val progress = ArchiveProgress(sizes.sum(), report)
        val target = when (destination.scheme) {
            null, "file" -> File(destination.path ?: destination.toString())
            "content" -> null
            else -> throw OpenFailedException(destination.toString())
        }
        val temp = File.createTempFile(".group-", ".zip", target?.absoluteFile?.parentFile ?: context.cacheDir)
        try {
            val buffer = ByteArray(128 * 1024)
            ZipOutputStream(temp.outputStream().buffered()).use { zip ->
                files.forEachIndexed { index, file ->
                    checkCancelled()
                    zip.putNextEntry(ZipEntry(file.name))
                    // 日志导出也使用此入口。压缩开始时已有的字节，允许日志随后继续追加。
                    var remaining = sizes[index]
                    file.inputStream().use { input ->
                        while (remaining > 0) {
                            checkCancelled()
                            val count = input.read(buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
                            if (count < 0) {
                                throw IOException("Source ended during compression: $file")
                            }
                            zip.write(buffer, 0, count)
                            remaining -= count
                            progress.advance(count)
                        }
                    }
                    zip.closeEntry()
                }
            }
            if (target != null) {
                publishLocalFile(temp, target, cancelFlag)
            } else {
                ArchiveOutput.run(context, destination, ::checkCancelled) { transaction ->
                    transaction.overwrite(destination).use { output ->
                        temp.inputStream().use { transaction.copy(it, output) }
                    }
                }
            }
        } finally {
            temp.delete()
        }
        progress.complete()
    }

    internal fun extractArchive(
        context: Context, zipFile: File, destination: Uri,
        cancelFlag: AtomicBoolean, report: (Long, Long) -> Unit
    ) {
        fun checkCancelled() = checkCancellation(cancelFlag)
        checkCancelled()
        if (!zipFile.isFile) {
            throw FileNotFoundException(zipFile.path)
        }
        val root = if (destination.scheme == "content") {
            DocumentFile.fromTreeUri(context, destination)
        } else {
            DocumentFile.fromFile(File(destination.path ?: destination.toString()))
        } ?: throw IOException("Destination directory does not exist")
        if (!root.isDirectory) {
            throw IOException("Destination is not a directory")
        }
        val downloads = downloadsRelativePath(root.uri)
        ZipFile(zipFile).use { archive ->
            var total = 0L
            var metadata = 0L
            val budget = Runtime.getRuntime().maxMemory() / 8
            for (entry in archive.entries()) {
                checkCancelled()
                if (!isSafeZipEntry(entry.name)) {
                    continue
                }
                // 为每个条目及其隐式父目录预留回滚记录空间，包括零字节文件。
                metadata += 1024L * (1 + entry.name.count { it == '/' }) + 4L * entry.name.length
                if (metadata > budget) {
                    throw IOException("Too many archive entries to roll back safely")
                }
                if (!entry.isDirectory && total >= 0) {
                    total = if (entry.size < 0 || Long.MAX_VALUE - total < entry.size) -1 else total + entry.size
                }
            }
            val progress = ArchiveProgress(total, report)
            ArchiveOutput.run(context, root.uri, ::checkCancelled) { transaction ->
                for (entry in archive.entries()) {
                    checkCancelled()
                    if (!isSafeZipEntry(entry.name)) {
                        continue
                    }
                    if (!entry.isDirectory && entry.name.substringAfterLast('/') == ".") {
                        throw IOException("Invalid file name: ${entry.name}")
                    }
                    val parts = entry.name.split('/').filter { it.isNotEmpty() && it != "." }
                    if (parts.isEmpty()) {
                        continue
                    }
                    val parents = if (entry.isDirectory) parts else parts.dropLast(1)
                    var current: DocumentFile = root
                    for (part in parents) {
                        current = transaction.directory(current, part)
                    }
                    if (entry.isDirectory) {
                        continue
                    }
                    val name = parts.last()
                    val mediaPath = downloads?.let { base -> base + parents.joinToString("") { "$it/" } }
                    val crc = CRC32()
                    val start = progress.bytes
                    CheckedInputStream(archive.getInputStream(entry), crc).use { input ->
                        transaction.file(current, name, guessMimeType(name), mediaPath).use { output ->
                            transaction.copy(input, output, progress::advance)
                        }
                    }
                    if ((entry.size >= 0 && progress.bytes - start != entry.size) || crc.value != entry.crc) {
                        throw IOException("Incomplete or corrupt archive entry: ${entry.name}")
                    }
                }
            }
            progress.complete()
        }
    }

    private fun downloadsRelativePath(uri: Uri): String? {
        if (uri.authority != "com.android.externalstorage.documents" && uri.authority != "com.android.providers.downloads.documents") {
            return null
        }
        val id = DocumentsContract.getDocumentId(uri).trimEnd('/')
        if (id.equals("downloads", true) || id.equals("primary:Download", true)) {
            return ""
        }
        return if (id.startsWith("primary:Download/", true)) id.substringAfter('/') + "/" else null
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

    private fun copyChunks(
        source: File,
        output: OutputStream,
        cancelFlag: AtomicBoolean? = null,
        progress: ((Long, Long) -> Unit)? = null
    ) {
        FileInputStream(source).channel.use { input ->
            val destination = Channels.newChannel(output)
            val size = input.size()
            var copied = 0L
            while (copied < size) {
                if (cancelFlag?.get() == true) {
                    throw CancelledException()
                }
                val count = input.transferTo(copied, minOf(size - copied, CHUNK_SIZE.toLong()), destination)
                if (count == 0L) {
                    throw IOException("Source ended before the copy completed")
                }
                copied += count
                progress?.invoke(copied, size)
            }
        }
    }

    private fun publishLocalFile(temporary: File, target: File, cancelFlag: AtomicBoolean) {
        ArchiveOutput.singleFileWrite(Uri.fromFile(target), { checkCancellation(cancelFlag) }) {
            synchronized(cancelFlag) {
                checkCancellation(cancelFlag)
                Os.rename(temporary.path, target.path)
            }
        }
    }

    private fun copyLocalFile(source: File, destination: File, cancelFlag: AtomicBoolean) {
        if (cancelFlag.get()) {
            throw CancelledException()
        }
        if (!source.isFile) {
            throw FileNotFoundException(source.path)
        }
        val temporary = File.createTempFile(".copy-", ".tmp", destination.absoluteFile.parentFile)
        try {
            FileOutputStream(temporary).use { copyChunks(source, it, cancelFlag) }
            publishLocalFile(temporary, destination, cancelFlag)
        } finally {
            temporary.delete()
        }
    }

    private fun resolveFilePath(fileUri: String): String {
        return if (fileUri.startsWith("file://", ignoreCase = true)) {
            Uri.parse(fileUri).path ?: fileUri.removePrefix("file://")
        } else {
            fileUri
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

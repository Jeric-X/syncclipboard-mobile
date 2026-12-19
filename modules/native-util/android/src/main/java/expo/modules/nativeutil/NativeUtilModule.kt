package expo.modules.nativeutil

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.os.Build
import com.facebook.react.ReactActivity
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Expo 接口和事件注册，以及原生任务的调度、等待、取消与清理。 */
class NativeUtilModule : Module() {
    companion object {
        private const val EVENT_HASH_PROGRESS = "onHashProgress"
        private const val EVENT_UPLOAD_PROGRESS = "onUploadProgress"
        private const val EVENT_DOWNLOAD_PROGRESS = "onDownloadProgress"
        private const val EVENT_ZIP_PROGRESS = "onZipProgress"
        private const val EVENT_COPY_PROGRESS = "onCopyProgress"
        private const val EVENT_NETWORK_CHANGED = "onNetworkChanged"
    }

    private val executor = Executors.newCachedThreadPool()
    private val cancelFlags = ConcurrentHashMap<String, AtomicBoolean>()
    private val calls = AttachmentCalls()
    private val pendingJobs = ConcurrentHashMap<String, CompletableFuture<Any>>()
    private val fileTransfer = FileTransfer(calls)
    private val currentNetworkObserver = CurrentNetworkObserver {
        sendEvent(EVENT_NETWORK_CHANGED, mapOf("capturedAt" to System.currentTimeMillis().toDouble()))
    }

    override fun definition() = ModuleDefinition {
        Name("NativeUtilModule")

        Function("getWidgetAppearance") {
            val context = requireNotNull(appContext.reactContext)
            val prefs = context.getSharedPreferences("QuickWidgets", Context.MODE_PRIVATE)
            val locale = context.resources.configuration.locales[0]
            mapOf(
                "style" to prefs.getString("style", "classic"),
                "artworkRoot" to "file:///android_asset/QuickWidgetArt/",
                "simplifiedChinese" to (locale.language == "zh")
            )
        }

        AsyncFunction("setWidgetStyle") { style: String ->
            val context = requireNotNull(appContext.reactContext)
            require(context.assets.list("QuickWidgetArt")?.contains("$style.webp") == true)
            val prefs = context.getSharedPreferences("QuickWidgets", Context.MODE_PRIVATE)
            check(prefs.edit().putString("style", style).commit())
            // 只向本应用已放在桌面的组件发送显式广播，无需启动 Activity 或 JS。
            val manager = AppWidgetManager.getInstance(context)
            for (info in manager.installedProviders) {
                if (info.provider.packageName != context.packageName) {
                    continue
                }
                val ids = manager.getAppWidgetIds(info.provider)
                if (ids.isNotEmpty()) {
                    context.sendBroadcast(Intent(AppWidgetManager.ACTION_APPWIDGET_UPDATE).apply {
                        component = info.provider
                        putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids)
                    })
                }
            }
        }

        Function("setNativeLogLevel") { severity: Int -> NativeLogger.setLogLevel(severity) }
        Function("collectCrashLogs") { since: Double ->
            appContext.reactContext?.applicationContext?.let { NativeLogger.collectCrashLogs(it, since.toLong()) }
        }
        Function("markLogsCleared") {
            appContext.reactContext?.applicationContext?.let { NativeLogger.markLogsCleared(it) } ?: false
        }
        Function("flushNativeLogs") { NativeLogger.flush() }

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
            // 首页深链任务完成时，当前窗口可能已切换到分享或快捷操作。
            val activity = appContext.currentActivity as? ReactActivity ?: return@Function false
            if (activity.reactActivityDelegate.mainComponentName != "main") {
                return@Function false
            }
            activity.moveTaskToBack(true)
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
            NotificationHelper.show(appContext.reactContext, options)
        }

        Function("cancelNotification") { id: Int ->
            NotificationHelper.cancel(appContext.reactContext, id)
        }

        Function("resetSharingState") {
            SystemActions.resetSharingState { appContext.registry.getModule("ExpoSharing") }
        }

        Function("calculateStringMD5Base64") { data: String ->
            FileHash.stringMD5Base64(data)
        }

        Function("startCalculateFileMD5Base64") { fileUri: String ->
            startJob(EVENT_HASH_PROGRESS) { FileHash.md5Base64(fileUri, it) }
        }

        Function("startCalculateTextHash") { value: String, escaped: Boolean ->
            startJob { FileHash.textSHA256(value, escaped, it) }
        }

        Function("startCalculateFileHash") { fileUri: String ->
            startJob(EVENT_HASH_PROGRESS) { FileHash.sha256(fileUri, it) }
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
            calls.cancel(jobId)
        }

        Function("startCopyFileToDirectory") { srcUri: String, directoryUri: String, fileName: String, overwrite: Boolean ->
            startJob(EVENT_COPY_PROGRESS) {
                FileCopy.toDirectory(appContext.reactContext, srcUri, directoryUri, fileName, overwrite, it)
            }
        }

        Function("startCopyFile") { srcUri: String, destUri: String ->
            startJob(EVENT_COPY_PROGRESS) { FileCopy.local(srcUri, destUri, it) }
        }

        val startZipFiles = { fileUris: List<String>, destUri: String ->
            startJob(EVENT_ZIP_PROGRESS) {
                FileArchive.zip(appContext.reactContext, fileUris, destUri, it)
            }
        }
        Function("startZipFiles", startZipFiles)
        Function("startZipLogFiles", startZipFiles)

        Function("startUnzipFile") { zipUri: String, destDirUri: String ->
            startJob(EVENT_ZIP_PROGRESS) {
                FileArchive.unzip(appContext.reactContext, zipUri, destDirUri, it)
            }
        }

        Function("startUploadFile") { url: String, headers: Map<String, String>, fileUri: String ->
            startTransfer(EVENT_UPLOAD_PROGRESS) { fileTransfer.upload(url, headers, fileUri, it) }
        }

        Function("startDownloadFile") { url: String, headers: Map<String, String>, fileUri: String, sha256Header: String? ->
            startTransfer(EVENT_DOWNLOAD_PROGRESS) { fileTransfer.download(url, headers, fileUri, sha256Header, it) }
        }

        Function("startUploadMultipart") { url: String, headers: Map<String, String>, formFields: Map<String, String>, fileUri: String? ->
            startTransfer(EVENT_UPLOAD_PROGRESS) {
                fileTransfer.uploadMultipart(url, headers, formFields, fileUri, it)
            }
        }

        Function("isIgnoringBatteryOptimizations") {
            SystemActions.isIgnoringBatteryOptimizations(appContext.reactContext)
        }

        Function("requestIgnoreBatteryOptimizations") {
            SystemActions.requestIgnoreBatteryOptimizations(appContext.reactContext)
        }

        Function("setExcludeFromRecents") { exclude: Boolean ->
            SystemActions.setExcludeFromRecents(appContext.currentActivity, exclude)
        }

        Function("getSupportedAbis") {
            Build.SUPPORTED_ABIS.toList()
        }

        Function("getLegacyHistoryDatabasePath") {
            SystemActions.legacyHistoryDatabasePath(appContext.reactContext)
        }

        AsyncFunction("saveClipboardImageToFile") { destDirPath: String, promise: Promise ->
            executor.submit {
                promise.resolve(ClipboardImage.save(appContext.reactContext, destDirPath))
            }
        }

        AsyncFunction("setClipboardImageFromFile") { fileUri: String, promise: Promise ->
            executor.submit {
                promise.resolve(ClipboardImage.set(appContext.reactContext, fileUri))
            }
        }
    }

    private fun startTransfer(event: String, work: (NativeJob) -> String): String =
        startJob(event, calls::finish, work)

    private fun startJob(
        event: String? = null,
        afterCompletion: ((String) -> Unit)? = null,
        work: (NativeJob) -> String
    ): String {
        val id = UUID.randomUUID().toString()
        val flag = AtomicBoolean(false)
        val future = CompletableFuture<Any>()
        cancelFlags[id] = flag
        pendingJobs[id] = future

        val job = NativeJob(id, flag, { cancelFlags.remove(id) }) { progress, bytes, total ->
            if (event != null) {
                reportProgress(event, id, progress, bytes, total)
            }
        }
        executor.submit {
            // 本地任务先结束取消窗口，传输在通知等待方后再释放请求。
            if (afterCompletion == null) {
                val result = runJob(job, work)
                job.stopAcceptingCancellation()
                future.complete(result)
            } else {
                try {
                    future.complete(runJob(job, work))
                } finally {
                    afterCompletion(id)
                    job.stopAcceptingCancellation()
                }
            }
        }
        return id
    }

    // waitForJob 根据结果类型将原生错误直接交给 JS，保留错误码和取消信息。
    private fun runJob(job: NativeJob, work: (NativeJob) -> String): Any = try {
        work(job)
    } catch (e: CodedException) {
        e
    } catch (e: Exception) {
        CodedException(e.message ?: "Unknown error", e)
    }

    private fun reportProgress(event: String, id: String, progress: Double, bytes: Long, total: Long) {
        val field = when (event) {
            EVENT_HASH_PROGRESS, EVENT_DOWNLOAD_PROGRESS -> "bytesRead"
            EVENT_COPY_PROGRESS -> "bytesCopied"
            else -> "bytesWritten"
        }
        sendEvent(event, mapOf(
            "jobId" to id,
            "progress" to progress,
            field to bytes.toDouble(),
            "totalBytes" to total.toDouble()
        ))
    }
}

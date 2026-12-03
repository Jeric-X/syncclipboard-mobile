package expo.modules.nativeutil

import android.content.Context
import android.content.SharedPreferences
import android.os.Environment
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean

/** 先写目标同目录的临时文件，并登记其路径，供进程重启时清理。 */
internal class DownloadStaging private constructor(
    val file: File,
    private val destination: File,
    private val records: SharedPreferences
) {
    companion object {
        private var initialized = false

        @Synchronized
        fun create(context: Context, destination: File, jobId: String): DownloadStaging {
            val records = context.getSharedPreferences("native-download-staging", Context.MODE_PRIVATE)
            if (!initialized) {
                for (path in records.all.keys) {
                    discard(records, File(path))
                }
                initialized = true
            }

            val file = File(destination.parentFile, ".syncclipboard-download-$jobId.tmp")
            if (file == destination || file.exists()) {
                throw IOException("Download staging path already exists: $file")
            }
            val external = Environment.getExternalStorageState(file) != Environment.MEDIA_UNKNOWN
            if (!records.edit().putBoolean(file.path, external).commit()) {
                throw IOException("Cannot register temporary download: $file")
            }
            try {
                if (!file.createNewFile()) {
                    throw IOException("Download staging path already exists: $file")
                }
            } catch (error: IOException) {
                records.edit().remove(file.path).apply()
                throw error
            }
            return DownloadStaging(file, destination, records)
        }

        private fun discard(records: SharedPreferences, file: File) {
            try {
                Os.remove(file.path)
            } catch (error: ErrnoException) {
                if (error.errno != OsConstants.ENOENT) {
                    NativeLogger.w("DownloadStaging", "Could not delete temporary download: $error")
                    return
                }
                // 外置卷暂时未挂载时，保留登记以便下次清理。
                if (records.getBoolean(file.path, false)) {
                    val state = Environment.getExternalStorageState(file)
                    if (state != Environment.MEDIA_MOUNTED) {
                        return
                    }
                }
            }
            records.edit().remove(file.path).apply()
        }
    }

    fun publish(cancelled: AtomicBoolean) {
        synchronized(cancelled) {
            if (cancelled.get()) {
                throw CancelledException()
            }
            Os.rename(file.path, destination.path)
        }
        records.edit().remove(file.path).apply()
    }

    fun discard() = discard(records, file)
}

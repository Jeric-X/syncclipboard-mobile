package expo.modules.nativeutil

import android.annotation.SuppressLint
import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.util.Log
import java.io.File
import java.io.FileWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

/**
 * 文件日志工具，同时输出到 Logcat 和文件。
 * 日志文件存放在 app filesDir/logs/ 目录下，命名为 kotlin_YYYY-MM-DD.txt
 */
object NativeLogger {
    private const val LOG_FOLDER = "logs"

    private const val CLEARED_NAMES = "clearedCrashNames"
    private const val LEVEL_KEY = "minimumLevel"

    // 顺序与 JS 的 LOG_LEVELS 一致。首次同步前只记录错误，避免升级时绕过已选等级。
    private enum class Level { DEBUG, INFO, WARN, ERROR }
    @Volatile private var minimumLevel = Level.ERROR
    private lateinit var preferences: SharedPreferences

    private lateinit var systemInfo: String
    private var logDir: File? = null
    private val executor = Executors.newSingleThreadExecutor()
    private val dateFormat = SimpleDateFormat("yyyy-MM-dd", Locale.US)
    private val timestampFormat = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US)

    /**
     * 初始化 NativeLogger，需在 Application.onCreate 或模块初始化时调用。
     * 多次调用安全，仅首次生效。
     */
    @Synchronized
    fun init(context: Context) {
        if (logDir != null) return
        preferences = context.getSharedPreferences("NativeLogger", Context.MODE_PRIVATE)
        minimumLevel = Level.entries.getOrNull(preferences.getInt(LEVEL_KEY, Level.ERROR.ordinal)) ?: Level.ERROR
        val directory = File(context.filesDir, LOG_FOLDER).also { dir ->
            if (!dir.exists()) dir.mkdirs()
        }
        logDir = directory
        systemInfo = systemInfo(context)
        Thread.getDefaultUncaughtExceptionHandler()?.let { previous ->
            Thread.setDefaultUncaughtExceptionHandler(
                CrashStackHandler(directory, android.os.Process.myPid(), systemInfo, previous)
            )
        }
        // Application.onCreate runs once per app process, before the first export.
        executor.execute {
            val exports = File(context.cacheDir, "log-exports")
            if (exports.exists() && !exports.deleteRecursively()) {
                Log.w("NativeLogger", "Failed to clean abandoned log exports")
            }
        }
        i("NativeLogger", "App started | $systemInfo")
    }

    fun setLogLevel(severity: Int) {
        minimumLevel = Level.entries[severity]
        preferences.edit().putInt(LEVEL_KEY, severity).apply()
    }

    /** 等待此前提交到单线程队列的日志写完。 */
    fun flush() {
        executor.submit {}.get()
    }

    /** 与普通日志共用队列，导出和清空都会等到本次收集完成。 */
    fun collectCrashLogs(context: Context, since: Long) {
        val directory = logDir ?: return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return
        }
        executor.execute {
            try {
                val cleared = preferences.getStringSet(CLEARED_NAMES, emptySet()).orEmpty()
                CrashLogs.collect(context, directory, since, systemInfo, cleared)
            } catch (e: Exception) {
                Log.w("NativeLogger", "Cannot read historical process exits", e)
            }
        }
    }

    /** 只覆盖保存系统当前仍持有的文件名，避免依赖可调的设备时钟或无限累积。 */
    fun markLogsCleared(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return true
        }
        return try {
            val names = CrashLogs.currentNames(context)
            preferences.edit().putStringSet(CLEARED_NAMES, names).commit()
        } catch (e: Exception) {
            Log.w("NativeLogger", "Cannot mark cleared crash logs", e)
            false
        }
    }

    private fun systemInfo(context: Context): String {
        val pm = context.packageManager
        val appVersion = try {
            val pi = pm.getPackageInfo(context.packageName, 0)
            val buildCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                pi.longVersionCode
            } else {
                @Suppress("DEPRECATION") pi.versionCode.toLong()
            }
            "${pi.versionName} (build $buildCode)"
        } catch (_: Exception) { "unknown" }

        val androidVersion = "${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})"
        val deviceInfo = "${Build.MANUFACTURER} ${Build.MODEL}"
        val customOs = detectCustomOsVersion()

        return buildString {
            append("version: $appVersion")
            append(" | Android $androidVersion")
            append(" | $deviceInfo")
            if (customOs != null) append(" | $customOs")
        }
    }

    private fun detectCustomOsVersion(): String? {
        // Samsung One UI (ro.build.version.oneui 格式: major*10000 + minor*100)
        getSystemProperty("ro.build.version.oneui")?.takeIf { it.isNotEmpty() }?.let { raw ->
            val num = raw.toLongOrNull()
            if (num != null) {
                val major = num / 10000
                val minor = (num % 10000) / 100
                return "One UI $major.$minor"
            }
        }
        // Xiaomi MIUI
        getSystemProperty("ro.miui.ui.version.name")?.takeIf { it.isNotEmpty() }?.let {
            return "MIUI $it"
        }
        // Huawei EMUI / HarmonyOS
        (getSystemProperty("ro.build.version.emui")
            ?: getSystemProperty("ro.system.build.version.emui"))?.takeIf { it.isNotEmpty() }?.let {
            return it
        }
        // OPPO / Realme ColorOS
        (getSystemProperty("ro.build.version.opporom")
            ?: getSystemProperty("ro.coloros.version.name"))?.takeIf { it.isNotEmpty() }?.let {
            return "ColorOS $it"
        }
        // Vivo Funtouch OS / OriginOS
        getSystemProperty("ro.vivo.os.version")?.takeIf { it.isNotEmpty() }?.let {
            return "Funtouch OS $it"
        }
        // Meizu Flyme
        getSystemProperty("ro.flyme.os.version")?.takeIf { it.isNotEmpty() }?.let {
            return "Flyme $it"
        }
        return null
    }

    @SuppressLint("PrivateApi")
    private fun getSystemProperty(key: String): String? {
        return try {
            val sp = Class.forName("android.os.SystemProperties")
            sp.getMethod("get", String::class.java).invoke(null, key) as? String
        } catch (_: Exception) { null }
    }

    fun d(tag: String, msg: String) {
        if (Level.DEBUG < minimumLevel) {
            return
        }
        Log.d(tag, msg)
        writeToFile("DEBUG", tag, msg)
    }

    fun i(tag: String, msg: String) {
        if (Level.INFO < minimumLevel) {
            return
        }
        Log.i(tag, msg)
        writeToFile("INFO", tag, msg)
    }

    fun w(tag: String, msg: String) {
        if (Level.WARN < minimumLevel) {
            return
        }
        Log.w(tag, msg)
        writeToFile("WARN", tag, msg)
    }

    fun e(tag: String, msg: String, throwable: Throwable? = null) {
        if (throwable != null) {
            Log.e(tag, msg, throwable)
            writeToFile("ERROR", tag, "$msg\n${Log.getStackTraceString(throwable)}")
        } else {
            Log.e(tag, msg)
            writeToFile("ERROR", tag, msg)
        }
    }

    private fun writeToFile(level: String, tag: String, msg: String) {
        val dir = logDir ?: return
        executor.execute {
            try {
                val now = Date()
                val fileName = "kotlin_${dateFormat.format(now)}.txt"
                val file = File(dir, fileName)
                val timestamp = timestampFormat.format(now)
                val line = "$timestamp $level [$tag]: $msg\n"
                FileWriter(file, true).use { it.write(line) }
            } catch (e: Exception) {
                Log.e("NativeLogger", "Failed to write log file", e)
            }
        }
    }
}

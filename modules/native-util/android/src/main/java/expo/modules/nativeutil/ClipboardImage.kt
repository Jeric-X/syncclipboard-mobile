package expo.modules.nativeutil

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.BitmapFactory
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream

/** 读取剪贴板中的原始图片，或用 FileProvider 分享应用缓存中的图片。 */
internal object ClipboardImage {
    fun save(context: Context?, destDirPath: String): Map<String, Any>? {
        try {
            if (context == null) {
                return null
            }
            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            if (clipboard == null) {
                return null
            }
            val clip = clipboard.primaryClip
            if (clip == null || clip.itemCount == 0) {
                return null
            }
            val item = clip.getItemAt(0)
            val uri = item.uri
            if (uri == null) {
                return null
            }
            val mimeType = context.contentResolver.getType(uri)
            if (mimeType == null || !mimeType.startsWith("image/")) {
                return null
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
            val input = context.contentResolver.openInputStream(uri) ?: return null
            val file = input.use { stream ->
                val dir = File(resolveFilePath(destDirPath))
                dir.mkdirs()
                val fileName = "tmp_${System.currentTimeMillis()}_${(Math.random() * 100000).toInt()}.$ext"
                val target = File(dir, fileName)
                FileOutputStream(target).use { stream.copyTo(it, bufferSize = STREAM_BUFFER_SIZE) }
                target
            }
            // 仅读取尺寸（不分配像素内存）
            val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.absolutePath, opts)
            return mapOf(
                "width" to (opts.outWidth),
                "height" to (opts.outHeight),
                "filePath" to "file://" + file.absolutePath,
                "mimeType" to mimeType
            )
        } catch (e: Exception) {
            NativeLogger.e("NativeUtilModule", "saveClipboardImageToFile failed", e)
            return null
        }
    }

    fun set(context: Context?, fileUri: String): Boolean {
        try {
            if (context == null) {
                NativeLogger.e("NativeUtilModule", "setClipboardImageFromFile: context is null")
                return false
            }
            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            if (clipboard == null) {
                NativeLogger.e("NativeUtilModule", "setClipboardImageFromFile: clipboard is null")
                return false
            }
            val srcPath = resolveFilePath(fileUri)
            val srcFile = File(srcPath)
            NativeLogger.d("NativeUtilModule", "setClipboardImageFromFile: srcPath=$srcPath exists=${srcFile.exists()} size=${srcFile.length()}")
            if (!srcFile.exists()) {
                NativeLogger.e("NativeUtilModule", "setClipboardImageFromFile: src file not found: $srcPath")
                return false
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
            return true
        } catch (e: Exception) {
            NativeLogger.e("NativeUtilModule", "setClipboardImageFromFile failed", e)
            return false
        }
    }
}

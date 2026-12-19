package expo.modules.nativeutil

import android.net.Uri
import android.webkit.MimeTypeMap

internal const val CHUNK_SIZE = 4 * 1024 * 1024
internal const val STREAM_BUFFER_SIZE = 8 * 1024

internal fun resolveFilePath(fileUri: String): String {
    return if (fileUri.startsWith("file://", ignoreCase = true)) {
        Uri.parse(fileUri).path ?: fileUri.removePrefix("file://")
    } else {
        fileUri
    }
}

internal fun guessMimeType(fileName: String): String {
    val extension = fileName.substringAfterLast('.', "").lowercase()
    return if (extension.isNotEmpty()) {
        MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
            ?: "application/octet-stream"
    } else {
        "application/octet-stream"
    }
}

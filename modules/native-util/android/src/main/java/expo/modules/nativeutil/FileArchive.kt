package expo.modules.nativeutil

import android.content.Context
import android.net.Uri
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

/** Group 与日志共用 ZIP 写入逻辑，解压按目标目录策略写入。 */
internal object FileArchive {
    fun zip(context: Context?, fileUris: List<String>, destUri: String, job: NativeJob): String {
        var temporary: File? = null
        try {
            job.checkCancelled()
            val files = fileUris.map { File(resolveFilePath(it)) }
            val nonExistent = files.firstOrNull { !it.exists() }
            if (nonExistent != null) {
                throw FileNotFoundException(nonExistent.absolutePath)
            }

            val totalBytes = files.sumOf { it.length() }
            var bytesWritten = 0L
            var lastReportTime = 0L
            val buffer = ByteArray(STREAM_BUFFER_SIZE)

            val dest = Uri.parse(destUri)
            val localTarget = when (dest.scheme) {
                null, "file" -> File(resolveFilePath(destUri)).absoluteFile
                else -> null
            }
            job.checkCancelled()
            val outputStream = if (localTarget != null) {
                val staging = File.createTempFile(".group-", ".zip", localTarget.parentFile)
                temporary = staging
                staging.outputStream()
            } else {
                context?.contentResolver?.openOutputStream(dest)
                    ?: throw OpenFailedException(destUri)
            }

            ZipOutputStream(outputStream).use { zipOut ->
                for (file in files) {
                    job.checkCancelled()

                    val entry = ZipEntry(file.name)
                    zipOut.putNextEntry(entry)

                    FileInputStream(file).use { input ->
                        var read: Int
                        while (input.read(buffer).also { read = it } != -1) {
                            job.checkCancelled()
                            zipOut.write(buffer, 0, read)
                            bytesWritten += read

                            val currentTime = System.currentTimeMillis()
                            if (currentTime - lastReportTime >= 500) {
                                lastReportTime = currentTime
                                val progress = if (totalBytes > 0) {
                                    bytesWritten.toDouble() / totalBytes.toDouble()
                                } else {
                                    -1.0
                                }
                                job.report(progress, bytesWritten, totalBytes)
                            }
                        }
                    }
                    zipOut.closeEntry()
                }
            }

            if (localTarget != null) {
                job.commitFile(checkNotNull(temporary), localTarget)
            } else {
                synchronized(job.cancelFlag) {
                    job.checkCancelled()
                }
            }
            job.report(1.0, bytesWritten, bytesWritten)
            return "success"
        } catch (e: CodedException) {
            throw e
        } catch (e: Exception) {
            throw ZipErrorException(e.message ?: "Unknown error", e)
        } finally {
            temporary?.delete()
        }
    }

    fun unzip(context: Context?, zipUri: String, destDirUri: String, job: NativeJob): String {
        try {
            job.checkCancelled()
            context ?: throw ZipErrorException("No context available")
            val zipFile = File(resolveFilePath(zipUri))
            if (!zipFile.exists()) {
                throw FileNotFoundException(zipFile.absolutePath)
            }

            val totalBytes = expandedZipSize(zipFile, job)
            var bytesRead = 0L
            var lastReportTime = 0L
            val buffer = ByteArray(CHUNK_SIZE)

            // 使用 WritableLocation 统一处理 SAF 和 MediaStore 写入路径
            // 内部自动检测 Downloads 根目录并在 SAF 失败时回退到 MediaStore
            val destUri = Uri.parse(destDirUri)
            val root = WritableLocation.fromUri(context, destUri, zipFile)

            if (root == null || !root.exists()) {
                throw ZipErrorException("Destination directory does not exist")
            }

            // 已创建目录的缓存，key 为相对于 root 的路径（如 "a/b/c"），避免重复 SAF findFile 调用
            val createdDirs = HashMap<String, WritableLocation>()

            ZipInputStream(FileInputStream(zipFile)).use { zipIn ->
                while (true) {
                    val entry = zipIn.nextEntry ?: break
                    job.checkCancelled()

                    val entryName = entry.name
                    val isDirectory = entry.isDirectory
                    if (BuildConfig.DEBUG) {
                        android.util.Log.d("NativeUnzip", "Processing entry: $entryName, isDir: $isDirectory")
                    }

                    // Zip Slip 防护：拒绝包含 ..、反斜杠、或以 / 开头的条目名，
                    // 防止恶意 zip 文件将内容写入目标目录之外的位置。
                    if (!isSafeZipEntry(entryName)) {
                        android.util.Log.w("NativeUnzip", "Skipping unsafe zip entry: $entryName")
                        zipIn.closeEntry()
                        continue
                    }

                    val parts = entryName.split("/")
                    val parent = resolveDirectory(root, parts, isDirectory, createdDirs)
                    if (!isDirectory) {
                        val fileName = parts.last()
                        if (BuildConfig.DEBUG) {
                            android.util.Log.d("NativeUnzip", "Creating file: $fileName")
                        }

                        // createFile 内部已通过 URI 构造 + getType 判断存在性，跳过 findFile 遍历
                        job.checkCancelled()
                        val output = parent.createFile(fileName, guessMimeType(fileName), overwrite = true)

                        output.use { out ->
                            var read: Int
                            while (zipIn.read(buffer).also { read = it } != -1) {
                                job.checkCancelled()
                                out.write(buffer, 0, read)
                                bytesRead += read

                                val currentTime = System.currentTimeMillis()
                                if (currentTime - lastReportTime >= 500) {
                                    lastReportTime = currentTime
                                    job.report(unzipProgress(bytesRead, totalBytes), bytesRead, totalBytes)
                                }
                            }
                        }
                    }
                    zipIn.closeEntry()
                }
            }

            job.checkCancelled()
            job.stopAcceptingCancellation()
            job.report(unzipProgress(bytesRead, totalBytes), bytesRead, totalBytes)
            return "success"
        } catch (e: CodedException) {
            throw e
        } catch (e: Exception) {
            NativeLogger.e("NativeUnzip", "Unzip failed", e)
            throw ZipErrorException(e.message ?: "Unknown error", e)
        }
    }

    /** 总量为零或未知时没有可用的百分比，任务是否完成由返回结果决定。 */
    internal fun unzipProgress(bytesRead: Long, totalBytes: Long): Double {
        if (totalBytes <= 0) {
            return -1.0
        }
        return minOf(1.0, bytesRead.toDouble() / totalBytes.toDouble())
    }

    /** 重用当前压缩包内已创建的目录，避免反复查询 SAF。 */
    private fun resolveDirectory(
        root: WritableLocation,
        parts: List<String>,
        isDirectory: Boolean,
        created: MutableMap<String, WritableLocation>
    ): WritableLocation {
        var current = root
        val path = StringBuilder()
        val end = if (isDirectory) parts.size else parts.lastIndex
        for (index in 0 until end) {
            val name = parts[index]
            if (name.isEmpty()) {
                continue
            }
            if (path.isNotEmpty()) {
                path.append("/")
            }
            val key = path.append(name).toString()
            val child = created[key] ?: current.createDirectory(name, overwrite = true)
            if (child == null) {
                // 保持显式目录条目最后一级创建失败时的原有处理。
                if (index == parts.lastIndex) {
                    break
                }
                if (BuildConfig.DEBUG) {
                    android.util.Log.e("NativeUnzip", "Failed to create dir: $name")
                }
                throw ZipErrorException("Failed to create directory: $name")
            }
            created[key] = child
            current = child
        }
        return current
    }

    /**
     * Zip Slip 防护：检查 zip 条目名是否安全。
     * 拒绝包含 `..` 路径段、反斜杠、或以 `/` 开头的条目名，
     * 防止恶意 zip 文件通过路径遍历将文件写入目标目录之外。
     */
    private fun isSafeZipEntry(entryName: String): Boolean {
        // 拒绝空名称
        if (entryName.isEmpty()) {
            return false
        }
        // 拒绝绝对路径
        if (entryName.startsWith("/")) {
            return false
        }
        // 拒绝包含反斜杠的路径（zip 规范使用正斜杠）
        if (entryName.contains("\\")) {
            return false
        }
        // 拒绝包含 ".." 路径段的条目，防止路径遍历 (Zip Slip)
        val parts = entryName.split("/")
        for (part in parts) {
            if (part == "..") {
                return false
            }
        }
        return true
    }

    private fun expandedZipSize(file: File, job: NativeJob): Long {
        return try {
            java.util.zip.ZipFile(file).use { zip ->
                var total = 0L
                for (entry in zip.entries()) {
                    job.checkCancelled()
                    if (entry.isDirectory || !isSafeZipEntry(entry.name)) {
                        continue
                    }
                    if (entry.size < 0) {
                        return -1L
                    }
                    total += entry.size
                }
                total
            }
        } catch (_: IOException) {
            -1L
        }
    }
}

import { randomUUID } from 'expo-crypto';
import { File, Directory } from 'expo-file-system';
import { nativeCopyFile, nativeUnzipFile, nativeZipFiles } from 'native-util';
import { throwIfAborted } from '@/utils/async';
import { calculateFileHash, calculateFileHashes, calculateGroupHash } from '@/utils/hash';
import type { GroupEntry } from '@/utils/hash';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import type { FileEntry } from '@/utils/file/createTempFileBatch';
import { prepareTempFilePath } from '@/utils/fileStorage';
import { copyFileToDirectory } from '@/utils/fileActions';
import type { ClipboardContent } from '@/types/clipboard';
import { classifyFileName } from '@/utils/fileCategory';
import { getSingleFileProfileType } from './convert';
import type { FileProgressInfo, ProgressInfo } from '@/types/progress';

export async function createContentFromText(
  text: string,
  options?: { signal?: AbortSignal }
): Promise<ClipboardContent> {
  return localClipboard.getTextContentFromString(text, options?.signal);
}

export interface CreateContentFromFileOptions {
  signal?: AbortSignal;
  /** 多文件处理时的文件级别进度回调 */
  onProgress?: (info: FileProgressInfo) => void;
  /** 打包开始时和原生压缩期间的字节进度 */
  onZipProgress?: (info: ProgressInfo) => void;
}

export async function createContentFromFile(
  sourceUri: string,
  fileName: string,
  _mimeType?: string | null,
  fileSize?: number,
  options?: CreateContentFromFileOptions
): Promise<ClipboardContent> {
  const tempPath = prepareTempFilePath(fileName);
  const sourceFile = new File(sourceUri);

  if (sourceFile.uri !== tempPath) {
    await nativeCopyFile(sourceFile.uri, tempPath, options?.signal);
  }

  return contentFromCopiedFile(tempPath, fileName, options?.signal, fileSize);
}

/** 根据已准备好的本地文件构建单文件剪贴板内容。 */
export async function contentFromCopiedFile(
  tempPath: string,
  fileName: string,
  signal?: AbortSignal,
  fileSize?: number,
  onProgress?: (info: ProgressInfo) => void
): Promise<ClipboardContent> {
  const contentType = getSingleFileProfileType(fileName);
  let hashing = true;
  const report = (progress: number, bytesTransferred: number, totalBytes: number) => {
    if (hashing && !signal?.aborted) {
      onProgress?.({ progress, bytesTransferred, totalBytes });
    }
  };
  const { fileHash, profileHash } = await calculateFileHashes(
    tempPath,
    fileName,
    signal,
    onProgress ? report : undefined
  ).finally(() => {
    hashing = false;
  });
  const resolvedSize = fileSize ?? new File(tempPath).size;

  return {
    type: contentType,
    text: fileName,
    fileUri: tempPath,
    fileName,
    fileSize: resolvedSize,
    profileHash,
    transferDataHash: fileHash,
    localClipboardHash: classifyFileName(fileName) === 'ImageFile' ? fileHash : profileHash,
    hasData: true,
    timestamp: Date.now(),
  };
}

export type MultipleFileEntry = FileEntry;

/** 分享附件只在本次上传中需要 ZIP，重试使用保留下来的源文件重新打包。 */
export async function withGroupContent<T>(
  entries: MultipleFileEntry[],
  options: CreateContentFromFileOptions,
  read: (content: ClipboardContent) => Promise<T>
): Promise<T> {
  if (!entries.length) {
    throw new Error('No files provided for group content');
  }
  const directory = new Directory(new File(entries[0].uri).parentDirectory, randomUUID());
  directory.create();
  try {
    const content = await createContentFromMultipleFiles(entries, {
      ...options,
      zipDirectory: directory,
    });
    throwIfAborted(options.signal);
    return await read(content);
  } finally {
    try {
      if (directory.exists) {
        directory.delete();
      }
    } catch (error) {
      console.warn('[withGroupContent] Failed to remove archive:', error);
    }
  }
}

export async function createContentFromMultipleFiles(
  entries: MultipleFileEntry[],
  options?: CreateContentFromFileOptions & { zipDirectory?: Directory }
): Promise<ClipboardContent> {
  if (!entries || entries.length === 0) {
    throw new Error('No files provided for group content');
  }

  const signal = options?.signal;

  // Step 1: 直接从源文件计算 hash（无需复制到临时存储）
  // 调用方（ShareActivity）已将 content:// URI 复制为 file:// 缓存文件，
  // 直接使用源文件可避免一次冗余的磁盘复制。
  const groupEntries: GroupEntry[] = [];
  const sourceUris: string[] = [];
  const fileNames: string[] = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];

    sourceUris.push(entry.uri);
    fileNames.push(entry.fileName);

    // 计算文件内容 hash（支持取消）
    const contentHash = await calculateFileHash(entry.uri, signal);
    throwIfAborted(signal);

    // 上报文件级别进度
    options?.onProgress?.({ current: i + 1, total: entries.length });
    throwIfAborted(signal);

    const sourceFile = new File(entry.uri);
    const fileInfo = sourceFile.info();

    groupEntries.push({
      relativePath: entry.fileName,
      isDirectory: false,
      length: fileInfo?.size ?? 0,
      contentHash: contentHash.toUpperCase(),
    });
  }

  // Step 2: 计算 Group hash
  const groupHash = calculateGroupHash(groupEntries);

  // Step 3: 直接从源文件创建 zip（支持取消）
  const timestamp = Date.now();
  const randomPart = Math.random().toString(36).substring(2, 8);
  const zipFileName = `File_${timestamp}_${randomPart}.zip`;
  const zipPath = options?.zipDirectory
    ? new File(options.zipDirectory, zipFileName).uri
    : prepareTempFilePath(zipFileName);

  // Group 协议大小是原文件总字节数，ZIP 传输进度由上传、下载端独立上报。
  const totalSize = groupEntries.reduce((size, entry) => size + entry.length, 0);
  options?.onZipProgress?.({
    progress: 0,
    bytesTransferred: 0,
    totalBytes: totalSize,
  });
  await nativeZipFiles(sourceUris, zipPath, signal, options?.onZipProgress);

  // text 字段：文件名列表（排序后换行连接，与桌面端一致）
  const text = [...fileNames].sort().join('\n');

  return {
    type: 'Group',
    text,
    fileUri: zipPath,
    fileName: zipFileName,
    fileSize: totalSize,
    profileHash: groupHash,
    localClipboardHash: groupHash,
    hasData: true,
    timestamp,
  };
}

/**
 * 保存剪贴板内容数据到指定目录
 * - Image 类型：支持保存到目录，但建议优先使用 saveToGallery 保存到相册
 * - 其他类型（File/Text）：直接保存文件到目标目录
 *
 * @param content 剪贴板内容
 * @param directoryUri 目标目录 URI（必需）
 */
export async function saveContentDataToDirectory(
  content: ClipboardContent,
  directoryUri: string,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  if (!content.fileUri) {
    throw new Error('No file data to save');
  }

  // 检查目标目录是否存在
  const targetDir = new Directory(directoryUri);
  if (!targetDir.exists) {
    throw new Error(`Target directory does not exist: ${directoryUri}`);
  }

  const fileName = content.fileName || 'file';

  // Group 类型：解压缩到目标目录
  // Downloads 根目录的回退逻辑已内置在 nativeUnzipFile 中（SAF → MediaStore），
  // JS 侧无需额外判断。
  if (content.type === 'Group') {
    await nativeUnzipFile(content.fileUri, directoryUri, signal, onProgress);
    return;
  }

  // 其他类型：直接复制文件（支持进度和取消）
  await copyFileToDirectory(content.fileUri, directoryUri, fileName, true, signal, onProgress);
}

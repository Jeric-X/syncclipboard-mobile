import { randomUUID } from 'expo-crypto';
import { Directory, File } from 'expo-file-system';
import { nativeUnzipFile } from 'native-util';
import type { DownloadProgressCallback } from '@/api/clients/APIClient';
import type { WebDAVClient } from '@/api/clients/WebDAVClient';
import type { ClipboardContent } from '@/types/clipboard';
import { throwIfAborted } from '@/utils/async';
import { CLIPBOARD_TEMP_DIR, prepareTempFilePath } from '@/utils/fileStorage';
import {
  calculateFileHash,
  calculateFileHashes,
  calculateGroupHash,
  compareHash,
  type GroupEntry,
} from '@/utils/hash';

/** Group 的协议摘要来自解包后的相对路径、目录和文件内容，与 ZIP 的传输摘要不同。 */
async function hashGroup(zipUri: string, signal?: AbortSignal): Promise<string> {
  const root = new Directory(CLIPBOARD_TEMP_DIR, randomUUID());
  root.create();
  try {
    await nativeUnzipFile(zipUri, root.uri, signal);
    const entries: GroupEntry[] = [];
    const pending = [{ directory: root, prefix: '' }];
    while (pending.length) {
      throwIfAborted(signal);
      const { directory, prefix } = pending.pop()!;
      for (const item of directory.list()) {
        throwIfAborted(signal);
        const path = prefix + item.name;
        if (item instanceof Directory) {
          const relativePath = path + '/';
          entries.push({ relativePath, isDirectory: true, length: 0, contentHash: '' });
          pending.push({ directory: item, prefix: relativePath });
        } else {
          entries.push({
            relativePath: path,
            isDirectory: false,
            length: item.size,
            contentHash: (await calculateFileHash(item.uri, signal)).toUpperCase(),
          });
        }
      }
    }
    if (!entries.length) {
      throw new Error('Empty WebDAV file group');
    }
    return calculateGroupHash(entries);
  } finally {
    root.delete();
  }
}

/** 独立暂存每次下载，只有传输摘要和协议摘要均与已知信息匹配时才允许入库。 */
export async function downloadVerifiedWebDAV(
  client: WebDAVClient,
  content: ClipboardContent,
  fileName: string,
  signal?: AbortSignal,
  onProgress?: DownloadProgressCallback
): Promise<ClipboardContent> {
  const fileUri = prepareTempFilePath(randomUUID());
  try {
    await client.downloadFile(fileName, fileUri, signal, onProgress);
    const singleFile = content.type === 'File' || content.type === 'Image';
    const hashes = singleFile
      ? await calculateFileHashes(fileUri, fileName, signal)
      : { fileHash: await calculateFileHash(fileUri, signal), profileHash: undefined };
    throwIfAborted(signal);
    const expected = content.transferDataHash;
    if (expected != null && !compareHash(expected, hashes.fileHash)) {
      throw new Error('WebDAV attachment hash mismatch');
    }

    const profileHash =
      content.type === 'Group'
        ? await hashGroup(fileUri, signal)
        : (hashes.profileHash ?? hashes.fileHash);
    throwIfAborted(signal);
    if (content.profileHash && !compareHash(content.profileHash, profileHash)) {
      throw new Error('WebDAV profile hash mismatch');
    }
    return {
      ...content,
      fileUri,
      profileHash,
      localClipboardHash: content.type === 'Image' ? hashes.fileHash : content.localClipboardHash,
    };
  } catch (error) {
    const file = new File(fileUri);
    if (file.exists) {
      file.delete();
    }
    throw error;
  }
}

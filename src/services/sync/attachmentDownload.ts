import { File, Paths } from 'expo-file-system';
import { AsyncSemaphore } from '@/utils/AsyncSemaphore';
import { calculateFileHash } from '@/utils/hash';
import { throwIfAborted } from '@/utils/abort';

const downloads = new AsyncSemaphore(1);

/** 所有后端共用一个下载写入位置。原生写入和文件发布都结束后才允许下一次写入。 */
export function withDownloadedAttachment<T>(
  signal: AbortSignal | undefined,
  download: (uri: string) => Promise<unknown>,
  consume: (file: File) => Promise<T>
): Promise<T> {
  return downloads.run(signal, async () => {
    const scratch = new File(Paths.cache, 'syncclipboard-download.part');
    const uri = scratch.uri;
    try {
      if (scratch.exists) scratch.delete();
      await download(uri);
      throwIfAborted(signal);
      return await consume(scratch);
    } finally {
      // File.move 会更新实例的 uri；只清理固定写入位置。
      const remaining = new File(uri);
      if (remaining.exists) remaining.delete();
    }
  });
}

/** 历史附件按内容标识存储；发现同一标识对应不同字节时保留已有文件并报告冲突。 */
export async function publishDownloadedAttachment(
  file: File,
  destination: File,
  signal?: AbortSignal,
  downloadedHash?: string
) {
  throwIfAborted(signal);
  if (destination.exists) {
    const existingHash = await calculateFileHash(destination.uri, signal);
    const incomingHash = downloadedHash ?? (await calculateFileHash(file.uri, signal));
    throwIfAborted(signal);
    if (existingHash && existingHash === incomingHash) return;
    throw new Error('Downloaded attachment conflicts with the existing history file');
  }
  try {
    file.move(destination);
  } catch (error) {
    if (destination.exists) destination.delete();
    throw error;
  }
}

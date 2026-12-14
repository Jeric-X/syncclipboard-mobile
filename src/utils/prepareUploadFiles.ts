import { randomUUID } from 'expo-crypto';
import { Directory, File } from 'expo-file-system';
import { nativeCopyFile, type ProgressInfo } from 'native-util';
import { AsyncSemaphore, throwIfAborted } from '@/utils/async';

/** 待准备或已准备好的文件。 */
export interface UploadFile {
  uri: string;
  fileName: string;
}

export type PreparedUpload = ReturnType<typeof prepareUploadFiles>;

/**
 * 选择器的文件在首次使用时异步复制。分享入口已经暂存的文件立即移走，
 * 以便调用方安全地清理来源。use 持有锁直到回调结束，dispose 等待使用者退出。
 */
export function prepareUploadFiles(
  source: UploadFile | UploadFile[],
  mode: 'copy' | 'move',
  root: Directory
) {
  const inputs = Array.isArray(source) ? source : [source];
  const lock = new AsyncSemaphore(1);
  let batch: Directory | undefined;
  let entries = inputs;

  function clearBatch() {
    try {
      if (batch?.exists) {
        batch.delete();
      }
    } catch (error) {
      console.warn('[prepareUploadFiles] Failed to remove upload directory:', error);
    }
    batch = undefined;
  }

  function createBatch() {
    const directory = new Directory(root, randomUUID());
    directory.create({ intermediates: true });
    batch = directory;
    return directory;
  }

  function destination(directory: Directory, index: number) {
    if (inputs.length === 1) {
      return directory;
    }
    // 分目录保留原始文件名，兼容不区分大小写的文件系统。
    const child = new Directory(directory, String(index));
    child.create();
    return child;
  }

  if (mode === 'move') {
    const directory = createBatch();
    try {
      entries = inputs.map(({ uri, fileName }, index) => {
        if (!uri.startsWith('file://')) {
          throw new Error('Expected a staged file URI');
        }
        const file = new File(uri);
        file.moveSync(destination(directory, index));
        return { uri: file.uri, fileName };
      });
    } catch (error) {
      clearBatch();
      throw error;
    }
  }

  async function copy(signal: AbortSignal, onProgress?: (info: ProgressInfo | null) => void) {
    onProgress?.(null);
    throwIfAborted(signal);
    clearBatch();
    const directory = createBatch();
    const copies: UploadFile[] = [];
    let copying = true;
    const report = (info: ProgressInfo) => {
      if (copying && !signal.aborted) {
        onProgress?.(info);
      }
    };
    try {
      for (const [index, input] of inputs.entries()) {
        const { fileName } = input;
        const invalid =
          !fileName || fileName === '.' || fileName === '..' || fileName.includes('/');
        if (invalid) {
          throw new Error('Invalid shared file name');
        }
        const file = new File(destination(directory, index), fileName);
        await nativeCopyFile(input.uri, file.uri, signal, onProgress ? report : undefined);
        throwIfAborted(signal);
        copies.push({ uri: file.uri, fileName });
      }
      entries = copies;
    } catch (error) {
      clearBatch();
      throw error;
    } finally {
      copying = false;
    }
  }

  async function use<T>(
    signal: AbortSignal,
    read: (files: UploadFile[]) => Promise<T>,
    onCopyProgress?: (info: ProgressInfo | null) => void
  ): Promise<T> {
    await lock.acquire(signal);
    try {
      throwIfAborted(signal);
      if (mode === 'copy') {
        const needsCopy = !batch || entries.some(({ uri }) => !new File(uri).exists);
        if (needsCopy) {
          await copy(signal, onCopyProgress);
        }
      }
      if (!batch) {
        throw new Error('Upload files have been released');
      }
      throwIfAborted(signal);
      return await read(entries);
    } finally {
      lock.release();
    }
  }

  async function dispose() {
    await lock.acquire();
    try {
      clearBatch();
    } finally {
      lock.release();
    }
  }

  return {
    get entries() {
      return entries;
    },
    use,
    dispose,
  };
}

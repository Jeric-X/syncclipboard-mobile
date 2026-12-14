import { randomUUID } from 'expo-crypto';
import { Directory, File } from 'expo-file-system';
import { nativeCopyFile, type ProgressInfo } from 'native-util';
import type { ClipboardContent } from '@/types/clipboard';
import { AsyncSemaphore, throwIfAborted } from '@/utils/async';
import {
  contentFromCopiedFile,
  createContentFromMultipleFiles,
  type CreateContentFromFileOptions,
  type MultipleFileEntry,
} from '@/utils/clipboard/clipboardContentUtils';
import { CLIPBOARD_TEMP_DIR } from '@/utils/fileStorage';

type PreparationStage = 'copy' | 'hash';
type UploadProgress = Pick<CreateContentFromFileOptions, 'onProgress' | 'onZipProgress'> & {
  onStage?: (stage: PreparationStage, progress: ProgressInfo | null) => void;
};

export type PreparedUpload = ReturnType<typeof prepareUploadFiles>;

function removeDirectory(directory?: Directory) {
  try {
    if (directory?.exists) {
      directory.delete();
    }
  } catch (error) {
    console.warn('[prepareUploadFiles] Failed to remove upload directory:', error);
  }
}

/**
 * 选择器的文件在首次使用时异步复制。分享入口已经暂存的文件立即移走，
 * 以便调用方安全地清理来源。数组始终按多文件处理，即使去重后只剩一个。
 */
export function prepareUploadFiles(
  source: MultipleFileEntry | MultipleFileEntry[],
  mode: 'copy' | 'move',
  root = CLIPBOARD_TEMP_DIR
) {
  const group = Array.isArray(source);
  const inputs = group ? source : [source];
  const lock = new AsyncSemaphore(1);
  let batch: Directory | undefined;
  let entries = inputs;

  function clearBatch() {
    removeDirectory(batch);
    batch = undefined;
  }

  function createBatch() {
    const directory = new Directory(root, randomUUID());
    directory.create({ intermediates: true });
    batch = directory;
    return directory;
  }

  function destination(directory: Directory, index: number) {
    if (!group) {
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

  async function copy(signal: AbortSignal, onProgress?: (info: ProgressInfo) => void) {
    clearBatch();
    const directory = createBatch();
    const copies: MultipleFileEntry[] = [];
    try {
      for (const [index, input] of inputs.entries()) {
        const { fileName } = input;
        const invalid =
          !fileName || fileName === '.' || fileName === '..' || fileName.includes('/');
        if (invalid) {
          throw new Error('Invalid shared file name');
        }
        const file = new File(destination(directory, index), fileName);
        await nativeCopyFile(input.uri, file.uri, signal, onProgress);
        throwIfAborted(signal);
        copies.push({ uri: file.uri, fileName });
      }
      entries = copies;
    } catch (error) {
      clearBatch();
      throw error;
    }
  }

  async function use<T>(
    signal: AbortSignal,
    read: (content: ClipboardContent) => Promise<T>,
    progress?: UploadProgress
  ): Promise<T> {
    await lock.acquire(signal);
    let archive: Directory | undefined;
    let active: PreparationStage | undefined;
    const begin = (stage: PreparationStage) => {
      throwIfAborted(signal);
      const onStage = progress?.onStage;
      if (!onStage) {
        return undefined;
      }
      active = stage;
      onStage(stage, null);
      return (info: ProgressInfo) => {
        if (active === stage && !signal.aborted) {
          onStage(stage, info);
        }
      };
    };
    try {
      throwIfAborted(signal);
      if (mode === 'copy') {
        const needsCopy = !batch || entries.some(({ uri }) => !new File(uri).exists);
        if (needsCopy) {
          await copy(signal, begin('copy'));
        }
      }
      if (!batch) {
        throw new Error('Upload files have been released');
      }
      let content: ClipboardContent;
      if (group) {
        // 每次重试重新打包，上传结束即回收本次 ZIP，保留可重试的原附件。
        archive = new Directory(batch, 'archive');
        archive.create({ idempotent: true });
        content = await createContentFromMultipleFiles(entries, {
          ...progress,
          signal,
          zipDirectory: archive,
        });
      } else {
        const { uri, fileName } = entries[0];
        content = await contentFromCopiedFile(uri, fileName, signal, undefined, begin('hash'));
      }
      active = undefined;
      throwIfAborted(signal);
      return await read(content);
    } finally {
      active = undefined;
      removeDirectory(archive);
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

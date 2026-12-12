import { logErrorDetails } from '@/utils/logErrorDetails';
import { randomUUID } from 'expo-crypto';
import { Directory, File } from 'expo-file-system';
import { nativeCopyFile } from 'native-util';
import type { ClipboardContent } from '@/types/clipboard';
import { AsyncSemaphore } from '@/utils/async';
import { contentFromCopiedFile } from '@/utils/clipboard/clipboardContentUtils';
import { CLIPBOARD_TEMP_DIR } from '@/utils/fileStorage';

/** 管理一次单文件上传的临时副本，直到最后一个使用者退出。 */
export class SharedUploadFile {
  private file?: File;
  private readonly lock = new AsyncSemaphore(1);

  constructor(
    private readonly sourceUri: string,
    readonly fileName: string
  ) {}

  async use<T>(signal: AbortSignal, read: (content: ClipboardContent) => Promise<T>): Promise<T> {
    await this.lock.acquire(signal);
    try {
      if (!this.file?.exists) {
        this.file = await this.copy(signal);
      }
      const content = await contentFromCopiedFile(this.file.uri, this.fileName, signal);
      return await read(content);
    } finally {
      this.lock.release();
    }
  }

  async dispose(): Promise<void> {
    await this.lock.acquire();
    try {
      const directory = this.file?.parentDirectory;
      if (directory?.exists) {
        directory.delete();
      }
      this.file = undefined;
    } catch (error) {
      console.warn('[SharedUploadFile] Failed to remove cached copy:', logErrorDetails(error));
    } finally {
      this.lock.release();
    }
  }

  private async copy(signal: AbortSignal): Promise<File> {
    const name = this.fileName;
    const invalidName = !name || name === '.' || name === '..' || name.includes('/');
    if (invalidName) {
      throw new Error('Invalid shared file name');
    }
    const directory = new Directory(CLIPBOARD_TEMP_DIR, randomUUID());
    directory.create({ intermediates: true });
    try {
      const file = new File(directory, name);
      await nativeCopyFile(this.sourceUri, file.uri, signal);
      return file;
    } catch (error) {
      if (directory.exists) {
        directory.delete();
      }
      throw error;
    }
  }
}

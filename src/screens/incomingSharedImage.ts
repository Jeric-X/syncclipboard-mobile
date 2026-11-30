import { randomUUID } from 'expo-crypto';
import { File } from 'expo-file-system';
import Storage from 'expo-sqlite/kv-store';
import { getIosFileIdentity } from 'native-util';
import { CLIPBOARD_TEMP_DIR } from '@/utils/fileStorage';
import { createContentFromFile } from '@/utils/clipboard/clipboardContentUtils';
import type { ClipboardContent } from '@/types/clipboard';

const HANDLED_IMAGE_KEY = 'ios.lastHandledSharedImage';
let lastHandledIdentity: string | null | undefined;

/** 本次分享只有一个工作文件，重试复用它。 */
export function takeSharedImage(uri: string, mimeType?: string) {
  const url = new URL(uri);
  const fileName = decodeURIComponent(url.pathname.split('/').pop() ?? '');
  if (url.protocol !== 'file:' || !fileName || fileName.includes('/')) {
    throw new Error('Invalid shared image URI');
  }
  const source = new File(uri);
  const identity = getIosFileIdentity(uri);
  if (!identity) throw new Error('Shared image is unavailable');
  if (lastHandledIdentity === undefined) {
    try {
      lastHandledIdentity = Storage.getItemSync(HANDLED_IMAGE_KEY);
    } catch (error) {
      console.warn('[Share] Could not read the last handled image:', error);
    }
  }
  if (lastHandledIdentity === identity) return;
  const tempFileName = `share-${randomUUID()}${source.extension}`;
  const imageType = mimeType?.startsWith('image/') ? mimeType : 'image/*';
  let content: Promise<ClipboardContent> | undefined;
  const workingFile = new File(CLIPBOARD_TEMP_DIR, tempFileName);
  let copied = false;
  let uploaded = false;
  let disposed = false;

  function acknowledge() {
    if (disposed || !identity || lastHandledIdentity === identity) return;
    lastHandledIdentity = identity;
    try {
      Storage.setItemSync(HANDLED_IMAGE_KEY, identity);
    } catch (error) {
      console.warn('[Share] Could not persist the last handled image:', error);
    }
  }

  function removeWorkFile() {
    try {
      if (workingFile.exists) workingFile.delete();
    } catch (error) {
      console.warn('[Share] Could not remove working file:', error);
    }
  }

  return {
    data: { type: 'file' as const, uri, fileName, mimeType: imageType },
    matchesSource: (value: string) => value === uri && getIosFileIdentity(uri) === identity,
    getContent(signal: AbortSignal) {
      content ??= createContentFromFile(
        copied ? workingFile.uri : uri,
        fileName,
        imageType,
        undefined,
        {
          signal,
          tempFileName,
          onCopied: () => {
            if (getIosFileIdentity(uri) !== identity) throw new Error('Shared image was replaced');
            copied = true;
            acknowledge();
          },
        }
      ).catch((error) => {
        content = undefined;
        if (!copied || disposed) removeWorkFile();
        throw error;
      });
      return content;
    },
    acknowledge,
    markUploaded: () => {
      uploaded = true;
    },
    dispose: () => {
      disposed = true;
      // 失败页退出或取消时回收工作文件。成功上传后首页仍可能引用它。
      if (!content && copied) removeWorkFile();
      void content?.then(
        () => {
          if (!uploaded) removeWorkFile();
        },
        () => {}
      );
    },
  };
}

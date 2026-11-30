import { randomUUID } from 'expo-crypto';
import { File } from 'expo-file-system';
import { getIosFileIdentity, nativeCopyFile } from 'native-util';
import { prepareTempFilePath } from '@/utils/fileStorage';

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
  const workingFile = new File(prepareTempFilePath(`share-${randomUUID()}${source.extension}`));
  let copy: Promise<void> | undefined;
  let uploaded = false;

  function prepare() {
    copy ??= nativeCopyFile(uri, workingFile.uri).catch((error) => {
      copy = undefined;
      throw error;
    });
    return copy;
  }

  return {
    data: {
      type: 'file' as const,
      uri: workingFile.uri,
      fileName,
      mimeType: mimeType?.startsWith('image/') ? mimeType : 'image/*',
    },
    matchesSource: (value: string) => value === uri && getIosFileIdentity(uri) === identity,
    prepare,
    markUploaded: () => {
      uploaded = true;
    },
    dispose: () => {
      // 成功时首页还会读取工作文件。取消和失败退出时，只清理本次分享的副本。
      void copy
        ?.then(() => {
          if (!uploaded && workingFile.exists) workingFile.delete();
        })
        .catch((error) => console.warn('[Share] Could not finish working file cleanup:', error));
    },
  };
}

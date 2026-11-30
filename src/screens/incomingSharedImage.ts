import { File } from 'expo-file-system';
import Storage from 'expo-sqlite/kv-store';
import { getIosFileIdentity } from 'native-util';
import { CLIPBOARD_TEMP_DIR } from '@/utils/fileStorage';

const HANDLED_IMAGE_KEY = 'ios.lastHandledSharedImage';
let lastHandledIdentity: string | null | undefined;

/** 识别 Expo 交付的图片，并记录本次分享的消费状态。 */
export function takeSharedImage(uri: string, mimeType?: string) {
  const url = new URL(uri);
  const fileName = decodeURIComponent(url.pathname.split('/').pop() ?? '');
  if (url.protocol !== 'file:' || !fileName || fileName.includes('/')) {
    throw new Error('Invalid shared image URI');
  }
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
  const imageType = mimeType?.startsWith('image/') ? mimeType : 'image/*';
  const workingFile = new File(CLIPBOARD_TEMP_DIR, fileName);
  // 同名分享共用缓存路径，清理时只删除本次复制的文件。
  let workingIdentity: string | null = null;
  const ownsWorkFile = () =>
    workingIdentity !== null && getIosFileIdentity(workingFile.uri) === workingIdentity;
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
      if (ownsWorkFile()) workingFile.delete();
    } catch (error) {
      console.warn('[Share] Could not remove working file:', error);
    }
  }

  return {
    data: { type: 'file' as const, uri, fileName, mimeType: imageType },
    matchesSource: (value: string) => value === uri && getIosFileIdentity(uri) === identity,
    onCopied() {
      // 已关闭的请求不能认领同名路径，迟到的副本交给临时缓存清理。
      if (disposed) return;
      if (getIosFileIdentity(uri) !== identity) throw new Error('Shared image was replaced');
      workingIdentity = getIosFileIdentity(workingFile.uri);
      if (!workingIdentity) throw new Error('Shared image copy is unavailable');
      acknowledge();
    },
    acknowledge,
    markUploaded: () => {
      uploaded = true;
    },
    dispose: () => {
      disposed = true;
      if (!uploaded) removeWorkFile();
    },
  };
}

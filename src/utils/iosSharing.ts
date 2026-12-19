import { Alert } from 'react-native';
import { Directory, Paths } from 'expo-file-system';
import { clearSharedPayloads, getSharedPayloads, type SharePayload } from 'expo-sharing';
import type { ShareData } from '@/QuickActionApp';
import i18n from '@/i18n';
import { createTempFileBatch, type TempFileBatch } from './file/createTempFileBatch';

/** 附件由分享请求持有，直到卡片关闭或被替换。 */
export type IosShareData = ShareData & { fileBatch?: TempFileBatch; dispose?: () => Promise<void> };

/** 每个主应用进程共用一个接收器，首次读取时清理上次进程未释放的附件。 */
export function createIosShareReader(getCache = () => Paths.cache) {
  let incoming: Directory | undefined;
  return (): IosShareData | undefined => {
    if (!incoming) {
      incoming = new Directory(getCache(), 'shared_files', 'ios-incoming');
      removeBatch(incoming);
    }
    return receiveShare(incoming);
  };
}

/** 同步接管本批附件，避免启动链接和前台事件重复消费同一批。 */
export const readIosShareData = createIosShareReader();

function receiveShare(incoming: Directory): IosShareData | undefined {
  let received = false;
  try {
    const payloads = getSharedPayloads();
    if (!payloads.length) {
      return;
    }
    received = true;
    const files = payloads.filter((item) => item.shareType !== 'text' && item.shareType !== 'url');
    if (!files.length) {
      const text = payloads.find((item) => item.value.trim());
      return text ? { type: 'text', text: text.value } : undefined;
    }

    return takeFiles(files, incoming);
  } catch (error) {
    console.warn('[App] Could not read incoming share:', error);
    Alert.alert(i18n.t('shareReceive.failed'), String(error));
  } finally {
    if (received) {
      // 扩展清理与主应用接管相互独立。清理失败不影响已接管的文件或原始错误。
      try {
        clearSharedPayloads();
      } catch (error) {
        console.warn('[App] Could not clear incoming share:', error);
      }
    }
  }
}

function takeFiles(files: SharePayload[], incoming: Directory): IosShareData {
  const byName = new Map<string, { uri: string; fileName: string }>();
  for (const file of files) {
    const name = sharedFileName(file.value);
    byName.set(name.normalize('NFC'), { uri: file.value, fileName: name });
  }

  const retained = [...byName.values()];
  const multiple = files.length > 1;
  const fileBatch = createTempFileBatch(multiple ? retained : retained[0], 'move', incoming);
  if (multiple) {
    return {
      type: 'multiple',
      uris: fileBatch.entries.map(({ uri }) => uri),
      fileNames: fileBatch.entries.map(({ fileName }) => fileName),
      fileBatch,
      dispose: fileBatch.dispose,
    };
  }
  const file = files[0];
  const needsImageType = file.shareType === 'image' && !file.mimeType?.startsWith('image/');
  return {
    type: 'file',
    ...fileBatch.entries[0],
    mimeType: needsImageType ? 'image/*' : (file.mimeType ?? 'application/octet-stream'),
    fileBatch,
    dispose: fileBatch.dispose,
  };
}

function removeBatch(batch: Directory) {
  try {
    if (batch.exists) {
      batch.delete();
    }
  } catch (error) {
    console.warn('[App] Could not remove incoming share:', error);
  }
}

function sharedFileName(uri: string): string {
  const url = new URL(uri);
  const name = decodeURIComponent(url.pathname.split('/').pop() ?? '');
  const invalid = url.protocol !== 'file:' || !name || name.includes('/');
  if (invalid) {
    throw new Error('Invalid shared file URI');
  }
  return name;
}

import { Alert } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { clearSharedPayloads, getSharedPayloads, type SharePayload } from 'expo-sharing';
import type { ShareData } from '@/QuickActionApp';
import i18n from '@/i18n';

/** 附件由分享请求持有，直到卡片关闭或被替换。 */
export type IosShareData = ShareData & { dispose?: () => void };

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
  let batch: Directory | undefined;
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

    batch = new Directory(incoming, randomUUID());
    return takeFiles(files, batch);
  } catch (error) {
    if (batch) {
      removeBatch(batch);
    }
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

function takeFiles(files: SharePayload[], batch: Directory): IosShareData {
  const byName = new Map<string, { uri: string; name: string }>();
  for (const file of files) {
    const name = sharedFileName(file.value);
    byName.set(name.normalize('NFC'), { uri: file.value, name });
  }

  const retained = [...byName.values()];
  const uris = retained.map(({ uri }, index) => {
    // 大小写不同的文件在 iOS 上也可能同名，分目录移动并保留原文件名。
    const directory = new Directory(batch, String(index));
    directory.create({ intermediates: true });
    const source = new File(uri);
    source.moveSync(directory);
    return source.uri;
  });
  const dispose = () => removeBatch(batch);
  if (files.length > 1) {
    return { type: 'multiple', uris, fileNames: retained.map(({ name }) => name), dispose };
  }
  const file = files[0];
  const needsImageType = file.shareType === 'image' && !file.mimeType?.startsWith('image/');
  return {
    type: 'file',
    uri: uris[0],
    fileName: retained[0].name,
    mimeType: needsImageType ? 'image/*' : (file.mimeType ?? 'application/octet-stream'),
    dispose,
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

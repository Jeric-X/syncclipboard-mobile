import { File } from 'expo-file-system';
import { Alert } from 'react-native';
import { clearSharedPayloads, getSharedPayloads } from 'expo-sharing';
import type { ShareData } from '@/QuickActionApp';
import i18n from '@/i18n';

/** 读取并清除 Expo 交付的 iOS 分享记录，转换成接收页使用的数据。 */
export function readIosShareData(): ShareData | undefined {
  let payloads: ReturnType<typeof getSharedPayloads>;
  try {
    payloads = getSharedPayloads();
    if (!payloads.length) return;
    clearSharedPayloads();
  } catch (error) {
    console.warn('[App] Could not read incoming share:', error);
    return;
  }
  const files = payloads.filter((item) => item.shareType !== 'text' && item.shareType !== 'url');
  const file = files[0];
  if (!file) {
    const text = payloads.find((item) => item.value.trim());
    if (text) return { type: 'text', text: text.value };
    return;
  }

  try {
    if (files.length > 1) {
      return sharedFileGroup(files.map((item) => item.value));
    }
    const fileName = sharedFileName(file.value);
    return {
      type: 'file',
      uri: file.value,
      fileName,
      mimeType:
        file.shareType === 'image' && !file.mimeType?.startsWith('image/')
          ? 'image/*'
          : (file.mimeType ?? 'application/octet-stream'),
    };
  } catch (error) {
    Alert.alert(i18n.t('shareReceive.failed'), String(error));
  }
}

function sharedFileName(uri: string): string {
  const url = new URL(uri);
  const name = decodeURIComponent(url.pathname.split('/').pop() ?? '');
  if (url.protocol !== 'file:' || !name || name.includes('/')) {
    throw new Error('Invalid shared file URI');
  }
  return name;
}

function sharedFileGroup(uris: string[]): ShareData {
  const byName = new Map(uris.map((uri) => [sharedFileName(uri).normalize('NFC'), uri]));
  // 包括 ß/SS 等多字符映射。仅疑似别名需要查询磁盘，由实际文件系统决定是否覆盖。
  const folded = new Set(
    [...byName.keys()].map((name) =>
      name.normalize('NFD').toLowerCase().toUpperCase().normalize('NFD')
    )
  );
  if (folded.size < byName.size) {
    const directory = new File(uris[0]).parentDirectory;
    const stored = new Set(directory.list().map((file) => file.name.normalize('NFC')));
    for (const [name, uri] of byName) {
      if (!stored.has(name) && new File(uri).exists) {
        byName.delete(name);
      }
    }
  }
  const retained = [...byName.values()];
  if (!retained.length) {
    throw new Error(i18n.t('shareReceive.noContent'));
  }
  return { type: 'multiple', uris: retained, fileNames: retained.map(sharedFileName) };
}

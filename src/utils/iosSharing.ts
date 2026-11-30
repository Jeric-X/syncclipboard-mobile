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
  // 附图的分享优先传图。只有文字和网址时保留来源顺序，例如网页选中文字。
  const payload =
    payloads.find((item) => item.shareType === 'image') ??
    payloads.find(
      (item) => (item.shareType === 'text' || item.shareType === 'url') && item.value.trim()
    );
  if (!payload) return;
  if (payload.shareType === 'image') {
    try {
      const url = new URL(payload.value);
      const fileName = decodeURIComponent(url.pathname.split('/').pop() ?? '');
      if (url.protocol !== 'file:' || !fileName || fileName.includes('/')) {
        throw new Error('Invalid shared image URI');
      }
      return {
        type: 'file',
        uri: payload.value,
        fileName,
        mimeType: payload.mimeType?.startsWith('image/') ? payload.mimeType : 'image/*',
      };
    } catch (error) {
      Alert.alert(i18n.t('shareReceive.failed'), String(error));
      return;
    }
  } else if (payload.shareType === 'text' || payload.shareType === 'url') {
    return { type: 'text', text: payload.value };
  }
}

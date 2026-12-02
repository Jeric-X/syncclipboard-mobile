import NetInfo from '@react-native-community/netinfo';
import { getHistoryTransferQueue } from './HistoryTransferQueue';
import type { AppConfig } from '@/types/storage';
import { onHistoryDownloadsReady, type HistorySyncService } from './HistorySyncService';
import { getReadyHistoryBinding, getReadyHistorySyncService } from './historySyncReadiness';

/** 页面只提交记录和传输方向，由历史同步层绑定当前账号。 */
export async function submitHistoryTransfer(profileId: string, direction: 'upload' | 'download') {
  const binding = await getReadyHistoryBinding();
  if (!binding) return false;
  const queue = getHistoryTransferQueue();
  if (direction === 'upload') await queue.addUploadTask(profileId, binding.api);
  else await queue.addDownloadTask(profileId, binding.api);
  return true;
}

type VisibleImage = {
  hash: string;
  mode: AppConfig['historyImageAutoDownload'];
  submitted?: AbortSignal;
};
const visibleImages = new Set<VisibleImage>();
let unsubscribeReady: (() => void) | undefined;

async function downloadVisibleImage(image: VisibleImage, service: HistorySyncService) {
  const signal = service.bindingSignal;
  if (image.submitted === signal || !visibleImages.has(image)) return;
  if (image.mode === 'wifi' && (await NetInfo.fetch()).type !== 'wifi') return;
  if (!visibleImages.has(image) || signal.aborted) return;
  if (await service.downloadMissingImage(image.hash, () => visibleImages.has(image)))
    image.submitted = signal;
}

export function requestVisibleHistoryImage(
  hash: string,
  mode: AppConfig['historyImageAutoDownload']
) {
  const image: VisibleImage = { hash, mode };
  visibleImages.add(image);
  unsubscribeReady ??= onHistoryDownloadsReady((service) => {
    for (const visible of visibleImages)
      void downloadVisibleImage(visible, service).catch(() => {});
  });
  void getReadyHistorySyncService()
    .then((service) => {
      if (service) return downloadVisibleImage(image, service);
    })
    .catch(() => {});
  return () => {
    visibleImages.delete(image);
    if (!visibleImages.size) {
      unsubscribeReady?.();
      unsubscribeReady = undefined;
    }
  };
}

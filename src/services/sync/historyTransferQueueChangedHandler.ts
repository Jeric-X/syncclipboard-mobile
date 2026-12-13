import { type TransferTask } from '../history/HistoryTransferQueue';
import { clipboardSyncState } from './SyncState';
import { historyStorage, recordedAttachmentUri } from '@/storage/HistoryStorage';
import { getProfileId } from '@/utils';
import { useLocalClipboardStore } from '../../stores/localClipboardStore';

/** 历史上传在自动同步暂停期间仍需更新本地卡片。 */
export function handleUploadTask(task: TransferTask): void {
  if (task.type !== 'upload') {
    return;
  }
  const local = useLocalClipboardStore.getState().currentContent;
  if (!local?.profileHash) return;

  const localProfileId = getProfileId(local.type, local.profileHash);
  if (task.profileId !== localProfileId) return;

  if (task.status === 'running' && task.progress >= 0) {
    clipboardSyncState.setUploadProgress(local, {
      progress: task.progress / 100,
      bytesTransferred: task.bytesTransferred,
      totalBytes: task.totalBytes || 0,
    });
  } else if (
    task.status === 'running' ||
    task.status === 'pending' ||
    task.status === 'waitForRetry'
  ) {
    clipboardSyncState.setUploadProgress(local, null);
  } else {
    clipboardSyncState.clearUploadState(local);
  }
}

/**
 * 同步服务运行时更新远端卡片的下载状态。
 */
export async function handleDownloadTask(task: TransferTask): Promise<void> {
  if (task.type !== 'download') {
    return;
  }
  const currentRemote = clipboardSyncState.getState().remoteContent;
  if (!currentRemote?.profileHash) {
    return;
  }

  const profileId = getProfileId(currentRemote.type, currentRemote.profileHash);
  if (task.profileId !== profileId) {
    return;
  }

  if (task.status === 'running') {
    clipboardSyncState.setDownloadProgress(currentRemote, {
      progress: task.progress < 0 ? -1 : task.progress / 100,
      bytesTransferred: task.bytesTransferred,
      totalBytes: task.totalBytes || 0,
    });
    return;
  }
  if (task.status === 'pending' || task.status === 'waitForRetry') {
    clipboardSyncState.setDownloadProgress(currentRemote, null);
    return;
  }

  // 先结束当前任务的进度，避免等待读取历史后清掉新下载的进度。
  clipboardSyncState.clearDownloadState(currentRemote);
  if (task.status !== 'completed' || !currentRemote.hasData || !currentRemote.fileName) {
    return;
  }

  const item = await historyStorage.getItem(currentRemote.profileHash);
  const latest = clipboardSyncState.getState().remoteContent;
  if (!latest?.hasData || !latest.fileName) {
    return;
  }
  const sameAttachment =
    latest.type === currentRemote.type && latest.profileHash === currentRemote.profileHash;
  if (!sameAttachment) {
    return;
  }
  const fileUri = recordedAttachmentUri(item, latest.type);
  if (fileUri && fileUri !== latest.fileUri) {
    clipboardSyncState.updateRemoteContentFileUri(fileUri);
  }
}

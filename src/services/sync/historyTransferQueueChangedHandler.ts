import { type TransferTask } from '../history/HistoryTransferQueue';
import { clipboardSyncState } from './SyncState';
import { historyStorage, recordedAttachmentUri } from '@/storage/HistoryStorage';
import { compareHash, getProfileId } from '@/utils/clipboard/profileId';
import { useLocalClipboardStore } from '../../stores/localClipboardStore';

export function createTransferQueueChangedHandler(): (task: TransferTask) => Promise<void> {
  return async (task: TransferTask) => {
    if (task.type === 'upload') {
      await handleUploadTask(task);
      return;
    }

    if (task.type === 'download') {
      await handleDownloadTask(task);
    }
  };
}

async function handleUploadTask(task: TransferTask): Promise<void> {
  const local = useLocalClipboardStore.getState().currentContent;
  if (!local?.profileHash) return;

  const localProfileId = getProfileId(local.type, local.profileHash);
  if (!compareHash(task.profileId, localProfileId)) {
    return;
  }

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

async function handleDownloadTask(task: TransferTask): Promise<void> {
  const currentRemote = clipboardSyncState.getState().remoteContent;
  if (!currentRemote?.profileHash) {
    return;
  }

  const profileId = getProfileId(currentRemote.type, currentRemote.profileHash);
  if (!compareHash(task.profileId, profileId)) {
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
    latest.type === currentRemote.type &&
    compareHash(latest.profileHash, currentRemote.profileHash);
  if (!sameAttachment) {
    return;
  }
  const fileUri = recordedAttachmentUri(item, latest.type);
  if (fileUri && fileUri !== latest.fileUri) {
    clipboardSyncState.updateRemoteContentFileUri(fileUri);
  }
}

import { type TransferTask } from '../history/HistoryTransferQueue';
import { clipboardSyncState } from './SyncState';
import { historyStorage } from '@/storage/HistoryStorage';
import { File } from 'expo-file-system';
import { getProfileId } from '@/utils';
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
  if (task.profileId !== localProfileId) return;

  if (task.status === 'running' || task.status === 'pending' || task.status === 'waitForRetry') {
    clipboardSyncState.setUploadingClipboard(true);
    if (task.status === 'running' && task.progress >= 0) {
      clipboardSyncState.setUploadProgress({
        progress: task.progress / 100,
        bytesTransferred: task.bytesTransferred,
        totalBytes: task.totalBytes || 0,
      });
    }
  } else {
    clipboardSyncState.setUploadingClipboard(false);
    clipboardSyncState.setUploadProgress(null);
  }
}

async function handleDownloadTask(task: TransferTask): Promise<void> {
  const currentRemote = clipboardSyncState.getState().remoteContent;
  if (!currentRemote?.profileHash) return;

  const profileId = getProfileId(currentRemote.type, currentRemote.profileHash);
  if (task.profileId !== profileId) return;

  if (task.status === 'running' || task.status === 'pending' || task.status === 'waitForRetry') {
    clipboardSyncState.setDownloadingRemote(true);
    if (task.status === 'running' && task.progress >= 0) {
      clipboardSyncState.setDownloadProgress({
        progress: task.progress / 100,
        bytesTransferred: task.bytesTransferred,
        totalBytes: task.totalBytes || 0,
      });
    }
  } else if (task.status === 'completed') {
    clipboardSyncState.clearDownloadState();
    if (!currentRemote.fileName || !currentRemote.hasData) {
      return;
    }
    try {
      const item = await historyStorage.getItem(currentRemote.profileHash);
      const latest = clipboardSyncState.getState().remoteContent;
      if (latest?.type !== currentRemote.type || latest.profileHash !== currentRemote.profileHash) {
        return;
      }
      const fileUri = item?.type === currentRemote.type ? item.fileUri : undefined;
      if (fileUri && fileUri !== latest.fileUri && new File(fileUri).exists) {
        clipboardSyncState.updateRemoteContentFileUri(fileUri);
      }
    } catch (error) {
      console.warn('[HistoryTransferQueue] Failed to read completed attachment:', error);
    }
  } else {
    clipboardSyncState.clearDownloadState();
  }
}

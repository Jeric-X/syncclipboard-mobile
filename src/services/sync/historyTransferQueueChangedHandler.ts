import { type TransferTask } from '../history/HistoryTransferQueue';
import { clipboardSyncState } from './SyncState';
import { historyStorage, recordedAttachmentUri } from '@/storage/HistoryStorage';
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
  const active =
    task.status === 'running' || task.status === 'pending' || task.status === 'waitForRetry';
  if (!active) {
    // 卡片可能已经切换，先按任务归属清理，再核对当前附件。
    clipboardSyncState.clearDownloadState(task);
  }

  const currentRemote = clipboardSyncState.getState().remoteContent;
  if (!currentRemote?.profileHash) return;

  const profileId = getProfileId(currentRemote.type, currentRemote.profileHash);
  if (task.profileId !== profileId) return;

  if (active) {
    clipboardSyncState.beginDownload(task, () => task.externalProgressReporter);
    if (task.status === 'running' && task.progress >= 0) {
      clipboardSyncState.setDownloadProgress(task, {
        progress: task.progress / 100,
        bytesTransferred: task.bytesTransferred,
        totalBytes: task.totalBytes || 0,
      });
    }
    return;
  }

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

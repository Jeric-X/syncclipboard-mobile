import type { TransferTask } from '../history/HistoryTransferQueue';
import { clipboardSyncState } from './SyncState';
import { historyStorage, recordedAttachmentUri } from '@/storage/HistoryStorage';
import { getProfileId } from '@/utils';
import { useLocalClipboardStore } from '../../stores/localClipboardStore';
import { activeClipboardDownloads } from './clipboardTransfer';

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

const cancelledTasks = new WeakSet<TransferTask>();

async function handleDownloadTask(task: TransferTask): Promise<void> {
  const { profileId, status, externalProgressReporter: report } = task;
  const shared = report && activeClipboardDownloads.get(report);
  if (status === 'cancelled') {
    // 取消后底层仍可能报告进度，不能再次清理同一附件的新下载。
    if (cancelledTasks.has(task)) {
      return;
    }
    cancelledTasks.add(task);
    if (report && shared) {
      activeClipboardDownloads.delete(report);
      clipboardSyncState.clearDownloadState(shared);
    }
  }

  const waitingInHistory = status === 'waitForRetry' && !shared;
  if (status === 'running' || status === 'pending' || waitingInHistory) {
    const progress =
      status === 'running'
        ? {
            progress: task.progress < 0 ? -1 : task.progress / 100,
            bytesTransferred: task.bytesTransferred,
            totalBytes: task.totalBytes || 0,
          }
        : null;
    clipboardSyncState.setHistoryDownloadProgress(profileId, progress);
    return;
  }

  clipboardSyncState.setHistoryDownloadProgress(profileId, undefined);
  const currentRemote = clipboardSyncState.getState().remoteContent;
  if (
    !currentRemote?.profileHash ||
    profileId !== getProfileId(currentRemote.type, currentRemote.profileHash)
  ) {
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

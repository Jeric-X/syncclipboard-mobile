/**
 * ClipboardSyncService 的状态类型定义及状态管理单例。
 * 由 ClipboardSyncService 维护，通过发布订阅模式暴露给 ClipboardSyncState (Zustand)。
 */

import type { ClipboardContent } from '../../types/clipboard';
import type { ProgressDetail } from '../../types/progress';
import type { ProgressCallback, TransferTask } from '../history/HistoryTransferQueue';

type DownloadOwner = ProgressCallback | TransferTask;

/** ClipboardSyncService 向外暴露的同步状态 */
export interface ClipboardSyncState {
  remoteContent: ClipboardContent | null;
  loadingRemote: boolean;
  downloadingRemote: boolean;
  downloadProgress: ProgressDetail | null;
  uploadingClipboard: boolean;
  uploadProgress: ProgressDetail | null;
  syncError: { title: string } | null;
}

export type ClipboardSyncStateListener = (state: ClipboardSyncState) => void;

class ClipboardSyncStateManager {
  private _state: ClipboardSyncState = {
    remoteContent: null,
    loadingRemote: false,
    downloadingRemote: false,
    downloadProgress: null,
    uploadingClipboard: false,
    uploadProgress: null,
    syncError: null,
  };
  private downloadOwner?: DownloadOwner;
  private _listeners = new Set<ClipboardSyncStateListener>();

  /** 获取当前状态快照 */
  getState(): ClipboardSyncState {
    return this._state;
  }

  /** 订阅状态变化，返回取消订阅函数 */
  subscribe(listener: ClipboardSyncStateListener): () => void {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  /** 更新状态并通知订阅者 */
  setState(patch: Partial<ClipboardSyncState>): void {
    this._state = { ...this._state, ...patch };
    this._listeners.forEach((l) => l(this._state));
  }

  setRemoteContent(content: ClipboardContent | null): void {
    this.setState({ remoteContent: content });
  }

  setLoadingRemote(loading: boolean): void {
    this.setState({ loadingRemote: loading });
  }

  setUploadingClipboard(uploading: boolean): void {
    this.setState({ uploadingClipboard: uploading });
  }

  setUploadProgress(progress: ProgressDetail | null): void {
    this.setState({ uploadProgress: progress });
  }

  clearUploadState(): void {
    this.setState({ uploadingClipboard: false, uploadProgress: null });
  }

  /** 两个下载入口共用卡片，只有新任务接手时才重置百分比。 */
  beginDownload(owner: DownloadOwner): void {
    if (this.downloadOwner === owner) {
      return;
    }
    this.downloadOwner = owner;
    this.setState({ downloadingRemote: true, downloadProgress: null });
  }

  /** 剪贴板加入已有历史下载时，队列只更新回调，任务本身保持不变。 */
  private ownsDownload(owner: DownloadOwner): boolean {
    const current = this.downloadOwner;
    if (current === owner) {
      return true;
    }
    return typeof current === 'object' && current.externalProgressReporter === owner;
  }

  setDownloadProgress(owner: DownloadOwner, progress: ProgressDetail): void {
    if (!this.ownsDownload(owner)) {
      return;
    }
    this.setState({ downloadProgress: progress });
  }

  /** 任务退出只清理自己的进度，服务停止时可无条件清理。 */
  clearDownloadState(owner?: DownloadOwner): void {
    if (owner && !this.ownsDownload(owner)) {
      return;
    }
    this.downloadOwner = undefined;
    this.setState({ downloadingRemote: false, downloadProgress: null });
  }

  /** 在当前 remoteContent 上更新 fileUri；若 remoteContent 为 null 则不操作 */
  updateRemoteContentFileUri(fileUri: string | undefined): void {
    const { remoteContent } = this._state;
    if (!remoteContent) return;
    this.setState({ remoteContent: { ...remoteContent, fileUri } });
  }

  /** 设置同步错误 */
  setSyncError(error: { title: string } | null): void {
    this.setState({ syncError: error });
  }

  /** 清除同步错误 */
  clearSyncError(): void {
    this.setState({ syncError: null });
  }
}

export const clipboardSyncState = new ClipboardSyncStateManager();

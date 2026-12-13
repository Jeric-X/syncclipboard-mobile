/**
 * ClipboardSyncService 的状态类型定义及状态管理单例。
 * 由 ClipboardSyncService 维护，通过发布订阅模式暴露给 ClipboardSyncState (Zustand)。
 */

import type { ClipboardContent } from '../../types/clipboard';
import type { ProgressDetail } from '../../types/progress';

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
  private ownsDownload?: (source: object) => boolean;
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

  /** 共用下载的回调可以更换，更新和清理时才读取当前回调。 */
  beginDownload(owner: object, getSharedOwner?: () => object | undefined): void {
    if (this.ownsDownload?.(owner)) {
      return;
    }
    this.ownsDownload = (source) => source === owner || source === getSharedOwner?.();
    this.setState({ downloadingRemote: true, downloadProgress: null });
  }

  setDownloadProgress(owner: object, progress: ProgressDetail): void {
    if (this.ownsDownload?.(owner)) {
      this.setState({ downloadProgress: progress });
    }
  }

  /** 任务退出只清理自己的进度，服务停止时可无条件清理。 */
  clearDownloadState(owner?: object): void {
    if (owner && !this.ownsDownload?.(owner)) {
      return;
    }
    this.ownsDownload = undefined;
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

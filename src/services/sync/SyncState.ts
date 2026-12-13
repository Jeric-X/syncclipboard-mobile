/**
 * ClipboardSyncService 的状态类型定义及状态管理单例。
 * 由 ClipboardSyncService 维护，通过发布订阅模式暴露给 ClipboardSyncState (Zustand)。
 */

import type { ClipboardContent } from '../../types/clipboard';
import type { ProgressDetail } from '../../types/progress';
import { useLocalClipboardStore } from '../../stores/localClipboardStore';
import { isSameContent, isSameDownload } from './clipboardTransfer';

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

  private matchesRemote(content: ClipboardContent): boolean {
    const current = this._state.remoteContent;
    return !!current && isSameDownload(current, content);
  }

  /** 切服时一起撤下旧内容、进度和连接错误，避免旧附件仍可操作。 */
  resetRemoteCard(loadingRemote: boolean): void {
    this.setState({
      remoteContent: null,
      downloadingRemote: false,
      downloadProgress: null,
      syncError: null,
      loadingRemote,
    });
  }

  setRemoteContent(content: ClipboardContent | null): void {
    if (content && this.matchesRemote(content)) {
      this.setState({ remoteContent: content });
    } else {
      this.setState({
        remoteContent: content,
        loadingRemote: false,
        downloadingRemote: false,
        downloadProgress: null,
      });
    }
  }

  setLoadingRemote(loading: boolean): void {
    this.setState({ loadingRemote: loading });
  }

  private matchesLocal(content: ClipboardContent): boolean {
    const current = useLocalClipboardStore.getState().currentContent;
    return !!current && isSameContent(current, content);
  }

  setUploadProgress(content: ClipboardContent, progress: ProgressDetail | null): void {
    if (this.matchesLocal(content)) {
      this.setState({ uploadingClipboard: true, uploadProgress: progress });
    }
  }

  clearUploadState(content?: ClipboardContent): void {
    if (content && !this.matchesLocal(content)) {
      return;
    }
    this.setState({ uploadingClipboard: false, uploadProgress: null });
  }

  setDownloadProgress(content: ClipboardContent, progress: ProgressDetail | null): void {
    if (this.matchesRemote(content)) {
      this.setState({ downloadingRemote: true, downloadProgress: progress });
    }
  }

  /** 传输结束时仅清理匹配当前卡片的下载进度。 */
  clearDownloadState(content?: ClipboardContent): void {
    if (content && !this.matchesRemote(content)) {
      return;
    }
    this.setState({ downloadingRemote: false, downloadProgress: null });
  }

  /** 在当前 remoteContent 上更新 fileUri；若 remoteContent 为 null 则不操作 */
  updateRemoteContentFileUri(fileUri: string | undefined): void {
    const { remoteContent } = this._state;
    if (!remoteContent) return;
    this.setState({ remoteContent: { ...remoteContent, fileUri } });
  }

  /** 仅在读取失败时结束加载，连接通知失败后仍可通过 HTTP 获取内容。 */
  setSyncError(error: { title: string } | null, options?: { finishLoading: boolean }): void {
    this.setState({
      syncError: error,
      loadingRemote: options?.finishLoading ? false : this._state.loadingRemote,
    });
  }

  /** 清除同步错误 */
  clearSyncError(): void {
    this.setState({ syncError: null });
  }
}

export const clipboardSyncState = new ClipboardSyncStateManager();

// 本地卡片切换后立即移除旧进度，同一内容刷新时保留进度。
useLocalClipboardStore.subscribe(({ currentContent }, previous) => {
  if (!clipboardSyncState.getState().uploadingClipboard) {
    return;
  }
  if (
    currentContent &&
    previous.currentContent &&
    isSameContent(currentContent, previous.currentContent)
  ) {
    return;
  }
  clipboardSyncState.clearUploadState();
});

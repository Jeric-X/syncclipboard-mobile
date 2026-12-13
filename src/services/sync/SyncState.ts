/**
 * ClipboardSyncService 的状态类型定义及状态管理单例。
 * 由 ClipboardSyncService 维护，通过发布订阅模式暴露给 ClipboardSyncState (Zustand)。
 */

import type { ClipboardContent } from '../../types/clipboard';
import type { ProgressDetail } from '../../types/progress';
import { getProfileId } from '@/utils/clipboard/profileId';
import { isSameDownload } from './clipboardTransfer';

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
  private download?: { content: ClipboardContent; progress: ProgressDetail | null };
  private historyDownloads = new Map<string, ProgressDetail | null>();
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

  /** 只显示当前卡片的进度。历史任务按类型和哈希查找，快捷下载还可能没有哈希。 */
  private downloadState(content: ClipboardContent | null) {
    const id = content?.profileHash && getProfileId(content.type, content.profileHash);
    const history = id ? this.historyDownloads.get(id) : undefined;
    const direct =
      content && this.download && isSameDownload(this.download.content, content)
        ? this.download.progress
        : undefined;
    return {
      downloadingRemote: history !== undefined || direct !== undefined,
      downloadProgress: history ?? direct ?? null,
    };
  }

  setRemoteContent(content: ClipboardContent | null): void {
    this.setState({ remoteContent: content, ...this.downloadState(content) });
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

  beginDownload(content: ClipboardContent): void {
    this.download = { content, progress: null };
    this.setState(this.downloadState(this._state.remoteContent));
  }

  setDownloadProgress(content: ClipboardContent, progress: ProgressDetail): void {
    if (this.download && isSameDownload(this.download.content, content)) {
      this.download.progress = progress;
      this.setState(this.downloadState(this._state.remoteContent));
    }
  }

  /** null 表示已排队但没有百分比，undefined 表示任务已结束。 */
  setHistoryDownloadProgress(profileId: string, progress: ProgressDetail | null | undefined): void {
    if (progress === undefined) {
      this.historyDownloads.delete(profileId);
    } else {
      this.historyDownloads.set(profileId, progress);
    }
    const current = this._state.remoteContent;
    if (current?.profileHash && getProfileId(current.type, current.profileHash) === profileId) {
      this.setState(this.downloadState(current));
    }
  }

  clearDownloadState(content?: ClipboardContent): void {
    if (!content) {
      this.historyDownloads.clear();
    } else if (!this.download || !isSameDownload(this.download.content, content)) {
      return;
    }
    this.download = undefined;
    this.setState(this.downloadState(this._state.remoteContent));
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

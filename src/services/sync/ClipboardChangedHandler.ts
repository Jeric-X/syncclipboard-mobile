/**
 * ClipboardChangedHandler
 * 处理远程和本地剪贴板变化的业务逻辑
 */

import { AppState, Platform, ToastAndroid } from 'react-native';
import { ClipboardContent } from '../../types/clipboard';
import type { AppConfig } from '../../types';
import { clipboardSyncState } from './SyncState';
import { backgroundRuntimeState } from '../BackgroundRuntimeState';
import { configService } from '../ConfigService';
import { remoteClipboardMonitor } from './RemoteClipboardMonitor';
import {
  uploadLocalClipboard,
  downloadRemoteClipboard,
  isSameDownload,
} from './ClipboardSyncActions';
import {
  getJustUploadedHash,
  clearJustUploadedHash,
  getJustSetLocalHash,
  clearJustSetLocalHash,
} from './JustSetHash';
import { updateForegroundNotification } from '../notification/ForegroundNotification';
import { historyService } from '../history/HistoryService';
import { localClipboard } from '../clipboard/LocalClipboard';
import { calculateTextHash } from '../../utils/hash';
import { foregroundSyncWindow } from './foregroundSyncWindow';
import { getAutoSyncSignal } from './autoSyncPause';
import { SingletonTask, subscribeToAbort, waitAsync } from '@/utils/async';
import i18n from '@/i18n';
import { logStartupPoint, getStartupElapsedMs } from '../StartupTiming';

const STARTUP_BASELINE_WINDOW_MS = 2_000;

function backgroundTasksEnabled(config: AppConfig): boolean {
  return config.enableBackgroundTasks && !backgroundRuntimeState.isTempDisabled();
}

export class ClipboardChangedHandler {
  private readonly remoteClipboardProcessingTask = new SingletonTask();
  private pendingRemote?: { content: ClipboardContent; isStartupBaseline: boolean };
  private lastRemoteProfileHash: string | null = null;
  private lastLocalProfileHash: string | null = null;
  private readonly checkedStartupBaseline = new Set<'local' | 'remote'>();

  private shouldUseStartupBaseline(
    content: ClipboardContent,
    previousHash: string | null,
    direction: 'local' | 'remote'
  ): boolean {
    if (foregroundSyncWindow.isLate(content)) {
      return true;
    }
    if (foregroundSyncWindow.enabled && AppState.currentState !== 'background') {
      return false;
    }
    if (this.checkedStartupBaseline.has(direction)) {
      return false;
    }
    this.checkedStartupBaseline.add(direction);
    const appUptimeMs = getStartupElapsedMs();
    const useBaseline =
      previousHash === null && appUptimeMs >= 0 && appUptimeMs < STARTUP_BASELINE_WINDOW_MS;
    logStartupPoint(`${direction}.firstBaselineDecision`, {
      decisionUptimeMs: Math.round(appUptimeMs),
      windowMs: STARTUP_BASELINE_WINDOW_MS,
      hadPreviousHash: previousHash !== null,
      useBaseline,
      appState: AppState.currentState ?? null,
    });
    return useBaseline;
  }

  resetLastRemoteProfileHash(): void {
    this.remoteClipboardProcessingTask.cancel();
    clearJustUploadedHash();
    this.lastRemoteProfileHash = null;
    this.pendingRemote = undefined;
  }

  resetLastLocalProfileHash(): void {
    this.lastLocalProfileHash = null;
  }

  resetHashes(): void {
    this.resetLastRemoteProfileHash();
    this.lastLocalProfileHash = null;
  }

  setLastRemoteProfileHash(hash: string): void {
    this.lastRemoteProfileHash = hash;
  }

  setLastLocalProfileHash(hash: string): void {
    this.lastLocalProfileHash = hash;
  }

  async processRemoteClipboardContent(content: ClipboardContent): Promise<void> {
    const autoSync = getAutoSyncSignal();
    const remoteHashOrText =
      content.type === 'Text' && !content.hasData
        ? content.text
        : content.profileHash || content.transferDataHash?.toUpperCase() || content.text;
    const displayed = clipboardSyncState.getState().remoteContent;
    const sameHash = this.lastRemoteProfileHash === remoteHashOrText;
    const pending = sameHash ? this.pendingRemote : undefined;
    if (sameHash) {
      const previous = displayed?.fileUri ? displayed : (pending?.content ?? displayed);
      if (!previous) {
        return;
      }
      // 旧附件下载后本机会补算内容哈希，重新订阅时仍按远端原有信息比较。
      const previousRemote =
        !content.profileHash && content.hasData
          ? {
              ...previous,
              profileHash: undefined,
              text: previous.fileUri && content.transferDataHash ? content.text : previous.text,
            }
          : previous;
      if (isSameDownload(content, previousRemote)) {
        if (pending) {
          pending.content = content;
        }
        if (previous === displayed && content.text !== displayed.text) {
          clipboardSyncState.setRemoteContent({ ...displayed, text: content.text });
        }
        return;
      }

      // 重新打包后保留本地文件，更新再次下载所需的信息。在途同步改用新文件。
      const sameAttachment =
        content.hasData &&
        displayed?.hasData &&
        content.type === displayed.type &&
        content.profileHash &&
        content.profileHash === displayed.profileHash;
      if (sameAttachment && (displayed.fileUri || !pending)) {
        if (pending) {
          pending.content = content;
        }
        clipboardSyncState.setRemoteContent({
          ...displayed,
          text: content.text,
          fileName: content.fileName,
          fileSize: content.fileSize,
          transferDataHash: content.transferDataHash,
        });
        return;
      }
    }
    const isStartupBaseline =
      pending?.isStartupBaseline ??
      this.shouldUseStartupBaseline(content, this.lastRemoteProfileHash, 'remote');
    this.lastRemoteProfileHash = remoteHashOrText;
    const current = { content, isStartupBaseline };
    this.pendingRemote = current;
    try {
      await this.remoteClipboardProcessingTask.run((signal) =>
        this.handleRemoteContent(current.content, signal, isStartupBaseline, autoSync)
      );
    } finally {
      if (this.pendingRemote === current) {
        this.pendingRemote = undefined;
      }
    }
  }

  private async handleRemoteContent(
    content: ClipboardContent,
    signal: AbortSignal,
    isStartupBaseline: boolean,
    autoSync: AbortSignal
  ): Promise<void> {
    if (!content.hasData && content.type === 'Text' && !content.profileHash && content.text) {
      const profileHash = await calculateTextHash(content.text, signal);
      content = { ...content, profileHash };
    }

    if (signal.aborted) {
      return;
    }
    const currentHash = content.profileHash || content.text;

    // 如果匹配刚上传的 hash，跳过处理
    if (currentHash && currentHash === getJustUploadedHash()) {
      console.log('[ClipboardChangedHandler] Ignoring remote content from the last upload');
      // 清除刚上传 hash（只忽略一次）
      clearJustUploadedHash();
      return;
    }
    clearJustUploadedHash();

    // 没有内容哈希的附件即使预览相同，传输文件也可能已更换。
    const stateRemote = clipboardSyncState.getState().remoteContent;
    const stateHash = stateRemote?.profileHash || stateRemote?.text;
    const changedAttachment =
      content.hasData && stateRemote && !isSameDownload(content, stateRemote);
    if (currentHash !== stateHash || changedAttachment) {
      clipboardSyncState.setRemoteContent(content);
    }

    let fileUri: string | undefined;

    if (content.profileHash) {
      const addedItem = await historyService.addRemoteContent(content);
      fileUri = addedItem.fileUri;
    }

    // 暂停期间和过期的首轮读取仍更新远端卡片和历史。
    if (signal.aborted) {
      return;
    }
    if (autoSync.aborted || foregroundSyncWindow.isLate(content)) {
      if (fileUri && clipboardSyncState.getState().remoteContent === content) {
        clipboardSyncState.setRemoteContent({ ...content, fileUri });
      }
      return;
    }
    const disconnect = subscribeToAbort([autoSync], () => {
      if (!signal.aborted) {
        this.remoteClipboardProcessingTask.cancel();
      }
    });
    try {
      await this.applyRemoteContent(content, fileUri, signal, isStartupBaseline);
    } finally {
      disconnect();
    }
  }

  private async applyRemoteContent(
    content: ClipboardContent,
    fileUri: string | undefined,
    signal: AbortSignal,
    isStartupBaseline: boolean
  ): Promise<void> {
    const pending = this.pendingRemote;
    const config = await waitAsync(configService.getConfig(), signal);
    if (fileUri && !content.fileUri) {
      console.log('[ClipboardChangedHandler] Found existing file in history');
      content = { ...content, fileUri };
    } else if (
      content.hasData &&
      !content.fileUri &&
      content.fileName &&
      content.fileSize !== undefined
    ) {
      const downloadedContent = await this.tryAutoDownload(content, config, signal);
      if (!downloadedContent) {
        return;
      }
      // 下载服务已发布文件，返回期间可能又收到了同一附件的新传输信息。
      const latest = clipboardSyncState.getState().remoteContent;
      const sameFile =
        latest?.fileUri &&
        latest.fileUri === downloadedContent.fileUri &&
        latest.profileHash === downloadedContent.profileHash;
      content = sameFile ? latest : downloadedContent;
    }
    // 同一传输在等待期间可能更新了预览。
    if (content.hasData && pending && pending.content.text !== content.text) {
      content = { ...content, text: pending.content.text };
    }

    if (signal.aborted) {
      return;
    }
    clipboardSyncState.setRemoteContent(content);

    if (isStartupBaseline) return;

    await this.tryAutoCopyToClipboard(content, config, signal);
  }

  private async tryAutoDownload(
    content: ClipboardContent,
    config: AppConfig,
    signal: AbortSignal
  ): Promise<ClipboardContent | null> {
    const autoDownloadMaxSize = config?.autoDownloadMaxSize ?? 5 * 1024 * 1024;

    if (content.fileSize! > autoDownloadMaxSize) {
      console.log(
        `[ClipboardChangedHandler] File too large (${content.fileSize} > ${autoDownloadMaxSize}), skipping auto-download`
      );
      return null;
    }

    try {
      const result = await downloadRemoteClipboard(content, undefined, signal);
      console.log('[ClipboardChangedHandler] Auto-download completed');
      return result;
    } catch (error) {
      const err = error as Error;
      if (err?.name !== 'AbortError') {
        console.error('[ClipboardChangedHandler] Auto-download failed:', error);
      }
      return null;
    }
  }

  private async tryAutoCopyToClipboard(
    content: ClipboardContent,
    config: AppConfig,
    signal: AbortSignal
  ): Promise<void> {
    const canCopy =
      content.type === 'Text' ||
      (content.type === 'Image' && !config.autoCopyTextOnly && !!content.fileUri);
    if (!canCopy) {
      // 只下载到本机的附件不能记为已写入系统剪贴板。
      if (content.fileUri) {
        foregroundSyncWindow.downloaded(content);
      }
      return;
    }

    const autoSyncEnabled = config?.autoSync ?? false;
    const bgDownloadEnabled = backgroundTasksEnabled(config) && config.enableBackgroundDownload;
    const isAppActive = AppState.currentState === 'active';
    const shouldAutoCopy = autoSyncEnabled || (!isAppActive && bgDownloadEnabled);

    if (!shouldAutoCopy) return;

    const remoteHash = content.profileHash || content.text;
    const activeServer = await waitAsync(configService.getActiveServer(), signal);

    if (!activeServer || signal.aborted) {
      return;
    }

    if (!content.text && !content.fileUri) {
      console.log('[ClipboardChangedHandler] No content available for auto-copy');
      return;
    }

    try {
      if (remoteHash === this.lastLocalProfileHash) {
        return;
      }
      await this.copyToLocalClipboard(content, signal);
      if (Platform.OS === 'android') {
        const preview = this.getContentPreview(content);
        updateForegroundNotification(false, preview);
        if (config?.syncToastEnabled !== false) {
          ToastAndroid.show(i18n.t('common.downloaded', { preview }), ToastAndroid.SHORT);
        }
      }
    } catch (error) {
      if ((error as Error)?.name !== 'AbortError') {
        console.error('[ClipboardChangedHandler] Auto-copy failed:', error);
      }
    }
  }

  private getContentPreview(content: ClipboardContent): string {
    if (content.type === 'Text' && content.text) {
      return content.text.trim().replace(/\s+/g, ' ').slice(0, 30);
    }
    return content.fileName || content.type;
  }

  private async copyToLocalClipboard(
    content: ClipboardContent,
    signal: AbortSignal
  ): Promise<void> {
    await localClipboard.setClipboardContent(content, true, signal);
    this.lastLocalProfileHash = content.profileHash || content.text;
    console.log('[ClipboardChangedHandler] Copied to local clipboard');
  }

  async handleAutoUpload(content: ClipboardContent): Promise<void> {
    const signal = getAutoSyncSignal();
    const isStartupBaseline = this.shouldUseStartupBaseline(
      content,
      this.lastLocalProfileHash,
      'local'
    );
    const currentHash = content.profileHash || content.text;
    // 读取配置前记录本地基线。暂停会取消本次上传，但不能吞掉之后切回旧内容的变化。
    const unchanged = currentHash === this.lastLocalProfileHash;
    const copiedFromRemote = currentHash && currentHash === getJustSetLocalHash();
    this.lastLocalProfileHash = currentHash;
    clearJustSetLocalHash();
    if (signal.aborted || isStartupBaseline || unchanged || copiedFromRemote) {
      return;
    }
    const config = await configService.getConfig();

    const autoSync = config?.autoSync ?? false;
    const bgUpload = backgroundTasksEnabled(config) && config.enableBackgroundUpload;
    if (!autoSync && !bgUpload) return;

    const activeServer = await configService.getActiveServer();
    if (!activeServer || signal.aborted) {
      return;
    }

    await this.upload(content, signal, config);
  }

  /** 监听已在暂停期间完成去重，窗口判定后直接复用传输和通知。 */
  async applyWindowChange(
    source: 'local' | 'remote',
    content: ClipboardContent,
    signal: AbortSignal
  ) {
    if (source === 'local') {
      return this.upload(content, signal, await waitAsync(configService.getConfig(), signal));
    }
    const displayed = clipboardSyncState.getState().remoteContent;
    if (displayed?.fileUri && isSameDownload(content, displayed)) {
      content = displayed;
    }
    const missingMetadata = !content.fileName || content.fileSize === undefined;
    if (content.hasData && !content.fileUri && missingMetadata) {
      return;
    }
    await this.remoteClipboardProcessingTask.run(
      (token) => this.applyRemoteContent(content, content.fileUri, token, false),
      signal
    );
  }

  private async upload(content: ClipboardContent, signal: AbortSignal, config: AppConfig) {
    try {
      const uploaded = await uploadLocalClipboard(content, signal);
      if (signal.aborted) {
        return;
      }
      if (uploaded && Platform.OS === 'android') {
        const preview = this.getContentPreview(content);
        updateForegroundNotification(true, preview);
        if (config?.syncToastEnabled !== false) {
          ToastAndroid.show(i18n.t('common.uploaded', { preview }), ToastAndroid.SHORT);
        }
        remoteClipboardMonitor.refresh().catch(() => {});
      }
    } catch (e: unknown) {
      if ((e as { name?: string } | null)?.name !== 'AbortError') {
        console.error('[ClipboardChangedHandler] Auto-upload failed:', e);
      }
    }
  }
}

const clipboardChangedHandler = new ClipboardChangedHandler();

export function getClipboardChangedHandler(): ClipboardChangedHandler {
  return clipboardChangedHandler;
}

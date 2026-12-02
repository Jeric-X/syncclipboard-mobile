/**
 * ClipboardChangedHandler
 * 处理远程和本地剪贴板变化的业务逻辑
 */

import { AppState, Platform, ToastAndroid } from 'react-native';
import { ClipboardContent } from '../../types/clipboard';
import type { AppConfig } from '../../types';
import {
  matchesLatestRemote,
  observeRemoteClipboard,
  remoteClipboardWrites,
} from './RemoteClipboardDownload';
import { clipboardSyncState } from './SyncState';
import { configService } from '../ConfigService';
import { remoteClipboardMonitor } from './RemoteClipboardMonitor';
import { uploadLocalClipboard, downloadRemoteClipboard } from './ClipboardSyncActions';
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
import { SingletonTask, waitAsync } from '@/utils/async';
import i18n from '@/i18n';
import { logStartupPoint, getStartupElapsedMs } from '../StartupTiming';

const STARTUP_BASELINE_WINDOW_MS = 2_000;

/** 判断下一次剪贴板内容是否应仅作为应用启动基线。 */
function shouldUseStartupBaseline(
  hadPreviousContent: boolean,
  direction: 'local' | 'remote'
): boolean {
  const appUptimeMs = getStartupElapsedMs();
  const useBaseline =
    !hadPreviousContent && appUptimeMs >= 0 && appUptimeMs < STARTUP_BASELINE_WINDOW_MS;
  logStartupPoint(`${direction}.firstBaselineDecision`, {
    decisionUptimeMs: Math.round(appUptimeMs),
    windowMs: STARTUP_BASELINE_WINDOW_MS,
    hadPreviousHash: hadPreviousContent,
    useBaseline,
    appState: AppState.currentState,
  });
  return useBaseline;
}

class ClipboardChangedHandler {
  private static instance: ClipboardChangedHandler | null = null;
  private readonly remoteChanges = new SingletonTask();
  // undefined 表示尚未收到通知，null 表示启动基线已经结束。
  private startupBaseline?: ClipboardContent | null;
  private lastRemoteContent: ClipboardContent | null = null;
  private lastLocalProfileHash: string | null = null;

  private constructor() {}

  static getInstance(): ClipboardChangedHandler {
    if (!ClipboardChangedHandler.instance) {
      ClipboardChangedHandler.instance = new ClipboardChangedHandler();
    }
    return ClipboardChangedHandler.instance;
  }

  resetLastRemoteProfileHash(): void {
    this.remoteChanges.cancel();
    this.startupBaseline = undefined;
    this.lastRemoteContent = null;
  }

  resetLastLocalProfileHash(): void {
    this.lastLocalProfileHash = null;
  }

  resetHashes(): void {
    this.resetLastRemoteProfileHash();
    this.lastLocalProfileHash = null;
  }

  setLastLocalProfileHash(hash: string): void {
    this.lastLocalProfileHash = hash;
  }

  async processRemoteClipboardContent(content: ClipboardContent): Promise<void> {
    const observed = observeRemoteClipboard(content);
    if (this.startupBaseline === undefined) {
      this.startupBaseline = shouldUseStartupBaseline(false, 'remote') ? content : null;
    } else if (this.startupBaseline && !matchesLatestRemote(this.startupBaseline, content)) {
      this.startupBaseline = null;
    }
    const baseline = this.startupBaseline !== null;
    const needsHash =
      !content.hasData && content.type === 'Text' && !content.profileHash && !!content.text;
    const displayed = clipboardSyncState.getState().remoteContent;
    const previewChanged = !displayed || !matchesLatestRemote(displayed, content);
    if (
      (displayed && previewChanged) ||
      (this.lastRemoteContent && !matchesLatestRemote(this.lastRemoteContent, content))
    ) {
      this.lastRemoteContent = null;
    }

    // 捕获通知到达时的上传标记；缺少哈希时等内容身份确定后再消费。
    const uploadedHash = getJustUploadedHash();
    if (!needsHash) clearJustUploadedHash();
    if (previewChanged && (content.profileHash || content.text) !== uploadedHash) {
      clipboardSyncState.setRemoteContent(content);
    }

    try {
      await this.remoteChanges.run(async (signal) => {
        if (needsHash) {
          const profileHash = await calculateTextHash(content.text);
          if (signal.aborted) return;
          content = { ...content, profileHash };
          if (getJustUploadedHash() === uploadedHash) clearJustUploadedHash();
        }
        const currentHash = content.profileHash || content.text;
        if (!currentHash || currentHash !== uploadedHash) {
          if (this.lastRemoteContent && matchesLatestRemote(this.lastRemoteContent, content))
            return;
          await this.handleRemoteContent(content, signal, baseline);
        }
        if (!signal.aborted) this.lastRemoteContent = content;
      }, observed);
    } catch (error) {
      if (!observed.aborted) throw error;
    }
  }

  private async handleRemoteContent(
    content: ClipboardContent,
    signal: AbortSignal,
    isStartupBaseline: boolean
  ): Promise<void> {
    let fileUri: string | undefined;

    if (content.profileHash) {
      const addedItem = await historyService.addRemoteContent(content);
      fileUri = addedItem.fileUri;
    }

    if (signal.aborted) return;
    const config = await configService.getConfig();
    if (signal.aborted) return;
    if (fileUri && !content.fileUri) {
      console.log('[ClipboardChangedHandler] Found existing file in history');
      content = { ...content, fileUri };
    } else if (content.hasData && content.fileName && content.fileSize !== undefined) {
      const downloadedContent = await this.tryAutoDownload(content, config, signal);
      if (signal.aborted || !downloadedContent) {
        return;
      }
      content = downloadedContent;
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
      const result = await waitAsync(downloadRemoteClipboard(content), signal);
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
    if (content.type !== 'Text' && content.type !== 'Image') return;
    if (content.type === 'Image' && (config.autoCopyTextOnly || !content.fileUri)) return;

    const autoSyncEnabled = config?.autoSync ?? false;
    const bgDownloadEnabled = config.enableBackgroundTasks && config.enableBackgroundDownload;
    const isAppActive = AppState.currentState === 'active';
    const shouldAutoCopy = autoSyncEnabled || (!isAppActive && bgDownloadEnabled);

    if (!shouldAutoCopy) return;

    const remoteHash = content.profileHash || content.text;
    const activeServer = await configService.getActiveServer();

    if (signal.aborted || !activeServer) {
      return;
    }

    if (!content.text && !content.fileUri) {
      console.log('[ClipboardChangedHandler] No content available for auto-copy');
      return;
    }

    try {
      await remoteClipboardWrites.acquire(signal);
      try {
        if (signal.aborted || remoteHash === this.lastLocalProfileHash) return;
        await this.copyToLocalClipboard(content);
      } finally {
        remoteClipboardWrites.release();
      }
      if (signal.aborted) return;
      if (Platform.OS === 'android') {
        const preview = this.getContentPreview(content);
        updateForegroundNotification(false, preview);
        if (config?.syncToastEnabled !== false) {
          ToastAndroid.show(i18n.t('common.downloaded', { preview }), ToastAndroid.SHORT);
        }
      }
    } catch (error) {
      if (!signal.aborted) console.error('[ClipboardChangedHandler] Auto-copy failed:', error);
    }
  }

  private getContentPreview(content: ClipboardContent): string {
    if (content.type === 'Text' && content.text) {
      return content.text.trim().replace(/\s+/g, ' ').slice(0, 30);
    }
    return content.fileName || content.type;
  }

  private async copyToLocalClipboard(content: ClipboardContent): Promise<void> {
    await localClipboard.setClipboardContent(content, true);
    this.lastLocalProfileHash = content.profileHash || content.text;
    console.log('[ClipboardChangedHandler] Copied to local clipboard');
  }

  async handleAutoUpload(content: ClipboardContent): Promise<void> {
    const isStartupBaseline = shouldUseStartupBaseline(this.lastLocalProfileHash !== null, 'local');
    const config = await configService.getConfig();

    const autoSync = config?.autoSync ?? false;
    const bgUpload = config.enableBackgroundTasks && config.enableBackgroundUpload;
    if (!autoSync && !bgUpload) return;

    const activeServer = await configService.getActiveServer();
    if (!activeServer) return;

    const currentHash = content.profileHash || content.text;

    // 如果匹配刚设置到本地剪贴板的 hash，跳过自动上传
    if (currentHash && currentHash === getJustSetLocalHash()) {
      console.log(
        '[ClipboardChangedHandler] Ignoring local content just set from remote:',
        currentHash
      );
      // 清除刚设置 hash（只忽略一次）
      clearJustSetLocalHash();
      // 更新 lastLocalProfileHash，防止后续重复处理
      this.lastLocalProfileHash = currentHash;
      return;
    }
    clearJustSetLocalHash();

    if (currentHash === this.lastLocalProfileHash) return;
    this.lastLocalProfileHash = currentHash;
    if (isStartupBaseline) return;

    try {
      const uploaded = await uploadLocalClipboard(content);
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

export function getClipboardChangedHandler(): ClipboardChangedHandler {
  return ClipboardChangedHandler.getInstance();
}

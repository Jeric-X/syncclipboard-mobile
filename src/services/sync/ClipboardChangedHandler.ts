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
import { SingletonTask, waitAsync } from '@/utils/async';
import i18n from '@/i18n';
import { logStartupPoint, getStartupElapsedMs } from '../StartupTiming';

const STARTUP_BASELINE_WINDOW_MS = 2_000;

function backgroundTasksEnabled(config: AppConfig): boolean {
  return config.enableBackgroundTasks && !backgroundRuntimeState.isTempDisabled();
}

export class ClipboardChangedHandler {
  private readonly remoteClipboardProcessingTask = new SingletonTask();
  private lastRemoteProfileHash: string | null = null;
  private lastLocalProfileHash: string | null = null;
  private readonly checkedStartupBaseline = new Set<'local' | 'remote'>();

  private shouldUseStartupBaseline(
    previousHash: string | null,
    direction: 'local' | 'remote'
  ): boolean {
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
      appState: AppState.currentState,
    });
    return useBaseline;
  }

  resetLastRemoteProfileHash(): void {
    this.remoteClipboardProcessingTask.cancel();
    clearJustUploadedHash();
    this.lastRemoteProfileHash = null;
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
    const remoteHashOrText =
      content.type === 'Text' && !content.hasData
        ? content.text
        : content.profileHash || content.text;
    const { remoteContent: displayed, loadingRemote } = clipboardSyncState.getState();
    // 切服后的首份内容已可展示，不必等待旧任务收尾或新文本计算哈希。
    if (loadingRemote) {
      clipboardSyncState.setRemoteContent(content);
    }
    if (
      this.lastRemoteProfileHash === remoteHashOrText &&
      (!displayed || isSameDownload(content, displayed))
    ) {
      return;
    }
    const isStartupBaseline = this.shouldUseStartupBaseline(this.lastRemoteProfileHash, 'remote');
    this.lastRemoteProfileHash = remoteHashOrText;
    await this.remoteClipboardProcessingTask.run((signal) =>
      this.handleRemoteContent(content, signal, isStartupBaseline)
    );
  }

  private async handleRemoteContent(
    content: ClipboardContent,
    signal: AbortSignal,
    isStartupBaseline: boolean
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

    // 仅在 hash 变化时更新 state，避免覆盖已下载的 fileUri 等状态
    const stateRemote = clipboardSyncState.getState().remoteContent;
    const stateHash = stateRemote?.profileHash || stateRemote?.text;
    if (currentHash !== stateHash) {
      clipboardSyncState.setRemoteContent(content);
    }

    let fileUri: string | undefined;

    if (content.profileHash) {
      const addedItem = await historyService.addRemoteContent(content);
      fileUri = addedItem.fileUri;
    }

    const config = await waitAsync(configService.getConfig(), signal);
    if (fileUri && !content.fileUri) {
      console.log('[ClipboardChangedHandler] Found existing file in history');
      content = { ...content, fileUri };
    } else if (content.hasData && content.fileName && content.fileSize !== undefined) {
      const downloadedContent = await this.tryAutoDownload(content, config, signal);
      if (!downloadedContent) {
        return;
      }
      content = downloadedContent;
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
    if (content.type !== 'Text' && content.type !== 'Image') return;
    if (content.type === 'Image' && (config.autoCopyTextOnly || !content.fileUri)) return;

    const autoSyncEnabled = config?.autoSync ?? false;
    const bgDownloadEnabled = backgroundTasksEnabled(config) && config.enableBackgroundDownload;
    const isAppActive = AppState.currentState === 'active';
    const shouldAutoCopy = autoSyncEnabled || (!isAppActive && bgDownloadEnabled);

    if (!shouldAutoCopy) return;

    const remoteHash = content.profileHash || content.text;
    const activeServer = await waitAsync(configService.getActiveServer(), signal);

    if (!activeServer) {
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
    const isStartupBaseline = this.shouldUseStartupBaseline(this.lastLocalProfileHash, 'local');
    const config = await configService.getConfig();

    const autoSync = config?.autoSync ?? false;
    const bgUpload = backgroundTasksEnabled(config) && config.enableBackgroundUpload;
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

const clipboardChangedHandler = new ClipboardChangedHandler();

export function getClipboardChangedHandler(): ClipboardChangedHandler {
  return clipboardChangedHandler;
}

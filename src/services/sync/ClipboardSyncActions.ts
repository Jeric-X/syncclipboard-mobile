import type { ClipboardContent } from '@/types/clipboard';
import type { ProgressInfo } from '@/types/progress';
import type { ProgressDetail } from '@/types/progress';
import { historyService } from '../history/HistoryService';
import { getClientService } from '../client/ClientService';
import { configService } from '../ConfigService';
import { remoteClipboardMonitor } from './RemoteClipboardMonitor';
import { clipboardSyncState } from './SyncState';
import { clipboardMonitor } from '../clipboard/ClipboardMonitor';
import { localClipboard } from '../clipboard/LocalClipboard';
import { throwIfAborted } from '@/utils/async';
import { DedupedOperation } from '@/utils/DedupedOperation';
import { File } from 'expo-file-system';
import i18n from '@/i18n';
import { setJustUploadedHash, setJustSetLocalHash } from './JustSetHash';
import {
  cancelRemoteDownload,
  isSameContent,
  matchesLatestRemote,
  remoteClipboardWrites,
  runRemoteDownload,
} from './RemoteClipboardDownload';

// 无哈希附件下载后的本地哈希仅对当时的远端内容有效。
let localDownloadHash: { remote: ClipboardContent; hash: string } | undefined;

const _uploadOp = new DedupedOperation<ClipboardContent, boolean, ProgressInfo>(isSameContent);

/**
 * 上传文件到远程剪贴板，并将内容添加到本地历史记录。
 * - 若与正在进行的上传内容相同，则继承（共享进度），等待完成。
 * - 若不同，则取消正在进行的上传并重新开始。
 * @param content 已构建好的剪贴板内容（含 profileHash、fileUri 等）
 * @param signal 外部取消信号
 * @param onProgress 上传进度回调
 * @returns `true` 表示上传已完成
 * @throws 当被取消（AbortError）或发生其他错误时抛出
 */
export async function setRemoteClipboard(
  content: ClipboardContent,
  signal: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<boolean> {
  // 设置刚上传的 hash，防止上传的内容被立即下载回来（竞态条件）
  const profileHash = content.profileHash || content.text;
  if (profileHash) {
    setJustUploadedHash(profileHash);
  }

  return _uploadOp.execute(content, onProgress, signal, async (sig, notify) => {
    if (sig.aborted) throw new DOMException('Aborted', 'AbortError');

    const server = await configService.getActiveServer();
    if (!server) throw new Error(i18n.t('common.serverNotConfigured'));

    await historyService.addLocalContent(content);

    const beforeUpload = remoteClipboardMonitor.currentContent;
    await getClientService().setRemoteClipboard(content, notify, sig);

    // 上传完成后，更新 remoteContent
    const latest = remoteClipboardMonitor.currentContent;
    if (
      !sig.aborted &&
      (latest === beforeUpload || (latest && matchesLatestRemote(latest, content)))
    ) {
      remoteClipboardMonitor.publish(content, 'upload');
    } else if (!sig.aborted) {
      void remoteClipboardMonitor.refresh().catch((error) => {
        console.error('[ClipboardSyncActions] Failed to refresh after upload:', error);
      });
    }

    return true;
  });
}

/**
 * 上传内容到远程剪贴板，并同步更新本地剪贴板卡片的上传状态（uploadingClipboard）。
 * @param content 剪贴板内容；为 null/undefined 时自动从本地剪贴板读取
 * @returns `true` 表示上传已完成，`false` 表示无内容可上传
 */
export async function uploadLocalClipboard(content?: ClipboardContent | null): Promise<boolean> {
  const actualContent = content ?? clipboardMonitor.getLastContent();
  if (!actualContent) return false;
  const controller = new AbortController();
  clipboardSyncState.setUploadingClipboard(true);
  clipboardSyncState.setUploadProgress(null);
  try {
    return await setRemoteClipboard(actualContent, controller.signal, (info) => {
      clipboardSyncState.setUploadProgress(info);
    });
  } finally {
    clipboardSyncState.setUploadingClipboard(false);
    clipboardSyncState.setUploadProgress(null);
  }
}

/** 取消当前正在进行的本地上传（如有） */
export function cancelUploadLocalClipboard(): void {
  _uploadOp.abort();
}

/**
 * 下载远程剪贴板文件，并同步更新 UI 下载进度状态（downloadingRemote / downloadProgress）。
 * - 若与正在进行的下载内容相同，则继承（共享进度），等待完成。
 * - 若不同，则取消正在进行的下载并重新开始。
 * @param content 远程剪贴板内容；为 null/undefined 时自动从当前远程剪贴板状态读取
 * @returns 下载完成的内容；若 content 和当前远程状态均为空则返回 null
 * @throws 下载失败或被取消时抛出异常
 */
export async function downloadRemoteClipboard(
  content?: ClipboardContent | null,
  onProgress?: (info: ProgressDetail) => void,
  signal?: AbortSignal
): Promise<ClipboardContent | null> {
  const requested = content ?? clipboardSyncState.getState().remoteContent;
  if (!requested) return null;

  // 首页卡片可能带有下载后本地计算的哈希，重下当前项时使用服务器发布的描述。
  const latest = remoteClipboardMonitor.currentContent;
  const target = !content && latest && matchesLatestRemote(latest, requested) ? latest : requested;
  return runRemoteDownload(
    target,
    latest,
    onProgress,
    signal,
    async (actualContent, sig, notify) => {
      const currentRead = () => latest === remoteClipboardMonitor.currentContent;
      const cacheHash =
        actualContent.profileHash ||
        (currentRead() && localDownloadHash?.remote === latest
          ? localDownloadHash?.hash
          : undefined);
      if (cacheHash) {
        const item = await historyService.getItem(cacheHash);
        throwIfAborted(sig);
        if (
          (actualContent.profileHash || currentRead()) &&
          item?.fileUri &&
          new File(item.fileUri).exists
        ) {
          const cached = { ...actualContent, profileHash: cacheHash, fileUri: item.fileUri };
          clipboardSyncState.setRemoteContent(cached);
          return cached;
        }
      }

      clipboardSyncState.setDownloadingRemote(true);
      clipboardSyncState.setDownloadProgress(null);
      try {
        const result = await getClientService().downloadData(
          actualContent,
          (info: ProgressDetail) => {
            if (sig.aborted) return;
            clipboardSyncState.setDownloadProgress(info);
            notify(info);
          },
          sig
        );
        throwIfAborted(sig);
        if (!actualContent.profileHash && result.profileHash && latest && currentRead()) {
          localDownloadHash = { remote: latest, hash: result.profileHash };
        }
        clipboardSyncState.setState({ remoteContent: result });

        return result;
      } catch (error) {
        throwIfAborted(sig);
        throw error;
      } finally {
        clipboardSyncState.clearDownloadState();
      }
    }
  );
}

/**
 * 取消正在进行的远程剪贴板文件下载。
 */
export function cancelRemoteClipboardDownload(): void {
  cancelRemoteDownload();
}

/**
 * 刷新本地剪贴板和远程剪贴板监视器。
 * 等价于原 ClipboardSyncService.refreshContent()。
 */
export async function refreshMonitor(): Promise<void> {
  await clipboardMonitor.triggerCheck();
  await remoteClipboardMonitor.refresh();
}

/**
 * 拉取最新远程剪贴板内容。
 * @param signal 可选的取消信号
 * @returns 远程剪贴板内容
 */
export async function fetchRemoteClipboard(signal?: AbortSignal): Promise<ClipboardContent> {
  return await remoteClipboardMonitor.fetchLatest(signal);
}

/**
 * 拉取最新远程剪贴板内容，若包含未下载的文件则先下载，最后写入本地剪贴板。
 * @param onFetched 读取成功后通知调用方显示预览
 * @returns 最终写入的内容；若远程无文件或无需下载则返回 fetchLatest 的结果
 */
export async function setLocalClipboardFromRemote(
  onProgress?: (info: ProgressDetail) => void,
  signal?: AbortSignal,
  onFetched?: (content: ClipboardContent) => void
): Promise<ClipboardContent | null> {
  const { content, signal: current } = await remoteClipboardMonitor.fetchLatestSnapshot(signal);

  if (signal) throwIfAborted(signal);
  throwIfAborted(current);
  onFetched?.(content);
  const needsDownload =
    content.hasData &&
    content.fileName !== undefined &&
    content.fileSize !== undefined &&
    !content.fileUri;

  const finalContent = needsDownload
    ? await downloadRemoteClipboard(content, onProgress, signal)
    : content;
  throwIfAborted(current);
  if (finalContent && finalContent.type === 'Text') {
    await remoteClipboardWrites.acquire(...(signal ? [current, signal] : [current]));
    try {
      throwIfAborted(current);
      if (signal) throwIfAborted(signal);
      await localClipboard.setClipboardContent(finalContent, true);
    } finally {
      remoteClipboardWrites.release();
    }
    throwIfAborted(current);
    // 设置刚设置到本地剪贴板的 hash，防止 ClipboardMonitor 触发自动上传
    const hash = finalContent.profileHash || finalContent.text;
    if (hash) {
      setJustSetLocalHash(hash);
    }
  }

  return finalContent;
}

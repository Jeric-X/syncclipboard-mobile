import type { ClipboardContent } from '@/types/clipboard';
import type { ProgressInfo } from '@/types/progress';
import type { ProgressDetail } from '@/types/progress';
import { getHistoryTransferQueue } from '../history/HistoryTransferQueue';
import { getProfileId } from '@/utils/clipboard/profileId';
import { historyService } from '../history/HistoryService';
import { getClientService } from '../client/ClientService';
import { subscribeActiveClientChange } from '../ClientFactory';
import { networkAutoSwitchService } from '../NetworkAutoSwitchService';
import { configService } from '../ConfigService';
import { remoteClipboardMonitor } from './RemoteClipboardMonitor';
import { clipboardSyncState } from './SyncState';
import { clipboardMonitor } from '../clipboard/ClipboardMonitor';
import { localClipboard } from '../clipboard/LocalClipboard';
import { abortError, SingletonTask, waitAsync } from '@/utils/async';
import { DedupedOperation, wasCancelledByUser } from '@/utils/DedupedOperation';
import { File } from 'expo-file-system';
import i18n from '@/i18n';
import { setJustUploadedHash, setJustSetLocalHash } from './JustSetHash';

/** 比较两个 ClipboardContent 是否代表相同内容（用于去重继承判断） */
function isSameContent(a: ClipboardContent, b: ClipboardContent): boolean {
  if (a.type !== b.type) return false;
  if (a.profileHash && b.profileHash) return a.profileHash === b.profileHash;
  if (a.type === 'Text') return a.text === b.text;
  return a.fileName === b.fileName && a.fileSize === b.fileSize;
}

/** 附件缺少哈希时，区分同一段预览文字对应的内联文本和文件。 */
export function isSameDownload(a: ClipboardContent, b: ClipboardContent): boolean {
  // 附件哈希出现或消失时，即使同名同尺寸也要重新下载。
  if ((a.hasData || b.hasData) && Boolean(a.profileHash) !== Boolean(b.profileHash)) {
    return false;
  }
  if (a.profileHash && b.profileHash) {
    return a.type === b.type && a.profileHash === b.profileHash;
  }
  return (
    isSameContent(a, b) &&
    a.hasData === b.hasData &&
    (!a.hasData || (a.fileName === b.fileName && a.fileSize === b.fileSize))
  );
}

let uploadHasServer = false;
let currentLocalUpload: { content: ClipboardContent } | null = null;
const _uploadOp = new DedupedOperation<ClipboardContent, boolean, ProgressInfo>(isSameContent, {
  shareCancellation: 'user',
});
const _downloadOp = new DedupedOperation<ClipboardContent, ClipboardContent | null, ProgressDetail>(
  isSameDownload,
  { onProgress: (info) => clipboardSyncState.setDownloadProgress(info), shareCancellation: true }
);
const downloadTask = new SingletonTask();

// Actions 和 monitor 均为模块单例，所有下载共用这一个订阅。
remoteClipboardMonitor.addCallback((content) => _downloadOp.abortIfDifferent(content));
subscribeActiveClientChange(() => {
  // 等待选服的上传尚未绑定客户端，选服自身切服时应让这次上传继续。
  if (uploadHasServer) {
    _uploadOp.abort();
  }
  cancelRemoteClipboardDownload();
});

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
  if (signal.aborted) {
    throw abortError();
  }
  return _uploadOp.execute(content, onProgress, signal, async (sig, notify) => {
    // 快捷页可能在选服或保存期间点取消，此时还没有加入历史队列。
    if (content.hasData && content.profileHash) {
      const id = getProfileId(content.type, content.profileHash);
      sig.addEventListener(
        'abort',
        () => {
          if (wasCancelledByUser(sig)) {
            getHistoryTransferQueue().cancelTask(id, 'upload');
          }
        },
        { once: true }
      );
    }
    uploadHasServer = false;
    await waitAsync(networkAutoSwitchService.ensureCurrentServer(), sig);
    if (sig.aborted) {
      throw abortError();
    }
    uploadHasServer = true;
    const profileHash = content.profileHash || content.text;
    if (profileHash) {
      setJustUploadedHash(profileHash);
    }
    // 即使策略选中了“不使用服务器”，分享的内容也保留在本地历史。
    const savedItem = await historyService.addLocalContent(content);
    const server = await waitAsync(configService.getActiveServer(), sig);
    if (!server) {
      throw new Error(i18n.t('common.serverNotConfigured'));
    }
    if (sig.aborted) {
      throw abortError();
    }
    const historyUri = content.hasData ? savedItem?.fileUri : undefined;
    const expectedSize = historyUri && content.fileUri ? new File(content.fileUri).size : undefined;
    await getClientService().setRemoteClipboard(content, notify, sig);
    if (sig.aborted) {
      throw abortError();
    }
    // 上传时历史可能已被清空。此时保留远端身份，首页可重新下载附件。
    if (historyUri) {
      const file = new File(historyUri);
      const complete = file.exists && (expectedSize === undefined || file.size === expectedSize);
      clipboardSyncState.setRemoteContent({ ...content, fileUri: complete ? file.uri : undefined });
    } else {
      clipboardSyncState.setRemoteContent(content);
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
  const upload = { content: actualContent };
  currentLocalUpload = upload;
  clipboardSyncState.setUploadingClipboard(true);
  clipboardSyncState.setUploadProgress(null);
  try {
    return await setRemoteClipboard(actualContent, controller.signal, (info) => {
      clipboardSyncState.setUploadProgress(info);
    });
  } finally {
    if (currentLocalUpload === upload) {
      currentLocalUpload = null;
      releaseUploadCard();
    }
  }
}

/** 剪贴板请求退出后，卡片仍可取消独立运行或等待重试的历史上传。 */
function releaseUploadCard(): void {
  const queue = getHistoryTransferQueue();
  const syncDisplayedUpload = () => {
    const displayed = clipboardMonitor.getLastContent();
    if (!displayed?.profileHash) {
      return false;
    }
    const task = queue.getUploadTask(getProfileId(displayed.type, displayed.profileHash));
    if (!task) {
      return false;
    }
    if (task.status === 'running' && task.progress >= 0) {
      clipboardSyncState.setUploadProgress({
        progress: task.progress / 100,
        bytesTransferred: task.bytesTransferred,
        totalBytes: task.totalBytes ?? 0,
      });
    } else {
      clipboardSyncState.setUploadProgress(null);
    }
    return true;
  };
  const clear = () => {
    clipboardSyncState.setUploadingClipboard(false);
    clipboardSyncState.setUploadProgress(null);
  };
  if (!syncDisplayedUpload()) {
    clear();
    return;
  }
  const clearIfIdle = () => {
    if (!currentLocalUpload && syncDisplayedUpload()) {
      return;
    }
    queue.offTaskStatusChanged(clearIfIdle);
    clipboardMonitor.removeCallback(clearIfIdle);
    if (!currentLocalUpload) {
      clear();
    }
  };
  queue.onTaskStatusChanged(clearIfIdle);
  clipboardMonitor.addCallback(clearIfIdle);
}

/** 取消当前正在进行的本地上传（如有） */
export function cancelUploadLocalClipboard(): void {
  // 卡片可能已经切换到另一个历史上传，优先取消当前显示的附件。
  const displayed = clipboardMonitor.getLastContent();
  const queue = getHistoryTransferQueue();
  const displayedTask = displayed?.profileHash
    ? queue.getUploadTask(getProfileId(displayed.type, displayed.profileHash))
    : undefined;
  const target = displayedTask ? displayed : (currentLocalUpload?.content ?? displayed);
  if (!target) {
    return;
  }
  // 只取消一次，避免取消回调中重新提交的同一附件也被中断。
  if (target.profileHash) {
    queue.cancelTask(getProfileId(target.type, target.profileHash), 'upload');
  }
  _uploadOp.abortIfSame(target);
}

/** 共享下载期间，远端剪贴板已换成其他内容。 */
export class RemoteClipboardChangedError extends Error {
  constructor() {
    super(i18n.t('error.remoteClipboardChanged'));
    this.name = 'RemoteClipboardChangedError';
  }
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
  try {
    return await downloadCurrentContent(content, onProgress, signal);
  } catch (error) {
    if (error instanceof RemoteClipboardChangedError) {
      return null;
    }
    throw error;
  }
}

/** 文件和图片的协议大小是字节数。已知大小不符时需要重新下载。 */
function canReuseCachedFile(file: File, content: ClipboardContent): boolean {
  if (!file.exists) {
    return false;
  }
  const sizeIsBytes = content.type === 'Image' || content.type === 'File';
  if (!sizeIsBytes || content.fileSize === undefined) {
    return true;
  }
  const size = file.size;
  return size == null || size === content.fileSize;
}

async function downloadCurrentContent(
  content?: ClipboardContent | null,
  onProgress?: (info: ProgressDetail) => void,
  signal?: AbortSignal
): Promise<ClipboardContent | null> {
  const displayedAtStart = clipboardSyncState.getState().remoteContent;
  const actualContent = content ?? displayedAtStart;
  if (!actualContent) return null;

  const download = _downloadOp.execute(
    actualContent,
    onProgress,
    signal,
    async (shared, notify) => {
      try {
        const result = await downloadTask.run(async (token) => {
          // 检查历史记录中是否已有该文件
          if (actualContent.profileHash) {
            const cachedItem = await waitAsync(
              historyService.getItem(actualContent.profileHash),
              token
            );
            if (cachedItem?.fileUri) {
              const cachedFile = new File(cachedItem.fileUri);
              if (canReuseCachedFile(cachedFile, actualContent)) {
                const result = { ...actualContent, fileUri: cachedItem.fileUri };
                return result;
              }
            }
          }
          clipboardSyncState.setDownloadingRemote(true);
          clipboardSyncState.setDownloadProgress(null);
          try {
            await waitAsync(networkAutoSwitchService.ensureCurrentServer(), token);
            if (token.aborted) {
              throw abortError();
            }
            return await getClientService().downloadData(actualContent, notify, token);
          } finally {
            clipboardSyncState.clearDownloadState();
          }
        }, shared);
        const displayed = clipboardSyncState.getState().remoteContent;
        if (!result || shared.aborted) {
          throw abortError();
        }
        if (
          (!displayed && !displayedAtStart) ||
          (displayed &&
            (isSameDownload(displayed, actualContent) || isSameDownload(displayed, result)))
        ) {
          clipboardSyncState.setRemoteContent(result);
        } else if (
          !displayed ||
          !displayedAtStart ||
          !isSameDownload(displayed, displayedAtStart)
        ) {
          throw new RemoteClipboardChangedError();
        }
        return result;
      } catch (error) {
        if (_downloadOp.wasReplaced(shared)) {
          throw new RemoteClipboardChangedError();
        }
        if (error instanceof Error && error.name === 'AbortError') {
          return null;
        }
        throw error;
      }
    }
  );
  return waitAsync(download, signal);
}

/**
 * 取消正在进行的远程剪贴板文件下载。
 */
export function cancelRemoteClipboardDownload(): void {
  _downloadOp.abort();
}

/**
 * 刷新本地剪贴板和远程剪贴板监视器。
 * 等价于原 ClipboardSyncService.refreshContent()。
 */
export async function refreshMonitor(): Promise<void> {
  await networkAutoSwitchService.ensureCurrentServer();
  await clipboardMonitor.triggerCheck();
  await remoteClipboardMonitor.refresh();
}

/**
 * 拉取最新远程剪贴板内容。
 * @param signal 可选的取消信号
 * @returns 远程剪贴板内容
 */
export async function fetchRemoteClipboard(signal?: AbortSignal): Promise<ClipboardContent> {
  if (signal?.aborted) {
    throw abortError();
  }
  await waitAsync(networkAutoSwitchService.ensureCurrentServer(), signal);
  return waitAsync(remoteClipboardMonitor.fetchLatest(signal), signal);
}

/**
 * 拉取最新远程剪贴板内容，若包含未下载的文件则先下载，最后写入本地剪贴板。
 * @param providedcontent 可选的远程剪贴板内容；若未提供则自动获取
 * @returns 最终写入的内容；若远程无文件或无需下载则返回 fetchLatest 的结果
 */
export async function setLocalClipboardFromRemote(
  onProgress?: (info: ProgressDetail) => void,
  signal?: AbortSignal,
  providedcontent?: ClipboardContent
): Promise<ClipboardContent | null> {
  const content = providedcontent ?? (await fetchRemoteClipboard(signal));

  const needsDownload =
    content.hasData &&
    content.fileName !== undefined &&
    content.fileSize !== undefined &&
    !content.fileUri;

  const finalContent = needsDownload
    ? await downloadCurrentContent(content, onProgress, signal)
    : content;
  if (!finalContent) {
    throw abortError('Download cancelled');
  }
  if (finalContent.type === 'Text') {
    await localClipboard.setClipboardContent(finalContent, true);
    // 设置刚设置到本地剪贴板的 hash，防止 ClipboardMonitor 触发自动上传
    const hash = finalContent.profileHash || finalContent.text;
    if (hash) {
      setJustSetLocalHash(hash);
    }
  }

  return finalContent;
}

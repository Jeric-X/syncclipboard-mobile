import type { ClipboardContent } from '@/types/clipboard';
import type { ProgressInfo } from '@/types/progress';
import type { ProgressDetail } from '@/types/progress';
import { getHistoryTransferQueue, type TransferType } from '../history/HistoryTransferQueue';
import { getProfileId } from '@/utils/clipboard/profileId';
import { historyService } from '../history/HistoryService';
import { getClientService } from '../client/ClientService';
import { subscribeActiveClientChange } from '../ClientFactory';
import { networkAutoSwitchService } from '../NetworkAutoSwitchService';
import { configService } from '../ConfigService';
import { remoteClipboardMonitor } from './RemoteClipboardMonitor';
import { clipboardSyncState } from './SyncState';
import {
  getAutoSyncSignal,
  hasPriorityTransfer,
  pendingTransfer,
  registerClipboardTransfers,
  rememberCompletedUpload,
  resumeTransfer,
} from './autoSyncPause';
import { isSameContent, isSameDownload } from './clipboardTransfer';
import { clipboardMonitor } from '../clipboard/ClipboardMonitor';
import { localClipboard } from '../clipboard/LocalClipboard';
import { abortError, SingletonTask, throwIfAborted, waitAsync } from '@/utils/async';
import { DedupedOperation } from '@/utils/DedupedOperation';
import { File } from 'expo-file-system';
import i18n from '@/i18n';
import {
  clearJustUploadedHash,
  getJustUploadedHash,
  setJustUploadedHash,
  setJustSetLocalHash,
} from './JustSetHash';

export { isSameDownload };

interface UploadProgress {
  stage: 'history' | 'upload';
  progress: ProgressInfo | null;
}

let uploadHasServer = false;
let latestUploadProgress: UploadProgress | undefined;
const _uploadOp = new DedupedOperation<ClipboardContent, boolean, UploadProgress>(isSameContent, {
  onProgress: (event) => {
    latestUploadProgress = event;
  },
});
const _downloadOp = new DedupedOperation<ClipboardContent, ClipboardContent | null, ProgressDetail>(
  isSameDownload,
  { shareCancellation: true }
);
const downloadTask = new SingletonTask();

registerClipboardTransfers({ upload: _uploadOp, download: _downloadOp });

// 自动流程退出时，保留可供悬浮窗复用的同向传输。
function followAutoCancellation<T>(
  transfer: typeof _uploadOp | typeof _downloadOp,
  result: Promise<T>,
  signal: AbortSignal
): Promise<T> {
  const current = transfer.signal;
  const cancel = () => {
    if (current === transfer.signal && !pendingTransfer(current)) {
      transfer.abort();
    }
  };
  signal.addEventListener('abort', cancel, { once: true });
  return result.finally(() => signal.removeEventListener('abort', cancel));
}

// Actions 和 monitor 均为模块单例，所有下载共用这一个订阅。
remoteClipboardMonitor.addCallback((content) => _downloadOp.abortIfDifferent(content));
subscribeActiveClientChange(() => {
  // 等待选服的上传尚未绑定客户端，选服自身切服时应让这次上传继续。
  if (uploadHasServer) {
    _uploadOp.abort();
    resumeTransfer();
  }
  _downloadOp.abort();
});

/** 清空历史时，等待选服的上传也要取消。 */
export function cancelClipboardTransfers(): void {
  resumeTransfer();
  _uploadOp.abort();
  _downloadOp.abort();
}

/**
 * 上传文件到远程剪贴板，并将内容添加到本地历史记录。
 * - 若与正在进行的上传内容相同，则继承（共享进度），等待完成。
 * - 若不同，则取消正在进行的上传并重新开始。
 * @param content 已构建好的剪贴板内容（含 profileHash、fileUri 等）
 * @param signal 外部取消信号
 * @param progress 现有回调只接收网络字节。首页菜单用分阶段回调开启可取消的历史保存。
 * @returns `true` 表示上传已完成
 * @throws 当被取消（AbortError）或发生其他错误时抛出
 */
export async function setRemoteClipboard(
  content: ClipboardContent,
  signal: AbortSignal,
  progress?:
    | ((info: ProgressInfo) => void)
    | {
        onStage: (stage: UploadProgress['stage'], info: ProgressInfo | null) => void;
      }
): Promise<boolean> {
  throwIfAborted(signal);
  const uploaded = resumeTransfer();
  if (uploaded && isSameContent(uploaded, content)) {
    return true;
  }
  const report = (event: UploadProgress) => {
    if (signal.aborted) {
      return;
    }
    if (typeof progress === 'function') {
      if (event.stage === 'upload' && event.progress) {
        progress(event.progress);
      }
    } else {
      progress?.onStage(event.stage, event.progress);
    }
  };
  const run = async (sig: AbortSignal, notify: (event: UploadProgress) => void) => {
    latestUploadProgress = undefined;
    uploadHasServer = false;
    await waitAsync(networkAutoSwitchService.ensureCurrentServer(), sig);
    throwIfAborted(sig);
    uploadHasServer = true;
    const profileHash = content.profileHash || content.text;
    // 即使策略选中了“不使用服务器”，分享的内容也保留在本地历史。
    // 由发起方决定保存方式。加入同一上传的调用共用任务信号和阶段通知。
    const staged = typeof progress === 'object';
    notify({ stage: 'history', progress: null });
    throwIfAborted(sig);
    let saving = true;
    const reportSave = (info: ProgressInfo) => {
      if (saving && !sig.aborted) {
        notify({ stage: 'history', progress: info });
      }
    };
    const savedItem = staged
      ? await historyService.addLocalContent(content, sig, reportSave)
      : await historyService.addLocalContent(content);
    saving = false;
    throwIfAborted(sig);
    notify({ stage: 'upload', progress: null });
    throwIfAborted(sig);
    const server = await waitAsync(configService.getActiveServer(), sig);
    if (!server) {
      throw new Error(i18n.t('common.serverNotConfigured'));
    }
    throwIfAborted(sig);
    const historyUri = content.hasData ? savedItem?.fileUri : undefined;
    const expectedSize = historyUri && content.fileUri ? new File(content.fileUri).size : undefined;
    // 发布前才标记回流。共享任务被取消时同步清理，避免旧请求返回后误清新标记。
    if (profileHash) {
      setJustUploadedHash(profileHash);
      sig.addEventListener(
        'abort',
        () => {
          if (getJustUploadedHash() === profileHash) {
            clearJustUploadedHash();
          }
        },
        { once: true }
      );
    }
    await getClientService().setRemoteClipboard(
      content,
      (info) => {
        notify({ stage: 'upload', progress: info });
      },
      sig
    );
    throwIfAborted(sig);
    // 单条历史的附件可能已被删除，此时仍保留远端身份。
    if (historyUri) {
      const file = new File(historyUri);
      const complete = file.exists && (expectedSize === undefined || file.size === expectedSize);
      clipboardSyncState.setRemoteContent({ ...content, fileUri: complete ? file.uri : undefined });
    } else {
      clipboardSyncState.setRemoteContent(content);
    }
    rememberCompletedUpload(sig, content);
    return true;
  };
  const automatic = signal === getAutoSyncSignal();
  const upload = _uploadOp.execute(content, report, automatic ? null : signal, run);
  // execute 会同步启动新任务并清空快照。只有加入进行中的上传时才有进度可回放。
  if (typeof progress === 'object' && latestUploadProgress) {
    report(latestUploadProgress);
  }
  return automatic ? followAutoCancellation(_uploadOp, upload, signal) : upload;
}

/**
 * 上传内容到远程剪贴板，并同步更新本地剪贴板卡片的上传状态（uploadingClipboard）。
 * @param content 剪贴板内容；为 null/undefined 时自动从本地剪贴板读取
 * @param signal 自动上传传入当前自动同步的取消信号，手动上传独立执行
 * @returns `true` 表示上传已完成，`false` 表示无内容可上传
 */
export async function uploadLocalClipboard(
  content?: ClipboardContent | null,
  signal: AbortSignal = new AbortController().signal
): Promise<boolean> {
  if (hasPriorityTransfer()) {
    return false;
  }
  const actualContent = content ?? clipboardMonitor.getLastContent();
  if (!actualContent) return false;
  clipboardSyncState.setUploadProgress(actualContent, null);
  try {
    return await setRemoteClipboard(actualContent, signal, (info) => {
      clipboardSyncState.setUploadProgress(actualContent, info);
    });
  } finally {
    clipboardSyncState.clearUploadState(actualContent);
  }
}

/** 手动取消本次内容及其在历史队列中共享的同向传输。 */
export function cancelClipboardTransfer(type: TransferType, content: ClipboardContent): void {
  const operation = type === 'upload' ? _uploadOp : _downloadOp;
  operation.abortIfSame(content);
  if (content.profileHash) {
    getHistoryTransferQueue().cancelTask(getProfileId(content.type, content.profileHash), type);
  }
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
 * @param autoDownloadSignal 自动处理任务的取消信号；首页手动下载不传
 * @returns 下载完成的内容；若 content 和当前远程状态均为空则返回 null
 * @throws 下载失败或被取消时抛出异常
 */
export async function downloadRemoteClipboard(
  content?: ClipboardContent | null,
  onProgress?: (info: ProgressDetail) => void,
  autoDownloadSignal?: AbortSignal
): Promise<ClipboardContent | null> {
  try {
    if (hasPriorityTransfer()) {
      return null;
    }
    return await downloadCurrentContent(content, onProgress, autoDownloadSignal, true);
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
  signal?: AbortSignal,
  automatic = false
): Promise<ClipboardContent | null> {
  const displayedAtStart = clipboardSyncState.getState().remoteContent;
  const actualContent = content ?? displayedAtStart;
  if (!actualContent) return null;

  throwIfAborted(signal);
  resumeTransfer();
  const download = _downloadOp.execute(
    actualContent,
    onProgress,
    automatic ? null : signal,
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
          clipboardSyncState.setDownloadProgress(actualContent, null);
          const reportProgress = (info: ProgressDetail) => {
            if (token.aborted) {
              return;
            }
            clipboardSyncState.setDownloadProgress(actualContent, info);
            notify(info);
          };
          try {
            await waitAsync(networkAutoSwitchService.ensureCurrentServer(), token);
            if (pendingTransfer(shared)) {
              await pendingTransfer(shared);
            }
            throwIfAborted(token);
            return await getClientService().downloadData(actualContent, reportProgress, token);
          } finally {
            clipboardSyncState.clearDownloadState(actualContent);
          }
        }, shared);
        if (pendingTransfer(shared)) {
          await pendingTransfer(shared);
        }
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
  const result =
    automatic && signal ? followAutoCancellation(_downloadOp, download, signal) : download;
  return waitAsync(result, signal);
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

  if (signal?.aborted) {
    throw abortError();
  }
  const needsDownload =
    content.hasData &&
    content.fileName !== undefined &&
    content.fileSize !== undefined &&
    !content.fileUri;

  if (!needsDownload && pendingTransfer(_downloadOp.signal)) {
    _downloadOp.abort();
  }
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

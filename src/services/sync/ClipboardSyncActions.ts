import { throwIfAborted } from '@/utils/abort';
import type { ClipboardContent } from '@/types/clipboard';
import type { ProgressInfo } from '@/types/progress';
import type { ProgressDetail } from '@/types/progress';
import { historyService } from '../history/HistoryService';
import { ClientService } from '../client/ClientService';
import {
  requireClipboardSession,
  runClipboardOperation,
  type ClipboardSyncSession,
} from './ClipboardSyncSession';
import { refreshRemoteClipboard, fetchClipboardProfile } from './RemoteClipboardSync';
export { fetchRemoteClipboard } from './RemoteClipboardSync';
import { clipboardSyncState } from './SyncState';
import { clipboardMonitor } from '../clipboard/ClipboardMonitor';
import { localClipboard } from '../clipboard/LocalClipboard';
import { AsyncSemaphore } from '@/utils/AsyncSemaphore';
import { DedupedOperation } from '@/utils/DedupedOperation';
import { File } from 'expo-file-system';
import { setJustUploadedHash, setJustSetLocalHash } from './JustSetHash';

/** 比较两个 ClipboardContent 是否代表相同内容（用于去重继承判断） */
function isSameContent(a: ClipboardContent, b: ClipboardContent): boolean {
  if (a.type !== b.type) return false;
  if (a.profileHash && b.profileHash) return a.profileHash === b.profileHash;
  if (a.type === 'Text') return a.text === b.text;
  return a.fileName === b.fileName && a.fileSize === b.fileSize;
}

type Transfer = { content: ClipboardContent; session: ClipboardSyncSession };
const sameTransfer = (a: Transfer, b: Transfer) =>
  a.session === b.session && isSameContent(a.content, b.content);

const remoteProfileMutex = new AsyncSemaphore(1);
const _uploadOp = new DedupedOperation<Transfer, boolean, ProgressInfo>(sameTransfer);
const _downloadOp = new DedupedOperation<Transfer, ClipboardContent | null, ProgressDetail>(
  sameTransfer
);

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
  const session = await requireClipboardSession();
  return uploadContent(content, session, signal, onProgress);
}

async function uploadContent(
  content: ClipboardContent,
  session: ClipboardSyncSession,
  signal: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
) {
  throwIfAborted(session.signal);
  // 设置刚上传的 hash，防止上传的内容被立即下载回来（竞态条件）
  const profileHash = content.profileHash || content.text;
  if (profileHash) {
    setJustUploadedHash(profileHash);
  }

  return runClipboardOperation(session, signal, (linked) =>
    _uploadOp.execute({ content, session }, onProgress, linked, (sig, notify) =>
      remoteProfileMutex.run(sig, async () => {
        if (sig.aborted) throw new DOMException('Aborted', 'AbortError');

        await historyService.addLocalContent(content);
        throwIfAborted(sig);
        await new ClientService(session).setRemoteClipboard(content, notify, sig);
        throwIfAborted(sig);

        // 上传完成后，更新 remoteContent
        clipboardSyncState.setRemoteContent(content);

        return true;
      })
    )
  );
}

/**
 * 上传内容到远程剪贴板，并同步更新本地剪贴板卡片的上传状态（uploadingClipboard）。
 * @param content 剪贴板内容；为 null/undefined 时自动从本地剪贴板读取
 * @returns `true` 表示上传已完成，`false` 表示无内容可上传
 */
export async function uploadLocalClipboard(
  content?: ClipboardContent | null,
  signal?: AbortSignal
): Promise<boolean> {
  const actualContent = content ?? clipboardMonitor.getLastContent();
  if (!actualContent) return false;
  const session = await requireClipboardSession();
  throwIfAborted(session.signal);
  throwIfAborted(signal);
  clipboardSyncState.setUploadingClipboard(true);
  clipboardSyncState.setUploadProgress(null);
  try {
    return await uploadContent(actualContent, session, signal ?? session.signal, (info) => {
      clipboardSyncState.setUploadProgress(info);
    });
  } finally {
    if (!session.signal.aborted) clipboardSyncState.clearUploadState();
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
  const actualContent = content ?? clipboardSyncState.getState().remoteContent;
  if (!actualContent) return null;

  const session = await requireClipboardSession();
  return runClipboardOperation(session, signal, (linked) =>
    _downloadOp.execute({ content: actualContent, session }, onProgress, linked, (sig, notify) =>
      withRemoteClipboardDownload(session, sig, (download) => download(actualContent, notify))
    )
  );
}

type DownloadAttachment = (
  content: ClipboardContent,
  progress?: (info: ProgressDetail) => void
) => Promise<ClipboardContent>;
let activeDownload: AbortController | undefined;

/** 下载侧从读取、应用远端记录到写本机剪贴板，始终持有与上传共用的锁。 */
export function withRemoteClipboardDownload<T>(
  session: ClipboardSyncSession,
  signal: AbortSignal | undefined,
  apply: (download: DownloadAttachment, signal: AbortSignal) => Promise<T>
) {
  return runClipboardOperation(session, signal, (linked) =>
    remoteProfileMutex.run(linked, () =>
      apply((content, progress) => downloadContent(content, session, linked, progress), linked)
    )
  );
}

async function downloadContent(
  actualContent: ClipboardContent,
  session: ClipboardSyncSession,
  signal: AbortSignal,
  onProgress?: (info: ProgressDetail) => void
) {
  // 检查历史记录中是否已有该文件
  if (actualContent.profileHash) {
    const cachedItem = await historyService.getItem(actualContent.profileHash);
    throwIfAborted(session.signal);
    throwIfAborted(signal);
    if (cachedItem?.fileUri) {
      const cachedFile = new File(cachedItem.fileUri);
      if (cachedFile.exists) {
        const result = { ...actualContent, fileUri: cachedItem.fileUri };
        return result;
      }
    }
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  throwIfAborted(signal);
  signal.addEventListener('abort', abort);
  activeDownload = controller;
  clipboardSyncState.setDownloadingRemote(true);
  clipboardSyncState.setDownloadProgress(null);
  try {
    const result = await new ClientService(session).downloadData(
      actualContent,
      (info) => {
        if (controller.signal.aborted) return;
        clipboardSyncState.setDownloadProgress(info);
        onProgress?.(info);
      },
      controller.signal
    );
    throwIfAborted(controller.signal);
    clipboardSyncState.setState({ remoteContent: result });
    return result;
  } finally {
    signal.removeEventListener('abort', abort);
    activeDownload = undefined;
    if (!session.signal.aborted) clipboardSyncState.clearDownloadState();
  }
}

/**
 * 取消正在进行的远程剪贴板文件下载。
 */
export function cancelRemoteClipboardDownload(): void {
  _downloadOp.abort();
  activeDownload?.abort();
}

/**
 * 刷新本地剪贴板和远程剪贴板监视器。
 * 等价于原 ClipboardSyncService.refreshContent()。
 */
export async function refreshMonitor(): Promise<void> {
  await clipboardMonitor.triggerCheck();
  await refreshRemoteClipboard();
}

/**
 * 拉取最新远程剪贴板内容，若包含未下载的文件则先下载，最后写入本地剪贴板。
 * @param onContent 获取元数据后的预览回调
 * @returns 最终写入的内容；若远程无文件或无需下载则返回 fetchLatest 的结果
 */
export async function setLocalClipboardFromRemote(
  onProgress?: (info: ProgressDetail) => void,
  signal?: AbortSignal,
  onContent?: (content: ClipboardContent) => void
): Promise<ClipboardContent | null> {
  const session = await requireClipboardSession();
  return withRemoteClipboardDownload(session, signal, async (download, linked) => {
    const content = await fetchClipboardProfile(session, linked);

    throwIfAborted(session.signal);
    onContent?.(content);
    const needsDownload =
      content.hasData &&
      content.fileName !== undefined &&
      content.fileSize !== undefined &&
      !content.fileUri;

    const finalContent = needsDownload ? await download(content, onProgress) : content;
    throwIfAborted(session.signal);
    throwIfAborted(linked);
    if (finalContent && finalContent.type === 'Text') {
      await localClipboard.setClipboardContent(finalContent, true, linked);
      throwIfAborted(session.signal);
      // 设置刚设置到本地剪贴板的 hash，防止 ClipboardMonitor 触发自动上传
      const hash = finalContent.profileHash || finalContent.text;
      if (hash) {
        setJustSetLocalHash(hash);
      }
    }

    return finalContent;
  });
}

import type { ClipboardContent } from '@/types/clipboard';
import type { ProgressDetail } from '@/types/progress';
import { AsyncSemaphore, SingletonTask, throwIfAborted } from '@/utils/async';

/** 比较两个 ClipboardContent 是否代表相同内容（用于去重继承判断） */
export function isSameContent(a: ClipboardContent, b: ClipboardContent): boolean {
  if (a.type !== b.type) return false;
  if (a.profileHash && b.profileHash) return a.profileHash === b.profileHash;
  if (a.type === 'Text') return a.text === b.text;
  return a.fileName === b.fileName && a.fileSize === b.fileSize;
}

function isSameRemoteContent(a: ClipboardContent, b: ClipboardContent): boolean {
  if (!isSameContent(a, b)) return false;
  if (a.profileHash && b.profileHash) return true;
  return (
    a.hasData === b.hasData &&
    (!a.hasData || (a.fileName === b.fileName && a.fileSize === b.fileSize))
  );
}

const downloadTask = new SingletonTask();
// 已提交的系统剪贴板写入不能撤回，新内容等待它结束后再写。
export const remoteClipboardWrites = new AsyncSemaphore(1);

export interface RemoteClipboardSnapshot {
  content: ClipboardContent;
  signal: AbortSignal;
}

interface ActiveDownload {
  content: ClipboardContent;
  progress: Set<(info: ProgressDetail) => void>;
  result: Promise<ClipboardContent | undefined>;
}

let activeDownload: ActiveDownload | undefined;
let observed: { content: ClipboardContent; controller: AbortController } | undefined;

export function getObservedRemoteContent(): ClipboardContent | undefined {
  return observed?.content;
}

/** 新收到的附件缺少哈希时，不能沿用上一次同名同尺寸附件的已知哈希。 */
export function matchesLatestRemote(previous: ClipboardContent, latest: ClipboardContent): boolean {
  if (previous.hasData && previous.profileHash && !latest.profileHash) return false;
  return isSameRemoteContent(previous, latest);
}

/** 收到新内容时取消不同项的下载。重复通知保留正在执行或排队的任务。 */
function cancelDownloadIfChanged(content: ClipboardContent): void {
  if (!activeDownload) return;
  if (!matchesLatestRemote(activeDownload.content, content)) cancelRemoteDownload();
  else if (content.profileHash && !activeDownload.content.profileHash)
    activeDownload.content = content;
}

/** 向公共下载流程报告远端内容，同时为异步回调保存本次内容的有效期。 */
export function observeRemoteClipboard(content: ClipboardContent): AbortSignal {
  cancelDownloadIfChanged(content);
  if (!observed || !matchesLatestRemote(observed.content, content)) {
    observed?.controller.abort();
    observed = { content, controller: new AbortController() };
  } else if (content.profileHash && !observed.content.profileHash) {
    observed.content = content;
  }
  return observed.controller.signal;
}

export function cancelRemoteDownload(): void {
  activeDownload = undefined;
  downloadTask.cancel();
}

export async function runRemoteDownload(
  content: ClipboardContent,
  onProgress: ((info: ProgressDetail) => void) | undefined,
  signal: AbortSignal | undefined,
  run: (
    content: ClipboardContent,
    signal: AbortSignal,
    notify: (info: ProgressDetail) => void
  ) => Promise<ClipboardContent>
): Promise<ClipboardContent | null> {
  if (signal) throwIfAborted(signal);
  if (observed && !matchesLatestRemote(content, observed.content)) return null;
  const currentContent =
    !content.profileHash && observed?.content.profileHash ? observed.content : content;
  cancelDownloadIfChanged(currentContent);
  if (!activeDownload) {
    const progress = new Set<(info: ProgressDetail) => void>();
    const download: ActiveDownload = {
      content: currentContent,
      progress,
      result: downloadTask.run(
        (active) =>
          run(download.content, active, (info) => {
            progress.forEach((callback) => callback(info));
          }),
        signal
      ),
    };
    activeDownload = download;
    // 任务结束前，同内容调用者共用结果与进度。旧任务收尾不能清掉新任务。
    try {
      if (onProgress) progress.add(onProgress);
      return (await download.result) ?? null;
    } finally {
      if (activeDownload === download) activeDownload = undefined;
    }
  }

  if (onProgress) activeDownload.progress.add(onProgress);
  return (await activeDownload.result) ?? null;
}

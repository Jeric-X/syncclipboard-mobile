import type { ClipboardContent } from '@/types/clipboard';
import type { ProgressDetail } from '@/types/progress';
import { DedupedOperation } from '@/utils/DedupedOperation';

import { AsyncSemaphore, throwIfAborted } from '@/utils/async';

/** 比较两个 ClipboardContent 是否代表相同内容（用于去重继承判断） */
export function isSameContent(a: ClipboardContent, b: ClipboardContent): boolean {
  if (a.type !== b.type) return false;
  if (a.profileHash && b.profileHash) return a.profileHash === b.profileHash;
  if (a.type === 'Text') return a.text === b.text;
  return a.fileName === b.fileName && a.fileSize === b.fileSize;
}

export function isSameRemoteContent(a: ClipboardContent, b: ClipboardContent): boolean {
  if (!isSameContent(a, b)) return false;
  if (a.profileHash && b.profileHash) return true;
  return (
    a.hasData === b.hasData &&
    (!a.hasData || (a.fileName === b.fileName && a.fileSize === b.fileSize))
  );
}

interface HistoryDownloadSignals {
  transfer?: AbortSignal;
  superseded?: AbortSignal;
}

const historyDownloadSignals = new WeakMap<AbortSignal, HistoryDownloadSignals>();

/** 用户取消可中止传输，远端换项只结束当前剪贴板对历史附件的等待。 */
export function getHistoryDownloadSignals(signal?: AbortSignal): HistoryDownloadSignals {
  return (signal && historyDownloadSignals.get(signal)) ?? { transfer: signal };
}

const downloadPermit = new AsyncSemaphore(1);
// 已提交的系统剪贴板写入不能撤回，新内容等待它结束后再写。
export const remoteClipboardWrites = new AsyncSemaphore(1);

function createDownloadOperation() {
  return new DedupedOperation<ClipboardContent, ClipboardContent | null, ProgressDetail>(
    isSameRemoteContent
  );
}

const snapshots = new WeakMap<ClipboardContent, AbortSignal>();
let downloads = createDownloadOperation();
let observed: { content: ClipboardContent; controller: AbortController } | undefined;

export function getObservedRemoteContent(): ClipboardContent | undefined {
  return observed?.content;
}

/** 记录当前远端内容，立即通知旧内容的处理者停止。 */
export function observeRemoteClipboard(content: ClipboardContent): AbortSignal {
  if (!observed || !isSameRemoteContent(observed.content, content)) {
    observed?.controller.abort();
    cancelRemoteDownload();
    observed = { content, controller: new AbortController() };
  } else if (content.profileHash && !observed.content.profileHash) {
    observed.content = content;
  }
  const signal = observed.controller.signal;
  snapshots.set(content, signal);
  return signal;
}

/** 调用点持有旧快照时，保留它原来的取消状态。 */
export function getRemoteSnapshotSignal(content: ClipboardContent): AbortSignal {
  const known = snapshots.get(content);
  if (known) return known;
  if (!observed || isSameRemoteContent(observed.content, content))
    return observeRemoteClipboard(content);
  const stale = new AbortController();
  stale.abort();
  return stale.signal;
}

export function cancelRemoteDownload(): void {
  downloads.abort();
  downloads = createDownloadOperation();
}

export async function runRemoteDownload(
  content: ClipboardContent,
  onProgress: ((info: ProgressDetail) => void) | undefined,
  signal: AbortSignal | undefined,
  run: (signal: AbortSignal, notify: (info: ProgressDetail) => void) => Promise<ClipboardContent>
): Promise<ClipboardContent | null> {
  if (signal) throwIfAborted(signal);
  const current = getRemoteSnapshotSignal(content);
  if (current.aborted) return null;
  return downloads.execute(content, onProgress, signal, async (active, notify) => {
    const historyTransfer = new AbortController();
    const cancelHistoryTransfer = () => {
      if (!current.aborted) historyTransfer.abort();
    };
    active.addEventListener('abort', cancelHistoryTransfer);
    historyDownloadSignals.set(active, { transfer: historyTransfer.signal, superseded: current });
    try {
      return await downloadPermit.run([active], () => run(active, notify));
    } catch (error) {
      if (active.aborted && !signal?.aborted) return null;
      throw error;
    } finally {
      active.removeEventListener('abort', cancelHistoryTransfer);
      historyDownloadSignals.delete(active);
    }
  });
}

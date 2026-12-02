import type { ClipboardContent } from '@/types/clipboard';
import type { ProgressDetail } from '@/types/progress';
import { DedupedOperation } from '@/utils/DedupedOperation';

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted)
    throw Object.assign(new Error('Operation was aborted'), { name: 'AbortError' });
}

/** 可取消等待的异步信号量。操作完成后归还许可，或直接移交给下一个等待者。 */
class AsyncSemaphore {
  constructor(private available: number) {
    if (!Number.isSafeInteger(available) || available < 1)
      throw new RangeError('Expected a positive permit count');
  }
  private readonly waiting = new Set<() => void>();

  async run<T>(signals: AbortSignal[], operation: () => Promise<T>): Promise<T> {
    signals.forEach(throwIfAborted);
    if (this.available === 0) {
      await new Promise<void>((resolve, reject) => {
        const enter = () => {
          removeListeners();
          resolve();
        };
        const cancel = () => {
          removeListeners();
          this.waiting.delete(enter);
          reject(Object.assign(new Error('Operation was aborted'), { name: 'AbortError' }));
        };
        const removeListeners = () =>
          signals.forEach((s) => s.removeEventListener('abort', cancel));
        this.waiting.add(enter);
        signals.forEach((s) => s.addEventListener('abort', cancel));
      });
    } else {
      this.available--;
    }
    try {
      signals.forEach(throwIfAborted);
      return await operation();
    } finally {
      const next = this.waiting.values().next();
      if (next.done) this.available++;
      else {
        this.waiting.delete(next.value);
        next.value();
      }
    }
  }
}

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

const downloadScopes = new WeakMap<AbortSignal, AbortSignal>();

/** 历史队列独立管理传输；远端变化时只结束当前剪贴板调用者的等待。 */
export async function waitForCurrentHistoryAttachment<T>(
  signal: AbortSignal | undefined,
  start: (signal?: AbortSignal) => Promise<T>
): Promise<T> {
  const current = signal && downloadScopes.get(signal);
  if (!current || !signal) return start(signal);
  throwIfAborted(signal);
  // 历史附件按 profileId 寻址，远端剪贴板换项后仍可完成；保留用户显式取消。
  const historyRequest = new AbortController();
  const cancel = () => {
    if (!current.aborted) historyRequest.abort();
  };
  let superseded!: () => void;
  const changed = new Promise<never>((_, reject) => {
    superseded = () =>
      reject(Object.assign(new Error('Remote clipboard changed'), { name: 'AbortError' }));
  });
  current.addEventListener('abort', superseded);
  signal.addEventListener('abort', cancel);
  try {
    return await Promise.race([start(historyRequest.signal), changed]);
  } finally {
    current.removeEventListener('abort', superseded);
    signal.removeEventListener('abort', cancel);
  }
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
    downloadScopes.set(active, current);
    try {
      return await downloadPermit.run([active], () => run(active, notify));
    } catch (error) {
      if (active.aborted && !signal?.aborted) return null;
      throw error;
    }
  });
}

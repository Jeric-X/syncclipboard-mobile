import type { ClipboardContent } from '@/types/clipboard';

/** 主界面和独立快捷窗口共用同一轮自动同步。手动操作使用各自的取消信号。 */
let automatic = new AbortController();
let lastResume: { time: number; expired: AbortSignal } | undefined;
let pauseCount = 0;
let priorityCount = 0;

export type TransferDirection = 'upload' | 'download';
interface Transfer {
  readonly signal: AbortSignal | undefined;
  abort(): void;
}

let transfers: Record<TransferDirection, Transfer> | undefined;
let pending:
  | {
      operation: Transfer;
      signal: AbortSignal;
      ready: Promise<void>;
      resume: () => void;
      uploaded?: ClipboardContent;
    }
  | undefined;

/** 由同步服务提供共用的上传、下载操作。 */
export function registerClipboardTransfers(operations: Record<TransferDirection, Transfer>): void {
  transfers = operations;
}

/** 反向请求立即停止。同向上传可先完成，下载结果保留到悬浮窗确认内容。 */
function prepareTransfer(direction: TransferDirection): void {
  if (!transfers) {
    return;
  }
  transfers[direction === 'upload' ? 'download' : 'upload'].abort();
  const operation = transfers[direction];
  const signal = operation.signal;
  if (!signal) {
    return;
  }
  let resume!: () => void;
  const ready = new Promise<void>((resolve) => {
    resume = resolve;
  });
  pending = { operation, signal, ready, resume };
  signal.addEventListener('abort', resumeTransfer, { once: true });
}

/** 只在悬浮窗还在识别内容时，保留刚成功的上传。 */
export function rememberCompletedUpload(signal: AbortSignal, content: ClipboardContent): void {
  if (pending?.signal === signal) {
    pending.uploaded = content;
  }
}

/** 确认内容后释放等待，返回识别期间已经上传成功的内容。 */
export function resumeTransfer(): ClipboardContent | undefined {
  const current = pending;
  if (current) {
    pending = undefined;
    current.signal.removeEventListener('abort', resumeTransfer);
    current.resume();
  }
  return current?.uploaded;
}

/** 只等待当前被保留的同向请求。 */
export function pendingTransfer(signal?: AbortSignal): Promise<void> | undefined {
  return pending && pending.signal === signal ? pending.ready : undefined;
}

/** 悬浮窗识别内容和执行传输期间，首页普通传输不能抢占它。 */
export function hasPriorityTransfer(): boolean {
  return priorityCount > 0;
}

/** 恢复只对之后开始的读取生效。 */
export function getAutoSyncSignal(readStartedAt?: number): AbortSignal {
  if (lastResume && readStartedAt !== undefined && readStartedAt < lastResume.time) {
    return lastResume.expired;
  }
  return automatic.signal;
}

/** 申请一次暂停。任务取消或调用返回的释放函数时归还，最后一个持有者退出后恢复。 */
export function pauseAutoSync(signal?: AbortSignal, direction?: TransferDirection): () => void {
  if (signal?.aborted) {
    return () => {};
  }
  pauseCount++;
  if (direction) {
    priorityCount++;
    if (priorityCount === 1) {
      prepareTransfer(direction);
    }
  }
  let released = false;
  const release = () => {
    if (released) {
      return;
    }
    released = true;
    signal?.removeEventListener('abort', release);
    if (direction) {
      priorityCount--;
      if (priorityCount === 0 && pending) {
        // 没有识别出内容就退出，取消仍在途的请求，已完成的上传只需释放引用。
        const { operation, signal } = pending;
        resumeTransfer();
        if (operation.signal === signal) {
          operation.abort();
        }
      }
    }
    pauseCount--;
    if (pauseCount === 0) {
      lastResume = { time: performance.now(), expired: automatic.signal };
      automatic = new AbortController();
    }
  };
  signal?.addEventListener('abort', release, { once: true });
  automatic.abort();
  return release;
}

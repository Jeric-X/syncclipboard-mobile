import { subscribeToAbort } from '@/utils/async';

export type TransferDirection = 'upload' | 'download';
type Transfer = { abort(): void };

let automatic = new AbortController();
let pauseCount = 0;
let interruptSyncDecision: (() => void) | undefined;
let priorityCount = 0;
let transfers: Record<TransferDirection, Transfer> | undefined;
let reserved: Transfer | undefined;
let resumeDownload: (() => void) | undefined;

/** 注册剪贴板操作，供悬浮窗中断反向传输。 */
export function registerClipboardTransfers(operations: Record<TransferDirection, Transfer>): void {
  transfers = operations;
}

/** Handler 收到变化时获取当前信号，暂停时中止这一轮自动同步。 */
export function getAutoSyncSignal(): AbortSignal {
  return automatic.signal;
}

/** 悬浮窗工作期间，首页普通传输不能抢占它。 */
export function hasPriorityTransfer(): boolean {
  return priorityCount > 0;
}

/** 暂停时结束自动流程。同向传输仍可被悬浮窗复用，反向传输已单独取消。 */
export async function runClipboardTransfer<T>(
  signal: AbortSignal | undefined,
  run: (transferSignal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  const disconnect = subscribeToAbort([signal], () => {
    if (!hasPriorityTransfer()) {
      controller.abort();
    }
  });
  try {
    return await run(controller.signal);
  } finally {
    disconnect();
  }
}

/** 仅当下载先完成时暂存结果，让正在读取远端信息的悬浮窗加入同一次下载。 */
export function pendingDownload(): Promise<void> | undefined {
  if (reserved && reserved === transfers?.download) {
    return new Promise((resolve) => {
      resumeDownload = resolve;
    });
  }
}

/** 确认内容后交给原有的传输去重逻辑。无需传输或任务提前退出时，调用方可取消旧操作。 */
export function takeReservedTransfer(): Transfer | undefined {
  const transfer = reserved;
  reserved = undefined;
  resumeDownload?.();
  resumeDownload = undefined;
  return transfer;
}

/** 任务结束或取消时释放，最后一个任务退出后恢复自动同步。 */
export function pauseAutoSync(
  signal?: AbortSignal,
  direction?: TransferDirection,
  onInterrupt?: () => void
): () => void {
  if (signal?.aborted) {
    return () => {};
  }
  pauseCount++;
  // 先占用一次暂停，再结束同步判定，避免手动任务期间恢复自动同步。
  interruptSyncDecision?.();
  interruptSyncDecision = onInterrupt;
  if (direction) {
    priorityCount++;
    if (priorityCount === 1 && transfers) {
      transfers[direction === 'upload' ? 'download' : 'upload'].abort();
      reserved = transfers[direction];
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
      if (priorityCount === 0) {
        takeReservedTransfer()?.abort();
      }
    }
    if (interruptSyncDecision === onInterrupt) {
      interruptSyncDecision = undefined;
    }
    pauseCount--;
    if (pauseCount === 0) {
      automatic = new AbortController();
    }
  };
  signal?.addEventListener('abort', release, { once: true });
  automatic.abort();
  return release;
}

/** 首页手动操作开始即打断同步判定，失败和取消也释放本次暂停。 */
export async function runManualSync<T>(run: () => Promise<T>): Promise<T> {
  const release = pauseAutoSync();
  try {
    return await run();
  } finally {
    release();
  }
}

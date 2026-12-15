import type { ClipboardContent } from '@/types/clipboard';

/** 同步服务还需要知道本次读取是否跨过了暂停期。 */
export type MonitoredClipboardChange = (
  content: ClipboardContent,
  readSignal?: AbortSignal
) => void;

/** 主界面和独立快捷窗口共用同一轮自动同步。手动操作使用各自的取消信号。 */
let automatic = new AbortController();
let pauseCount = 0;
let priorityCount = 0;
let activeTask: { signal: AbortSignal; release: () => void } | undefined;
const superseded = new WeakSet<AbortSignal>();

/** 自动和悬浮窗调用均可交接，普通手动请求独立持有传输。 */
export function getTransferGroup(signal?: AbortSignal): AbortSignal | undefined {
  if (signal === automatic.signal || signal === activeTask?.signal) {
    return signal;
  }
  return undefined;
}

/** 旧卡片在复制或计算哈希时被新任务覆盖，迟到的结果不可再次抢占。 */
export function isSuperseded(signal?: AbortSignal): boolean {
  return Boolean(signal && superseded.has(signal));
}

export type TransferDirection = 'upload' | 'download';
type PrepareTransfer = (direction: TransferDirection) => (() => void) | undefined;
let prepareTransfer: PrepareTransfer | undefined;

/** 由传输服务注册，监听器和界面不依赖传输服务的初始化顺序。 */
export function registerPriorityTransfer(prepare: PrepareTransfer): void {
  prepareTransfer = prepare;
}

/** 悬浮窗识别内容和执行传输期间，首页普通传输不能抢占它。 */
export function hasPriorityTransfer(): boolean {
  return priorityCount > 0;
}

/** 在开始读取剪贴板时取一次，跨过暂停期的异步结果也不能恢复执行。 */
export function getAutoSyncSignal(): AbortSignal {
  return automatic.signal;
}

/** 申请一次暂停。任务取消或调用返回的释放函数时归还，最后一个持有者退出后恢复。 */
export function pauseAutoSync(signal?: AbortSignal, direction?: TransferDirection): () => void {
  if (signal?.aborted) {
    return () => {};
  }
  pauseCount++;
  // 先保留同方向的底层请求，再中断自动同步调用者（包括下载后的自动复制）。
  let releaseTransfer: (() => void) | undefined;
  let released = false;
  const release = () => {
    if (released) {
      return;
    }
    released = true;
    signal?.removeEventListener('abort', release);
    if (direction) {
      if (activeTask?.release === release) {
        activeTask = undefined;
      }
      releaseTransfer?.();
      priorityCount--;
    }
    pauseCount--;
    if (pauseCount === 0) {
      automatic = new AbortController();
    }
  };
  if (direction) {
    priorityCount++;
    const previous = activeTask;
    activeTask = signal ? { signal, release } : undefined;
    releaseTransfer = prepareTransfer?.(direction);
    if (previous && previous.signal !== signal) {
      superseded.add(previous.signal);
      previous.release();
    }
  }
  signal?.addEventListener('abort', release, { once: true });
  automatic.abort();
  return release;
}

/** 正常变化沿用原回调，迟到的结果传递原信号，不能借用恢复后的自动同步。 */
export function notifyClipboardChange(
  callback: MonitoredClipboardChange,
  content: ClipboardContent,
  readSignal?: AbortSignal
): void {
  if (readSignal?.aborted) {
    callback(content, readSignal);
  } else {
    callback(content);
  }
}

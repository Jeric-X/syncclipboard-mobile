import type { ClipboardChangeCallback, ClipboardContent } from '@/types/clipboard';

/** 主界面和独立快捷窗口共用同一轮自动同步。手动操作使用各自的取消信号。 */
let automatic = new AbortController();
let pauseCount = 0;

/** 在开始读取剪贴板时取一次，跨过暂停期的异步结果也不能恢复执行。 */
export function getAutoSyncSignal(): AbortSignal {
  return automatic.signal;
}

/** 申请一次暂停。任务取消或调用返回的释放函数时归还，最后一个持有者退出后恢复。 */
export function pauseAutoSync(signal?: AbortSignal): () => void {
  if (signal?.aborted) {
    return () => {};
  }
  pauseCount++;
  let released = false;
  const release = () => {
    if (released) {
      return;
    }
    released = true;
    signal?.removeEventListener('abort', release);
    pauseCount--;
    if (pauseCount === 0) {
      automatic = new AbortController();
    }
  };
  signal?.addEventListener('abort', release, { once: true });
  automatic.abort();
  return release;
}

/** 正常变化沿用原回调，迟到的结果传递原信号，不能借用恢复后的自动同步。 */
export function notifyClipboardChange(
  callback: ClipboardChangeCallback,
  content: ClipboardContent,
  readSignal?: AbortSignal
): void {
  if (readSignal?.aborted) {
    callback(content, readSignal);
  } else {
    callback(content);
  }
}

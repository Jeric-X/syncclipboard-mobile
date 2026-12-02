function abortError(): Error {
  return Object.assign(new Error('Operation was aborted'), { name: 'AbortError' });
}

/** 用额外的取消信号等待现有任务。取消只结束这次等待，原任务独立完成。 */
export async function waitAsync<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return task;
  let cancel!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(abortError());
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel);
  });
  try {
    return await Promise.race([task, cancelled]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

/** 可取消等待的异步信号量。操作完成后归还许可，或直接移交给下一个等待者。 */
export class AsyncSemaphore {
  constructor(private available: number) {
    if (!Number.isSafeInteger(available) || available < 1)
      throw new RangeError('Expected a positive permit count');
  }
  private readonly waiting = new Set<() => void>();

  async run<T>(signals: readonly AbortSignal[], operation: () => Promise<T>): Promise<T> {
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
          reject(abortError());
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

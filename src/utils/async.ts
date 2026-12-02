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

/** 等待并取得一个许可。持有者负责在 finally 中归还。 */
export class AsyncSemaphore {
  private readonly waiting = new Set<() => void>();
  private available: number;

  constructor(private readonly capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 1)
      throw new RangeError('Expected a positive permit count');
    this.available = capacity;
  }

  async acquire(...signals: AbortSignal[]): Promise<void> {
    signals.forEach(throwIfAborted);
    if (this.available > 0) {
      this.available--;
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const removeListeners = () => signals.forEach((s) => s.removeEventListener('abort', cancel));
      const enter = () => {
        removeListeners();
        resolve();
      };
      const cancel = () => {
        this.waiting.delete(enter);
        removeListeners();
        reject(abortError());
      };
      this.waiting.add(enter);
      signals.forEach((s) => s.addEventListener('abort', cancel));
    });
  }

  release(): void {
    const next = this.waiting.values().next();
    if (!next.done) {
      this.waiting.delete(next.value);
      next.value();
      return;
    }
    if (this.available === this.capacity) throw new Error('No permit to release');
    this.available++;
  }
}

/** 新调用取消上一轮。等待旧任务退出后，仅执行仍有效的调用。 */
export class SingletonTask {
  private readonly permit = new AsyncSemaphore(1);
  private current?: AbortController;

  cancel(): void {
    const previous = this.current;
    this.current = undefined;
    previous?.abort();
  }

  /** 被取代时返回 undefined，调用方主动取消或任务失败时向上传递异常。 */
  async run<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal
  ): Promise<T | undefined> {
    if (signal) throwIfAborted(signal);
    const previous = this.current;
    const controller = new AbortController();
    this.current = controller;
    previous?.abort();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel);
    try {
      await this.permit.acquire(controller.signal);
      try {
        throwIfAborted(controller.signal);
        const result = await operation(controller.signal);
        throwIfAborted(controller.signal);
        return result;
      } finally {
        this.permit.release();
      }
    } catch (error) {
      if (signal?.aborted) throw abortError();
      if (this.current === controller) throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
      if (this.current === controller) this.current = undefined;
    }
  }
}

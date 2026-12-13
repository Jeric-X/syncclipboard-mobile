export function abortError(message = 'Operation was aborted'): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

/** 在可取消操作的边界统一抛出 AbortError。 */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw abortError();
  }
}

/** 注册取消监听，已取消的信号不能再用于启动任务。 */
export function subscribeToAbort(
  signals: readonly (AbortSignal | null | undefined)[],
  cancel: () => void
): () => void {
  for (const signal of signals) {
    if (signal?.aborted) {
      throw abortError();
    }
  }
  for (const signal of signals) signal?.addEventListener('abort', cancel, { once: true });
  return () => {
    for (const signal of signals) signal?.removeEventListener('abort', cancel);
  };
}

/** 用额外的取消信号等待现有任务。取消只结束这次等待，原任务独立完成。 */
export async function waitAsync<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return task;
  }
  let disconnect: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    disconnect = subscribeToAbort([signal], () => reject(abortError()));
  });
  try {
    return await Promise.race([task, cancelled]);
  } finally {
    disconnect?.();
  }
}

/** 等待并取得一个许可。持有者负责在 finally 中归还。 */
export class AsyncSemaphore {
  private readonly waiting = new Set<() => void>();
  private available: number;

  constructor(private readonly capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new RangeError('Expected a positive permit count');
    }
    this.available = capacity;
  }

  async acquire(...signals: AbortSignal[]): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const enter = () => {
        disconnect();
        resolve();
      };
      const disconnect = subscribeToAbort(signals, () => {
        this.waiting.delete(enter);
        disconnect();
        reject(abortError());
      });
      if (this.available > 0) {
        this.available--;
        enter();
      } else {
        this.waiting.add(enter);
      }
    });
  }

  release(): void {
    const next = this.waiting.values().next();
    if (!next.done) {
      this.waiting.delete(next.value);
      next.value();
      return;
    }
    if (this.available === this.capacity) {
      throw new Error('No permit to release');
    }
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
    const controller = new AbortController();
    let cancelledByCaller = false;
    const disconnect = subscribeToAbort([signal], () => {
      cancelledByCaller = true;
      if (this.current === controller) {
        this.cancel();
      }
    });
    const previous = this.current;
    this.current = controller;
    previous?.abort();
    const execute = async () => {
      await this.permit.acquire(controller.signal);
      try {
        if (this.current === controller) {
          return await operation(controller.signal);
        }
      } finally {
        this.permit.release();
      }
    };
    try {
      return await waitAsync(execute(), controller.signal);
    } catch (error) {
      if (cancelledByCaller || this.current === controller) {
        throw error;
      }
    } finally {
      disconnect();
      if (this.current === controller) {
        this.current = undefined;
      }
    }
  }
}

import { throwIfAborted } from './abort';

/** 可取消等待的异步信号量。操作完成后归还许可，或直接移交给下一个等待者。 */
export class AsyncSemaphore {
  constructor(private available: number) {
    if (!Number.isSafeInteger(available) || available < 1)
      throw new RangeError('Expected a positive permit count');
  }
  private readonly waiting = new Set<() => void>();

  async run<T>(signal: AbortSignal | undefined, operation: () => Promise<T>): Promise<T> {
    throwIfAborted(signal);
    if (this.available === 0) {
      await new Promise<void>((resolve, reject) => {
        const enter = () => {
          signal?.removeEventListener('abort', cancel);
          resolve();
        };
        const cancel = () => {
          this.waiting.delete(enter);
          reject(Object.assign(new Error('Operation was aborted'), { name: 'AbortError' }));
        };
        this.waiting.add(enter);
        signal?.addEventListener('abort', cancel, { once: true });
      });
    } else {
      this.available--;
    }
    try {
      throwIfAborted(signal);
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

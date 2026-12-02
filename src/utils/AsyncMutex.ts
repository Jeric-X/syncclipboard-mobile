import { throwIfAborted } from './abort';

/** 可取消排队的 FIFO 互斥锁。持锁操作的 Promise 完成后才移交锁。 */
export class AsyncMutex {
  private locked = false;
  private readonly waiting = new Set<() => void>();

  async run<T>(signal: AbortSignal | undefined, operation: () => Promise<T>): Promise<T> {
    throwIfAborted(signal);
    if (this.locked) {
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
      this.locked = true;
    }
    try {
      throwIfAborted(signal);
      return await operation();
    } finally {
      const next = this.waiting.values().next();
      if (next.done) this.locked = false;
      else {
        this.waiting.delete(next.value);
        next.value();
      }
    }
  }
}

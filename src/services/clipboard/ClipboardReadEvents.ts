import type { ClipboardContent } from '@/types/clipboard';

type ReadListener = (content: ClipboardContent | null) => void;

/** 监听器去重前的读取结果。取消在途读取与取消订阅相互独立。 */
export class ClipboardReadEvents {
  private readonly listeners = new Set<ReadListener>();
  private controller = new AbortController();

  get signal() {
    return this.controller.signal;
  }

  cancelPending() {
    const previous = this.controller;
    this.controller = new AbortController();
    previous.abort();
  }

  subscribe(listener: ReadListener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(content: ClipboardContent | null) {
    this.listeners.forEach((listener) => listener(content));
  }
}

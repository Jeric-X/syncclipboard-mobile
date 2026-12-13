import type { ClipboardContent } from '@/types/clipboard';

interface Capture {
  content: ClipboardContent | null;
  close: () => void;
}

/** 收集当前窗口的读取结果，独立于只发布变化的监听回调。 */
export class ClipboardSnapshots {
  private active?: Capture;
  private readonly late = new WeakSet<ClipboardContent>();

  open(): Capture {
    const capture: Capture = {
      content: null,
      close: () => {
        if (this.active === capture) {
          this.active = undefined;
        }
      },
    };
    this.active = capture;
    return capture;
  }

  /** 在发起读取时固定窗口，避免跨前后台复用旧结果。 */
  beginRead() {
    const capture = this.active;
    return (content: ClipboardContent | null, reliable = true) => {
      if (content) {
        this.late.delete(content);
      }
      if (capture === this.active) {
        if (capture) {
          capture.content = reliable ? content : null;
        }
      } else if (content && capture && (!capture.content || !reliable)) {
        // 首次读取超时，迟到的快照不能作为一次新的复制触发写入。
        this.late.add(content);
      }
    };
  }

  isLate(content: ClipboardContent): boolean {
    return this.late.has(content);
  }
}

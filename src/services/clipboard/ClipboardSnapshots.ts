import type { ClipboardContent } from '@/types/clipboard';

export interface ClipboardCapture {
  first: ClipboardContent | null;
  content: ClipboardContent | null;
  close: (expired?: boolean) => void;
}

/** 收集当前窗口的读取结果，独立于只发布变化的监听回调。 */
export class ClipboardSnapshots {
  private active?: ClipboardCapture;
  private started = false;
  private lateInitial = false;

  clearPendingRead() {
    this.lateInitial = false;
  }

  get needsRead() {
    return !!this.active && !this.started;
  }

  private readonly late = new WeakSet<ClipboardContent>();

  open(): ClipboardCapture {
    const capture: ClipboardCapture = {
      first: null,
      content: null,
      close: (expired = false) => {
        if (this.active === capture) {
          this.lateInitial = expired && !this.started;
          this.active = undefined;
        }
      },
    };
    this.lateInitial = false;
    this.started = false;
    this.active = capture;
    return capture;
  }

  /** 在发起读取时固定窗口，避免跨前后台复用旧结果。 */
  beginRead(pull = true) {
    const capture = this.active;
    // 连接可能在窗口结束后才就绪。只拦截迟到的首次拉取，不拦截新的推送。
    const lateInitial = pull && this.lateInitial;
    this.lateInitial = false;
    this.started = true;
    return (content: ClipboardContent | null, reliable = true) => {
      if (content) {
        if (lateInitial) {
          this.late.add(content);
          return;
        }
        this.late.delete(content);
      }
      if (capture === this.active) {
        if (capture) {
          capture.content = reliable ? content : null;
          if (!capture.content || !capture.first) {
            capture.first = capture.content;
          }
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

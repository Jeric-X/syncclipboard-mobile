import type { ClipboardContent } from '@/types/clipboard';

export interface ClipboardCapture {
  first: ClipboardContent | null;
  content: ClipboardContent | null;
  close: (expired?: boolean) => void;
}

/** 收集当前窗口的读取结果，独立于只发布变化的监听回调。 */
export class ClipboardSnapshots {
  private active?: ClipboardCapture;
  private generation = 0;
  private started = false;
  private lateInitial = false;

  clearPendingRead() {
    this.lateInitial = false;
  }

  get needsRead() {
    return !!this.active && !this.started;
  }

  private readonly late = new WeakSet<ClipboardContent>();

  /** 切换连接只使已有快照失效，首次拉取仍由新连接负责。 */
  invalidate() {
    this.generation++;
    this.started = false;
    if (this.active) {
      this.active.first = null;
      this.active.content = null;
    }
  }

  open(): ClipboardCapture {
    this.generation++;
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
    const generation = this.generation;
    const capture = this.active;
    // 连接可能在窗口结束后才就绪。只拦截迟到的首次拉取，不拦截新的推送。
    const lateInitial = pull && this.lateInitial;
    this.lateInitial = false;
    this.started = true;
    return (content: ClipboardContent | null, reliable = true) => {
      // 跨过完整窗口的请求在发出和返回时都没有 active，仍属于旧一轮。
      if (generation !== this.generation || lateInitial) {
        if (content) {
          this.late.add(content);
        }
        return;
      }
      if (content) {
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

import { abortError, subscribeToAbort } from './async';

// React Native 不能保证保留 AbortSignal.reason，按信号记录用户主动取消。
const userCancellations = new WeakSet<AbortSignal>();

/** 只在用户主动停止任务时调用，页面卸载和内容替换仍使用普通 abort。 */
export function abortByUser(controller: AbortController): void {
  userCancellations.add(controller.signal);
  controller.abort();
}

/** 此信号是否因用户主动停止而取消。 */
export function wasCancelledByUser(signal: AbortSignal): boolean {
  return userCancellations.has(signal);
}

/**
 * 对异步操作进行去重：内容相同时继承前次调用，不同时取消前次调用。
 * 支持多个调用者共享同一次操作的进度回调。
 *
 * @template TContent 操作内容的类型，用于相同性判断
 * @template TResult 操作结果的类型
 * @template TProgress 进度信息的类型
 */
export class DedupedOperation<TContent, TResult, TProgress = never> {
  private readonly replaced = new WeakSet<AbortSignal>();
  private _controller: AbortController | null = null;
  private _promise: Promise<TResult> | null = null;
  private _content: TContent | null = null;
  private _callbacks = new Set<(info: TProgress) => void>();

  constructor(
    private readonly isSame: (a: TContent, b: TContent) => boolean,
    private readonly options: {
      onProgress?: (info: TProgress) => void;
      /** true 共享所有取消，user 仅共享用户主动取消，默认只监听创建者。 */
      shareCancellation?: boolean | 'user';
    } = {}
  ) {}

  /**
   * 执行操作。
   * - 若与正在进行的操作内容相同，则继承（共享进度），等待完成。
   * - 若不同，则取消正在进行的操作并重新开始。
   *
   * @param content 本次操作的内容标识，用于判断是否可以继承
   * @param onProgress 进度回调；继承时同样会收到进度通知
   * @param externalSignal 外部取消信号（会被转发到内部 AbortController）；无外部信号时传 null
   * @param run 实际执行函数，接收内部 signal 和广播进度的 notify 函数
   */
  async execute(
    content: TContent,
    onProgress: ((info: TProgress) => void) | undefined,
    externalSignal: AbortSignal | null | undefined,
    run: (signal: AbortSignal, notify: (info: TProgress) => void) => Promise<TResult>
  ): Promise<TResult> {
    if (externalSignal?.aborted) {
      throw abortError();
    }
    const existing = this._content && this.isSame(content, this._content) ? this._promise : null;
    const controller = existing && this._controller ? this._controller : new AbortController();
    const signals = !existing || this.options.shareCancellation ? [externalSignal] : [];
    const disconnect = subscribeToAbort(signals, () => {
      if (this._controller !== controller) {
        return;
      }
      if (externalSignal && wasCancelledByUser(externalSignal)) {
        this.cancelByUser(content);
      } else if (!existing || this.options.shareCancellation === true) {
        this.abort();
      }
    });

    // 相同内容正在运行：继承，共享进度回调，等待完成
    if (existing) {
      const callbacks = this._callbacks;
      if (onProgress) {
        callbacks.add(onProgress);
      }
      try {
        return await existing;
      } finally {
        disconnect();
        if (onProgress) {
          callbacks.delete(onProgress);
        }
      }
    }

    // 不同内容：取消当前操作，重新开始
    this.abortReplaced();
    const callbacks = new Set<(info: TProgress) => void>();
    this._callbacks = callbacks;
    if (this.options.onProgress) {
      callbacks.add(this.options.onProgress);
    }
    if (onProgress) {
      callbacks.add(onProgress);
    }

    this._controller = controller;
    this._content = content;

    this._promise = (async () => {
      try {
        return await run(controller.signal, (info: TProgress) => {
          callbacks.forEach((cb) => cb(info));
        });
      } finally {
        disconnect();
        if (this._controller === controller) {
          this._controller = null;
          this._content = null;
          this._callbacks.clear();
          this._promise = null;
        }
      }
    })();

    return this._promise;
  }

  /** 同一项可补全内容信息，不同项取消当前操作。 */
  abortIfDifferent(content: TContent): void {
    if (this._content === null) {
      return;
    }
    if (this.isSame(content, this._content)) {
      this._content = content;
    } else {
      this.abortReplaced();
    }
  }

  /** 此次操作是否因内容被替换而取消。RN 的 AbortSignal 不一定保留 reason。 */
  wasReplaced(signal: AbortSignal): boolean {
    return this.replaced.has(signal);
  }

  private abortReplaced(): void {
    const signal = this._controller?.signal;
    if (signal) {
      this.replaced.add(signal);
    }
    this.abort();
  }

  /** 手动取消时，向底层传递此次取消的来源。 */
  cancelByUser(content: TContent): void {
    if (!this._controller || this._content === null) {
      return;
    }
    if (this.isSame(content, this._content)) {
      userCancellations.add(this._controller.signal);
      this.abort();
    }
  }

  /** 取消当前正在进行的操作（如有） */
  abort(): void {
    const controller = this._controller;
    this._controller = null;
    this._content = null;
    this._promise = null;
    this._callbacks.clear();
    controller?.abort();
  }
}

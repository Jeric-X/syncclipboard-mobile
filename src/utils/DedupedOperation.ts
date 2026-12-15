import { abortError, subscribeToAbort } from './async';

interface Reservation {
  count: number;
  ready: Promise<void>;
  resume: () => void;
}

// 内部信号随操作传到客户端。只约束对应的操作，其他传输不受影响。
type OperationSignal = Pick<AbortSignal, 'aborted'>;
const reservations = new WeakMap<OperationSignal, Reservation>();

/** 只允许已确认的操作提交结果。等待期间若被替换或取消，不执行提交。 */
export async function commitWhenReady<T>(
  signal: OperationSignal | undefined,
  commit: () => Promise<T>
): Promise<T> {
  while (signal && reservations.has(signal)) {
    await reservations.get(signal)?.ready;
  }
  if (signal?.aborted) {
    throw abortError();
  }
  return commit();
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
  private _hasIndependentCaller = false;
  private cancellationGeneration = 0;
  private _content: TContent | null = null;
  private _callbacks = new Set<(info: TProgress) => void>();

  constructor(
    private readonly isSame: (a: TContent, b: TContent) => boolean,
    private readonly options: {
      onProgress?: (info: TProgress) => void;
      shareCancellation?: boolean;
    } = {}
  ) {}

  /** 在优先调用者识别内容期间保留当前操作。无人接管时仅取消没有独立调用者的操作。 */
  reserve(): (() => void) | undefined {
    if (!this._controller) {
      return;
    }
    const { signal } = this._controller;
    let current = reservations.get(signal);
    if (!current) {
      let resume!: () => void;
      const ready = new Promise<void>((resolve) => {
        resume = resolve;
      });
      current = { count: 0, ready, resume };
      reservations.set(signal, current);
    }
    current.count++;
    return () => {
      current.count--;
      if (current !== reservations.get(signal) || current.count > 0) {
        return;
      }
      if (this._hasIndependentCaller) {
        this.resume();
      } else {
        this.abort();
      }
    };
  }

  /** 识别期间不启动新的网络请求，已在途的结果也等到确认后再发布。 */
  get pendingReservation(): Promise<void> | undefined {
    return this._controller ? reservations.get(this._controller.signal)?.ready : undefined;
  }

  private resume(): void {
    if (this._controller) {
      const { signal } = this._controller;
      reservations.get(signal)?.resume();
      reservations.delete(signal);
    }
  }

  /**
   * 执行操作。
   * - 若与正在进行的操作内容相同，则继承（共享进度），等待完成。
   * - 若不同，则取消正在进行的操作并重新开始。
   *
   * @param content 本次操作的内容标识，用于判断是否可以继承
   * @param onProgress 进度回调；继承时同样会收到进度通知
   * @param externalSignal 外部取消信号（会被转发到内部 AbortController）；无外部信号时传 null
   * @param run 实际执行函数，接收内部 signal 和广播进度的 notify 函数
   * @param groupSignal 此组取消时，若有独立调用者仍在等待，则保留底层任务。
   */
  async execute(
    content: TContent,
    onProgress: ((info: TProgress) => void) | undefined,
    externalSignal: AbortSignal | null | undefined,
    run: (signal: AbortSignal, notify: (info: TProgress) => void) => Promise<TResult>,
    groupSignal?: AbortSignal
  ): Promise<TResult> {
    if (externalSignal?.aborted) {
      throw abortError();
    }
    const existing = this._content && this.isSame(content, this._content) ? this._promise : null;
    const controller = existing && this._controller ? this._controller : new AbortController();
    // 接管没有独立调用者的任务时继承取消权，否则沿用原有的共享取消约定。
    const takeover = this.pendingReservation && !this._hasIndependentCaller;
    if (existing && this.pendingReservation) {
      // 同一个底层请求换了控制者，旧卡片稍后卸载不能再中断它。
      this.cancellationGeneration++;
    }
    const generation = this.cancellationGeneration;
    const signals = !existing || takeover || this.options.shareCancellation ? [externalSignal] : [];
    const disconnect = subscribeToAbort(signals, () => {
      if (generation !== this.cancellationGeneration) {
        return;
      }
      if (groupSignal?.aborted && (this.pendingReservation || this._hasIndependentCaller)) {
        return;
      }
      if (this._controller === controller) {
        this.abort();
      }
    });

    // 相同内容正在运行：继承，共享进度回调，等待完成
    if (existing) {
      this.resume();
      this._hasIndependentCaller ||= !groupSignal;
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

    this._hasIndependentCaller = !groupSignal;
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
          this.resume();
          this._controller = null;
          this._content = null;
          this._callbacks.clear();
          this._promise = null;
        }
      }
    })();

    return this._promise;
  }

  /** 只取消指定内容，避免旧页面误停新任务。 */
  abortIfSame(content: TContent): void {
    if (this._content !== null && this.isSame(content, this._content)) {
      this.abort();
    }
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

  /** 取消当前正在进行的操作（如有） */
  abort(): void {
    const controller = this._controller;
    this.resume();
    this._controller = null;
    this._content = null;
    this._promise = null;
    this._callbacks.clear();
    controller?.abort();
  }
}

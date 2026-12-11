/**
 * Clipboard Monitor
 * 剪贴板监听器 - 监听剪贴板内容变化
 */

import { AppState, Platform } from 'react-native';
import { LocalClipboard } from './LocalClipboard';
import { ClipboardContent, ClipboardChangeCallback, ClipboardMonitorOptions } from '@/types';
import { setTimer, clearTimer } from 'native-timer';
import { subscribeToPrimaryClipChanges } from 'shizuku-clipboard';
import { isShizukuClipboardRequested } from '@/utils/clipboardProxy';
import { logStartupPoint, measureStartup } from '@/services/StartupTiming';

/**
 * 剪贴板监听器类
 */
export class ClipboardMonitor {
  private clipboardManager: LocalClipboard;
  private callbacks: Set<ClipboardChangeCallback> = new Set();
  private isMonitoring: boolean = false;
  private pollingTimerTag: string | null = null;
  private nativeClipboardListenerCleanup: (() => Promise<void>) | null = null;
  private nativeClipboardListenerReady = false;
  private nativeClipboardListenerGeneration = 0;
  private nativeClipboardListenerOperation: Promise<unknown> = Promise.resolve();
  private monitoringGeneration = 0;
  private lastContent: ClipboardContent | null = null;

  /**
   * 注入的回调集合，用于查询“后台运行是否需要持续”。
   * 只要任意一个回调返回 true，轮询就不会因进入后台而暂停。
   * 如果集合为空，默认视为未启用。
   */
  private readonly _bgRunningCheckers: Set<() => boolean> = new Set();

  // 配置选项
  private options: Required<ClipboardMonitorOptions> = {
    pollingInterval: 1000,
  };

  // iOS 的自动读取只在真正进入前台时发起一次，系统粘贴授权可能异步返回。
  private readonly readOncePerForeground = Platform.OS === 'ios';
  private isChecking: boolean = false;
  private recheckAfterReconnect = false;
  private checkGeneration: number = 0;
  private contentVersion = 0;
  private sessionSubscribers = new WeakSet<ClipboardChangeCallback>();
  private readonly deliveredVersion = new WeakMap<ClipboardChangeCallback, number>();
  private lastChangeWasStoppedWrite = false;

  constructor(clipboardManager: LocalClipboard, options?: ClipboardMonitorOptions) {
    this.clipboardManager = clipboardManager;

    // 注册复制生命周期回调，避免循环引用
    clipboardManager.registerCopyLifecycleCallbacks({
      onBeforeCopy: () => this.pauseMonitoring(),
      onAfterCopy: (written) => this.resumeMonitoring(written),
    });

    if (options) {
      this.options = { ...this.options, ...options };
    }
  }

  /**
   * 添加一个“后台运行检测函数”。
   * 运行时只要任意一个检测函数返回 true，轮询就不会因进入后台而暂停。
   * 应在服务启动时由外部调用。
   */
  addBackgroundRunningChecker(fn: () => boolean): void {
    this._bgRunningCheckers.add(fn);
  }

  removeBackgroundRunningChecker(fn: () => boolean): void {
    this._bgRunningCheckers.delete(fn);
  }

  /**
   * 开始剪贴板监控。
   */
  async start(): Promise<void> {
    if (this.isMonitoring) {
      console.warn('[ClipboardMonitor] Already monitoring');
      return;
    }

    // 完整启动重建订阅基线，已送达的主动写入仍按内容版本去重。
    this.sessionSubscribers = new WeakSet(this.callbacks);
    this.isMonitoring = true;
    if (!this.readOncePerForeground) {
      await this.startMonitoring();
    }

    console.log('[ClipboardMonitor] Started monitoring');
  }

  /**
   * 启动或恢复剪贴板监控传输层，不检查当前是否已处于监控状态。
   */
  async startMonitoring(): Promise<void> {
    const generation = ++this.monitoringGeneration;
    // 事件监听在非 Android 平台会直接返回 false，统一回退至轮询。
    const eventListening = await measureStartup('local.installListener', () =>
      this.startNativeClipboardListener()
    );
    if (!this.isMonitoring || generation !== this.monitoringGeneration) return;
    logStartupPoint('local.listenerReady', { eventListening });
    if (this.isMonitoring && !eventListening && !this.pollingTimerTag) this.startPolling();
    void this.checkClipboard();
  }

  /**
   * 停止监听剪贴板变化
   */
  async stop(): Promise<void> {
    if (!this.isMonitoring) {
      return;
    }

    this.isMonitoring = false;
    this.sessionSubscribers = new WeakSet();

    // 停止轮询
    await this.stopMonitoring();

    console.log('[ClipboardMonitor] Stopped monitoring');
  }

  async stopMonitoring(): Promise<void> {
    this.monitoringGeneration++;
    this.recheckAfterReconnect = false;
    // 停止轮询与事件监听
    this.checkGeneration++;
    this.stopPolling();
    await this.stopNativeClipboardListener();
  }

  /**
   * 添加剪贴板变化回调
   */
  addCallback(callback: ClipboardChangeCallback): void {
    // 首次订阅从已有基线开始；停监期间的主动写入仍需交给新订阅。
    if (!this.sessionSubscribers.has(callback) && !this.lastChangeWasStoppedWrite) {
      this.deliveredVersion.set(callback, this.contentVersion);
    }
    this.sessionSubscribers.add(callback);
    this.callbacks.add(callback);
  }

  /**
   * 移除剪贴板变化回调
   */
  removeCallback(callback: ClipboardChangeCallback): void {
    this.callbacks.delete(callback);
  }

  /**
   * 清除所有回调
   */
  clearCallbacks(): void {
    this.callbacks.clear();
  }

  /**
   * 检查是否正在监听
   */
  isActive(): boolean {
    return this.isMonitoring;
  }

  /**
   * 开始轮询
   */
  private startPolling(): void {
    this.stopPolling(); // 先停止现有轮询
    console.log('[ClipboardMonitor] Using polling mode');

    this.pollingTimerTag = setTimer(
      () => this.checkClipboard(),
      this.options.pollingInterval,
      'clipboard_monitor'
    );
  }

  /**
   * 停止轮询
   */
  private stopPolling(): void {
    if (this.pollingTimerTag) {
      clearTimer(this.pollingTimerTag);
      this.pollingTimerTag = null;
    }
  }

  /** 原生 start/stop 串行执行，避免旧订阅清理误取消新订阅。 */
  private queueNativeListenerOperation<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.nativeClipboardListenerOperation.then(operation);
    this.nativeClipboardListenerOperation = pending.catch(() => undefined);
    return pending;
  }

  private startNativeClipboardListener(): Promise<boolean> {
    const generation = this.nativeClipboardListenerGeneration;
    return this.queueNativeListenerOperation(() => this.installNativeClipboardListener(generation));
  }

  private async installNativeClipboardListener(generation: number): Promise<boolean> {
    if (Platform.OS !== 'android') return false;
    const isCurrent = () =>
      this.isMonitoring && generation === this.nativeClipboardListenerGeneration;

    if (!isCurrent()) return false;
    if (this.nativeClipboardListenerCleanup) return this.nativeClipboardListenerReady;
    try {
      if (!(await isShizukuClipboardRequested())) {
        return false;
      }
      if (!isCurrent()) return false;
      const cleanup = await subscribeToPrimaryClipChanges(
        () => {
          if (!isCurrent()) return;
          console.log('[ClipboardMonitor] Shizuku primary-clip event received');
          // 系统回调只表示“可能变更”；读取并使用既有哈希逻辑去重。
          void this.checkClipboard();
        },
        () => {
          if (isCurrent()) this.fallbackToPollingAfterNativeListenerLoss();
        },
        () => {
          if (!isCurrent()) return;
          this.nativeClipboardListenerReady = true;
          this.stopPolling();
          console.log('[ClipboardMonitor] Shizuku primary-clip event listener restored');
          // 重新注册不会补发断线期间的事件；已有读取在途时，结束后补读。
          this.recheckAfterReconnect = true;
          void this.checkClipboard();
        }
      );
      if (!cleanup) {
        return false;
      }
      if (!isCurrent()) {
        await cleanup();
        return false;
      }
      this.nativeClipboardListenerCleanup = cleanup;
      return this.nativeClipboardListenerReady;
    } catch (e) {
      console.warn('[ClipboardMonitor] Failed to start Shizuku event listener:', e);
      return false;
    }
  }

  private stopNativeClipboardListener(): Promise<void> {
    this.nativeClipboardListenerGeneration++;
    this.nativeClipboardListenerReady = false;
    return this.queueNativeListenerOperation(async () => {
      const cleanup = this.nativeClipboardListenerCleanup;
      this.nativeClipboardListenerCleanup = null;
      if (!cleanup) return;
      try {
        await cleanup();
      } catch (e) {
        console.warn('[ClipboardMonitor] Failed to stop Shizuku event listener:', e);
      }
    });
  }

  private fallbackToPollingAfterNativeListenerLoss(): void {
    // 保留订阅和原生连接需求；只有停止监控或关闭获取开关才注销。
    this.nativeClipboardListenerReady = false;
    if (this.isMonitoring && !this.pollingTimerTag) {
      console.warn('[ClipboardMonitor] Shizuku listener unavailable; falling back to polling');
      this.startPolling();
    }
  }

  /** 配置或 Shizuku 授权变化后，切换事件模式与轮询兜底。 */
  async refreshListeningMode(): Promise<void> {
    if (!this.isMonitoring || Platform.OS !== 'android') return;

    const generation = this.monitoringGeneration;
    const shouldUseEvents = await isShizukuClipboardRequested();
    if (!this.isMonitoring || generation !== this.monitoringGeneration) return;
    if (shouldUseEvents) {
      if (await this.startNativeClipboardListener()) return;
    } else {
      await this.stopNativeClipboardListener();
    }

    if (this.isMonitoring && generation === this.monitoringGeneration && !this.pollingTimerTag) {
      this.startPolling();
    }
  }

  /**
   * 检查剪贴板内容
   */
  private async checkClipboard(): Promise<void> {
    if (!this.isMonitoring) return;
    // 互斥锁：如果上一次检查还在进行中（大图片 hash 计算耗时），跳过本次
    if (this.isChecking) return;
    this.isChecking = true;
    this.recheckAfterReconnect = false;
    const gen = this.checkGeneration;
    try {
      const content = await measureStartup('local.readContent', () =>
        this.clipboardManager.getClipboardContent()
      );

      // 如果在 getClipboardContent 期间 setLastContent 被调用，丢弃本次结果
      if (gen !== this.checkGeneration) return;

      if (!content) {
        // console.log('[ClipboardMonitor] Poll: clipboard is empty');
        return;
      }

      // 检查内容是否发生变化
      if (this.hasContentChanged(content)) {
        this.lastChangeWasStoppedWrite = false;
        logStartupPoint('local.firstContent', { type: content.type, hasData: content.hasData });
        this.publishChange(content);
      } else {
        this.notifyCallbacks(content);
      }
    } catch (error) {
      console.error('[ClipboardMonitor] Failed to check clipboard:', error);
    } finally {
      this.isChecking = false;
      if (this.recheckAfterReconnect) {
        this.recheckAfterReconnect = false;
        void this.checkClipboard();
      }
    }
  }

  /**
   * 检查内容是否发生变化
   */
  private hasContentChanged(newContent: ClipboardContent): boolean {
    if (!this.lastContent) {
      return true;
    }

    // 优先使用 localClipboardHash 比较（用于本地变化检测）
    if (newContent.localClipboardHash && this.lastContent.localClipboardHash) {
      return newContent.localClipboardHash !== this.lastContent.localClipboardHash;
    }

    // 回退到 profileHash 比较
    if (newContent.profileHash && this.lastContent.profileHash) {
      return newContent.profileHash !== this.lastContent.profileHash;
    }

    // 比较类型和文本
    if (newContent.type !== this.lastContent.type) {
      return true;
    }

    if (newContent.text !== this.lastContent.text) {
      return true;
    }

    return false;
  }

  private publishChange(content: ClipboardContent): void {
    this.lastContent = content;
    this.contentVersion++;
    this.notifyCallbacks(content);
  }

  /** 恢复订阅后仅补发本次读回且该订阅尚未收到的内容。 */
  private notifyCallbacks(content: ClipboardContent): void {
    this.callbacks.forEach((callback) => {
      if (this.deliveredVersion.get(callback) === this.contentVersion) {
        return;
      }
      this.deliveredVersion.set(callback, this.contentVersion);
      try {
        callback(content);
      } catch (error) {
        console.error('[ClipboardMonitor] Callback error:', error);
      }
    });
  }

  private _isBgRunningEnabled(): boolean {
    return Array.from(this._bgRunningCheckers).some((fn) => fn());
  }

  /**
   * App 进入后台时由外部（ClipboardMonitorTask.onBackground）调用。
   * 若后台上传未启用，暂停轮询以节省资源。
   */
  async handleBackground(): Promise<void> {
    if (!this._isBgRunningEnabled()) {
      console.log('[ClipboardMonitor] Background upload disabled, pausing monitoring');
      await this.stopMonitoring();
    }
  }

  /**
   * App 从后台恢复前台时由外部（ClipboardMonitorTask.onForeground）调用。
   * 立即触发一次检查；只有轮询计时器和事件监听都不存在时才恢复监控。
   */
  handleForeground(): void {
    if (!this.isMonitoring) return;
    if (this.readOncePerForeground) this.recheckAfterReconnect = this.isChecking;
    void this.checkClipboard();
    if (
      !this.readOncePerForeground &&
      !this.pollingTimerTag &&
      !this.nativeClipboardListenerCleanup
    ) {
      void this.startMonitoring();
    }
  }

  /**
   * 手动触发一次检查
   */
  async triggerCheck(): Promise<void> {
    await this.checkClipboard();
  }

  /**
   * 获取上次已知的本地剪贴板内容缓存（不触发系统 API 读取）
   */
  getLastContent(): ClipboardContent | null {
    return this.lastContent;
  }

  /**
   * 手动更新上次已知内容，防止监听器将外部设置的剪贴板内容误判为用户新复制
   */
  async setLastContent(content: ClipboardContent): Promise<void> {
    this.checkGeneration++; // 使正在进行的 checkClipboard 结果失效
    this.lastContent = content;
    this.lastChangeWasStoppedWrite = false;
    this.contentVersion++;
    this.callbacks.forEach((callback) => this.deliveredVersion.set(callback, this.contentVersion));
  }

  /**
   * 临时暂停整个监控，不改变 isMonitoring 状态。
   * 用于程序内写入剪贴板期间停止轮询并注销 Shizuku 事件。
   */
  async pauseMonitoring(): Promise<void> {
    await this.stopMonitoring();
  }

  /**
   * 恢复被 pauseMonitoring 暂停的整个监控。
   * 优先重新注册 Shizuku 事件；不支持时恢复轮询计时器。
   * 同时立即触发一次检查，不必等待下一个周期。
   * 后台且后台上传未启用时，不恢复监控（避免后台写入剪贴板后误重启）。
   */
  async resumeMonitoring(written?: ClipboardContent): Promise<void> {
    // 后台且后台上传未启用时，不恢复任何监控。
    const currentState = AppState.currentState;
    const pausedInBackground =
      (currentState === 'background' ||
        (currentState === 'inactive' && !this.readOncePerForeground)) &&
      !this._isBgRunningEnabled();
    if (this.isMonitoring && pausedInBackground && !this.readOncePerForeground) {
      return;
    }

    if (written && this.hasContentChanged(written)) {
      this.checkGeneration++;
      this.lastChangeWasStoppedWrite = !this.isMonitoring || pausedInBackground;
      this.publishChange(written);
    }
    if (!this.isMonitoring || this.readOncePerForeground) return;
    await this.startMonitoring();
  }

  /**
   * 更新轮询间隔
   * 如果正在监听，会重新启动轮询计时器
   */
  updatePollingInterval(interval: number): void {
    this.options.pollingInterval = interval;
    if (this.isMonitoring && this.pollingTimerTag) {
      this.startPolling();
    }
  }

  /**
   * 获取当前轮询间隔
   */
  getPollingInterval(): number {
    return this.options.pollingInterval;
  }

  /**
   * 重置监听器状态
   */
  reset(): void {
    this.lastContent = null;
  }
}

// 创建默认实例
import { localClipboard } from './LocalClipboard';
export const clipboardMonitor = new ClipboardMonitor(localClipboard);

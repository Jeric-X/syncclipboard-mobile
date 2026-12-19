import { Platform, ToastAndroid } from 'react-native';
import { showNotification } from 'native-util';
import { clearTimer, setTimer } from 'native-timer';
import i18n from '@/i18n';
import { DEFAULT_APP_CONFIG, type AppConfig } from '@/types/storage';
import type {
  MobileNetworkSnapshot,
  NetworkEvaluationResult,
  NetworkSwitchNotificationMode,
} from '@/types/networkAutoSwitch';
import { configService } from './ConfigService';
import { currentNetworkService } from './CurrentNetworkService';
import { evaluateNetworkAutoSwitch, getNetworkFingerprint } from '@/utils/networkAutoSwitch';

export type NetworkAutoSwitchPhase =
  | 'disabled'
  | 'detecting'
  | 'waiting'
  | 'matched'
  | 'no-match'
  | 'manual-override'
  | 'error';

export interface NetworkAutoSwitchState {
  phase: NetworkAutoSwitchPhase;
  snapshot: MobileNetworkSnapshot | null;
  evaluation: NetworkEvaluationResult | null;
  activeServerId: string | null;
  activeServerName: string | null;
  lastEvaluatedAt: number | null;
  error: string | null;
  manualOverride: boolean;
}

export interface NetworkAutoSwitchDependencies {
  getConfig(): Promise<AppConfig>;
  switchServer(serverId: string | null): Promise<AppConfig>;
  getSnapshot(): Promise<MobileNetworkSnapshot>;
  subscribeNetwork(listener: () => void): () => void;
  notify(message: string, mode: Exclude<NetworkSwitchNotificationMode, 'none'>): void;
}

type EvaluationOutcome = 'completed' | 'superseded';

type OneShotSelectionRoute =
  | { kind: 'managed' }
  | { kind: 'cold'; config: AppConfig }
  | { kind: 'skip'; reason: 'disabled' | 'superseded' };

const NETWORK_CHANGE_DEBOUNCE_MS = 1000;

const initialState: NetworkAutoSwitchState = {
  phase: 'disabled',
  snapshot: null,
  evaluation: null,
  activeServerId: null,
  activeServerName: null,
  lastEvaluatedAt: null,
  error: null,
  manualOverride: false,
};

function activeServer(config: AppConfig) {
  return config.servers[config.activeServerIndex] ?? null;
}

function configSignature(config: AppConfig): string {
  return JSON.stringify({
    autoSwitch: config.networkAutoSwitch,
    servers: config.servers.map((server) => ({
      id: server.id,
      name: server.name,
      url: server.url,
    })),
  });
}

function resultPhase(result: NetworkEvaluationResult): NetworkAutoSwitchPhase {
  if (result.reason === 'disabled') return 'disabled';
  if (result.reason === 'waiting-for-network') return 'waiting';
  if (result.reason.startsWith('matched')) return 'matched';
  return 'no-match';
}

function productionNotification(
  message: string,
  mode: Exclude<NetworkSwitchNotificationMode, 'none'>
): void {
  if (mode === 'toast') {
    if (Platform.OS === 'android') {
      ToastAndroid.show(message, ToastAndroid.LONG);
    }
    return;
  }
  const title = i18n.t('networkAutoSwitch.notificationTitle');
  const sent = showNotification({
    id: 4602,
    channelId: 'network_auto_switch',
    channelName: title,
    title,
    content: message,
    importance: 'low',
    timeoutMs: 30_000,
  });
  void Promise.resolve(sent).catch((error) => {
    console.warn('[NetworkAutoSwitch] Notification failed:', error);
  });
}

function createProductionDependencies(): NetworkAutoSwitchDependencies {
  return {
    getConfig: () => configService.getConfig(),
    switchServer: (serverId) => configService.setActiveServerById(serverId),
    getSnapshot: () => currentNetworkService.getSnapshot(true),
    subscribeNetwork: (listener) => currentNetworkService.subscribe(listener, true),
    notify: productionNotification,
  };
}

/**
 * 根据当前默认网络串行评估并切换服务器。
 *
 * 所有异步评估带版本号，旧快照永远不能覆盖更新的网络事件。
 */
export class NetworkAutoSwitchService {
  private readonly deps: NetworkAutoSwitchDependencies;
  private state: NetworkAutoSwitchState = initialState;
  private readonly listeners = new Set<() => void>();
  private running = false;
  private startupPromise: Promise<void> | null = null;
  private networkUnsubscribe: (() => void) | null = null;
  private debounceTimerTag: string | null = null;
  private networkDirty = true;
  private lastConfig: AppConfig = DEFAULT_APP_CONFIG;
  private generation = 0;
  private evaluationQueue: Promise<EvaluationOutcome> = Promise.resolve('completed');
  private queuedGeneration: number | null = null;
  private oneShotSelectionQueue: Promise<void> = Promise.resolve();
  private lastConfigSignature: string | null = null;
  private manualOverrideFingerprint: string | 'pending' | null = null;

  constructor(deps: NetworkAutoSwitchDependencies = createProductionDependencies()) {
    this.deps = deps;
  }

  private async readConfig(): Promise<AppConfig> {
    try {
      this.lastConfig = await this.deps.getConfig();
    } catch (error) {
      console.warn('[NetworkAutoSwitch] Keeping last configuration:', error);
    }
    return this.lastConfig;
  }

  private async readSnapshot(): Promise<MobileNetworkSnapshot | null> {
    try {
      return await this.deps.getSnapshot();
    } catch (error) {
      console.warn('[NetworkAutoSwitch] Using no-match action:', error);
      return null;
    }
  }

  getState = (): NetworkAutoSwitchState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private updateState(updates: Partial<NetworkAutoSwitchState>): void {
    this.state = { ...this.state, ...updates };
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        console.warn('[NetworkAutoSwitch] State listener failed:', error);
      }
    }
  }

  async start(): Promise<void> {
    if (this.startupPromise) {
      await this.startupPromise;
      return;
    }
    if (this.running) return;
    this.running = true;
    const startup = this.initialize();
    this.startupPromise = startup;
    try {
      await startup;
    } finally {
      if (this.startupPromise === startup) {
        this.startupPromise = null;
      }
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    this.networkDirty = true;
    this.generation += 1;
    this.clearDebounce();
    this.networkUnsubscribe?.();
    this.networkUnsubscribe = null;
  }

  isRunning(): boolean {
    return this.running;
  }

  async onConfigChanged(): Promise<void> {
    const config = await this.readConfig();
    const signature = configSignature(config);
    if (signature === this.lastConfigSignature) return;
    this.lastConfigSignature = signature;
    this.manualOverrideFingerprint = null;
    this.syncNetworkSubscription(config.networkAutoSwitch.enabled);
    await this.evaluateNow('config-change');
  }

  async onForeground(): Promise<void> {
    await this.ensureCurrentServer();
  }

  /** 新前台会话或网络变化使上一次快照失效，先到达的传输入口可以立即重新评估。 */
  invalidateCurrentNetwork(): void {
    if (!this.running) {
      return;
    }
    this.networkDirty = true;
    this.generation += 1;
    this.clearDebounce();
  }

  /** 网络回调经过防抖，短暂断网不会立即执行 no-match。 */
  handleNetworkChanged(): void {
    if (!this.running) return;
    this.invalidateCurrentNetwork();
    const generation = this.generation;
    const timerTag = `network_auto_switch_debounce_${generation}`;
    this.debounceTimerTag = setTimer(
      () => {
        if (this.debounceTimerTag !== timerTag) return;
        clearTimer(timerTag);
        this.debounceTimerTag = null;
        this.enqueueEvaluation(generation, 'network-change');
      },
      NETWORK_CHANGE_DEBOUNCE_MS,
      timerTag
    );
  }

  /** 用户手动选择前调用，取消尚未完成的自动评估。 */
  beginManualOverride(): void {
    const needsFreshSnapshot = this.networkDirty;
    this.generation += 1;
    this.clearDebounce();
    this.networkDirty = false;
    this.manualOverrideFingerprint =
      !needsFreshSnapshot && this.state.snapshot
        ? getNetworkFingerprint(this.state.snapshot)
        : 'pending';
    this.updateState({ phase: 'manual-override', manualOverride: true, error: null });
  }

  async clearManualOverride(): Promise<void> {
    this.manualOverrideFingerprint = null;
    this.updateState({ manualOverride: false });
    await this.evaluateNow('restore-auto');
  }

  /** 设置页主动重新检测；开启自动切换时同时应用评估结果。 */
  async refresh(): Promise<void> {
    if (this.startupPromise || !this.running) {
      await this.start();
      if (this.state.phase !== 'disabled') {
        return;
      }
    }
    await this.evaluateNow('manual-refresh');
  }

  /** 快捷操作和后台同步访问服务器前调用。 */
  async ensureCurrentServer(): Promise<void> {
    try {
      await this.ensureSelection();
    } catch (error) {
      // 系统监听等外围依赖意外失败时，入口仍按最后一次可读配置继续。
      console.warn('[NetworkAutoSwitch] Using no-match action:', error);
      const config = this.lastConfig;
      try {
        const evaluation = evaluateNetworkAutoSwitch(
          config.networkAutoSwitch,
          config.servers,
          null
        );
        await this.applySelection(config, evaluation);
      } catch (fallbackError) {
        console.warn('[NetworkAutoSwitch] Keeping current configuration:', fallbackError);
      }
    }
  }

  private async ensureSelection(): Promise<void> {
    const startup = this.startupPromise ?? (!this.running ? this.start() : null);
    if (startup) {
      await startup;
    }

    while (this.running) {
      const config = await this.readConfig();
      if (!config.networkAutoSwitch.enabled) {
        return;
      }

      const signature = configSignature(config);
      if (signature !== this.lastConfigSignature) {
        await this.onConfigChanged();
        continue;
      }
      if (!this.networkUnsubscribe) {
        this.syncNetworkSubscription(true);
      }
      if (this.hasCurrentEvaluation() && this.networkUnsubscribe) {
        return;
      }
      const evaluation =
        this.queuedGeneration === this.generation
          ? this.evaluationQueue
          : this.evaluateNow('sync-preflight');
      const generation = this.generation;
      await evaluation;
      if (generation === this.generation) {
        return;
      }
    }
  }

  /**
   * 按当前网络执行一次服务器选择，不启动常驻服务或注册网络监听。
   *
   * 供 Headless 等一次性任务使用，使用与前台相同的未匹配策略。
   */
  async selectServerForCurrentNetworkOnce(): Promise<void> {
    const selection = this.oneShotSelectionQueue
      .catch(() => {})
      .then(() => this.performOneShotSelection());
    this.oneShotSelectionQueue = selection;
    await selection;
  }

  private async performOneShotSelection(): Promise<void> {
    const selectionGeneration = this.generation;
    let route = await this.resolveOneShotSelectionRoute(selectionGeneration);
    if (route.kind !== 'cold') return this.finishNonColdOneShotSelection(route);

    const snapshot = await this.readSnapshot();
    route = await this.resolveOneShotSelectionRoute(selectionGeneration);
    if (route.kind !== 'cold') return this.finishNonColdOneShotSelection(route);

    await this.applyColdOneShotSelection(route.config, snapshot);
  }

  private async resolveOneShotSelectionRoute(
    selectionGeneration: number
  ): Promise<OneShotSelectionRoute> {
    if (this.hasManagedRuntime()) return { kind: 'managed' };

    const config = await this.readConfig();
    if (this.hasManagedRuntime()) return { kind: 'managed' };
    if (!config.networkAutoSwitch.enabled) {
      return { kind: 'skip', reason: 'disabled' };
    }
    if (selectionGeneration !== this.generation || this.manualOverrideFingerprint !== null) {
      return { kind: 'skip', reason: 'superseded' };
    }
    return { kind: 'cold', config };
  }

  private async finishNonColdOneShotSelection(
    route: Exclude<OneShotSelectionRoute, { kind: 'cold' }>
  ): Promise<void> {
    if (route.kind === 'managed') {
      await this.ensureCurrentServer();
      return;
    }
    console.log(`[NetworkAutoSwitch] trigger=one-shot result=${route.reason} target=none-or-keep`);
  }

  private async applyColdOneShotSelection(
    config: AppConfig,
    snapshot: MobileNetworkSnapshot | null
  ): Promise<void> {
    const evaluation = evaluateNetworkAutoSwitch(
      config.networkAutoSwitch,
      config.servers,
      snapshot
    );
    const { config: resultingConfig } = await this.applySelection(config, evaluation);
    if (activeServer(config)?.id !== activeServer(resultingConfig)?.id) {
      this.notifySwitch(evaluation, resultingConfig);
    }

    console.log(
      `[NetworkAutoSwitch] trigger=one-shot result=${evaluation.reason} target=${
        evaluation.targetServerId ?? 'none-or-keep'
      }`
    );
  }

  private hasManagedRuntime(): boolean {
    return this.startupPromise !== null || this.running;
  }

  private hasCurrentEvaluation(): boolean {
    const currentPhase =
      this.state.phase === 'matched' ||
      this.state.phase === 'no-match' ||
      this.state.phase === 'manual-override' ||
      this.state.phase === 'error';
    return !this.networkDirty && this.debounceTimerTag === null && currentPhase;
  }

  private async initialize(): Promise<void> {
    try {
      const config = await this.readConfig();
      this.lastConfigSignature = configSignature(config);
      this.syncNetworkSubscription(config.networkAutoSwitch.enabled);
      if (config.networkAutoSwitch.enabled) {
        await this.evaluateNow('startup');
      } else {
        this.updateState({ phase: 'disabled', error: null });
      }
    } catch (error) {
      this.running = false;
      this.networkUnsubscribe?.();
      this.networkUnsubscribe = null;
      throw error;
    }
  }

  private syncNetworkSubscription(enabled: boolean): void {
    if (!this.running) return;
    if (enabled && !this.networkUnsubscribe) {
      try {
        this.networkUnsubscribe = this.deps.subscribeNetwork(() => this.handleNetworkChanged());
      } catch (error) {
        console.warn('[NetworkAutoSwitch] Network subscription unavailable:', error);
      }
    } else if (!enabled && this.networkUnsubscribe) {
      this.networkUnsubscribe();
      this.networkUnsubscribe = null;
      this.clearDebounce();
    }
  }

  private clearDebounce(): void {
    if (this.debounceTimerTag) clearTimer(this.debounceTimerTag);
    this.debounceTimerTag = null;
  }

  private evaluateNow(reason: string): Promise<EvaluationOutcome> {
    this.networkDirty = true;
    this.generation += 1;
    const generation = this.generation;
    this.clearDebounce();
    return this.enqueueEvaluation(generation, reason);
  }

  private enqueueEvaluation(generation: number, reason: string): Promise<EvaluationOutcome> {
    this.queuedGeneration = generation;
    this.evaluationQueue = this.evaluationQueue
      .catch((): EvaluationOutcome => 'completed')
      .then(() => this.performEvaluation(generation, reason))
      .finally(() => {
        if (this.queuedGeneration === generation) {
          this.queuedGeneration = null;
        }
      });
    return this.evaluationQueue;
  }

  private async performEvaluation(generation: number, trigger: string): Promise<EvaluationOutcome> {
    if (!this.running || generation !== this.generation) return 'superseded';
    this.updateState({ phase: 'detecting', error: null });
    const [snapshot, config] = await Promise.all([this.readSnapshot(), this.readConfig()]);
    if (!this.running || generation !== this.generation) {
      return 'superseded';
    }

    let evaluation: NetworkEvaluationResult;
    try {
      if (snapshot && this.manualOverrideFingerprint) {
        const currentFingerprint = getNetworkFingerprint(snapshot);
        if (this.manualOverrideFingerprint === 'pending') {
          this.manualOverrideFingerprint = currentFingerprint;
        }
        if (this.manualOverrideFingerprint === currentFingerprint) {
          const active = activeServer(config);
          this.updateState({
            phase: 'manual-override',
            snapshot,
            activeServerId: active?.id ?? null,
            activeServerName: active?.name || active?.url || null,
            lastEvaluatedAt: Date.now(),
            manualOverride: true,
          });
          this.networkDirty = false;
          return 'completed';
        }
        this.manualOverrideFingerprint = null;
      }

      evaluation = evaluateNetworkAutoSwitch(config.networkAutoSwitch, config.servers, snapshot);
    } catch (error) {
      console.warn('[NetworkAutoSwitch] Using no-match action:', error);
      evaluation = evaluateNetworkAutoSwitch(config.networkAutoSwitch, config.servers, null);
    }
    const { config: resultingConfig, writeError } = await this.applySelection(config, evaluation);
    if (!this.running || generation !== this.generation) {
      return 'superseded';
    }
    if (activeServer(config)?.id !== activeServer(resultingConfig)?.id) {
      this.notifySwitch(evaluation, resultingConfig);
    }
    const active = activeServer(resultingConfig);
    if (!snapshot && active?.id !== activeServer(config)?.id) {
      this.manualOverrideFingerprint = null;
    }
    console.log(
      `[NetworkAutoSwitch] trigger=${trigger} result=${evaluation.reason} target=${
        evaluation.targetServerId ?? 'none-or-keep'
      }`
    );
    this.updateState({
      phase: writeError !== null ? 'error' : resultPhase(evaluation),
      snapshot,
      evaluation,
      activeServerId: active?.id ?? null,
      activeServerName: active?.name || active?.url || null,
      lastEvaluatedAt: Date.now(),
      error: writeError,
      manualOverride: false,
    });
    this.networkDirty = false;
    return 'completed';
  }

  private async applySelection(
    config: AppConfig,
    evaluation: NetworkEvaluationResult
  ): Promise<{ config: AppConfig; writeError: string | null }> {
    const target = evaluation.targetServerId;
    if (target === undefined || target === (activeServer(config)?.id ?? null)) {
      return { config, writeError: null };
    }
    try {
      const updated = await this.deps.switchServer(target);
      this.lastConfig = updated;
      return { config: updated, writeError: null };
    } catch (error) {
      console.warn('[NetworkAutoSwitch] Keeping active server after write failure:', error);
      const message = error instanceof Error ? error.message : String(error);
      return { config, writeError: message || i18n.t('common.unknownError') };
    }
  }

  private notifySwitch(evaluation: NetworkEvaluationResult, config: AppConfig): void {
    const mode = config.networkAutoSwitch.notificationMode;
    if (mode !== 'none') {
      try {
        this.deps.notify(this.notificationMessage(evaluation, config), mode);
      } catch (error) {
        console.warn('[NetworkAutoSwitch] Notification failed:', error);
      }
    }
  }

  private notificationMessage(
    evaluation: NetworkEvaluationResult,
    resultingConfig: AppConfig
  ): string {
    const active = activeServer(resultingConfig);
    if (!active) return i18n.t('networkAutoSwitch.notificationRemoved');
    // 通知可能出现在锁屏，未命名时不能暴露 URL 中的凭据或路径。
    let name = active.name?.trim();
    if (!name) {
      try {
        name = new URL(active.url).hostname;
      } catch {
        return i18n.t('settings.serverSwitched');
      }
    }
    if (!name) {
      return i18n.t('settings.serverSwitched');
    }
    if (evaluation.reason === 'matched-rule') {
      return i18n.t('networkAutoSwitch.notificationRule', {
        rule: evaluation.matchedRuleName,
        server: name,
      });
    }
    return i18n.t('networkAutoSwitch.notificationDefault', { server: name });
  }
}

export const networkAutoSwitchService = new NetworkAutoSwitchService();

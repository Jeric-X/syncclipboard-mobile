jest.mock('native-util', () => ({
  showNotification: jest.fn(),
  getCurrentNetworkInfo: jest.fn(),
}));
jest.mock('native-timer', () => {
  const timers = new Map<string, ReturnType<typeof setInterval>>();
  return {
    setTimer: (callback: () => void, intervalMs: number, tag: string) => {
      const existing = timers.get(tag);
      if (existing) clearInterval(existing);
      timers.set(tag, setInterval(callback, intervalMs));
      return tag;
    },
    clearTimer: (tag: string) => {
      const timer = timers.get(tag);
      if (timer) clearInterval(timer);
      timers.delete(tag);
    },
  };
});
jest.mock('../../services/CurrentNetworkService', () => ({
  currentNetworkService: {
    getSnapshot: jest.fn(),
    subscribe: jest.fn(() => jest.fn()),
  },
}));
jest.mock('../../services/ConfigService', () => ({
  configService: {
    getConfig: jest.fn(),
    setActiveServerById: jest.fn(),
  },
}));

import { Platform } from 'react-native';
import { showNotification } from 'native-util';
import { configService } from '../../services/ConfigService';
import { currentNetworkService } from '../../services/CurrentNetworkService';
import { NetworkAutoSwitchService } from '../../services/NetworkAutoSwitchService';
import type { NetworkAutoSwitchDependencies } from '../../services/NetworkAutoSwitchService';
import { DEFAULT_APP_CONFIG, type AppConfig } from '../../types/storage';
import type { MobileNetworkSnapshot } from '../../types/networkAutoSwitch';

const wifi: MobileNetworkSnapshot = {
  isConnected: true,
  isInternetReachable: true,
  type: 'wifi',
  ssid: 'Home',
  ipAddresses: ['192.168.1.20'],
  capturedAt: 100,
  unavailableReasons: [],
};

function createConfig(activeServerIndex = 1): AppConfig {
  return {
    ...DEFAULT_APP_CONFIG,
    servers: [
      { id: 'home', name: 'Home', type: 'syncclipboard', url: 'http://home' },
      { id: 'public', name: 'Public', type: 'syncclipboard', url: 'https://public' },
    ],
    activeServerIndex,
    networkAutoSwitch: {
      enabled: true,
      notificationMode: 'system',
      noMatchAction: 'keep',
      rules: [
        {
          id: 'home-rule',
          name: 'Home Wi-Fi',
          enabled: true,
          targetServerId: 'home',
          networkTypes: [],
          ssids: ['Home'],
          ipRanges: [],
          matchMode: 'all',
        },
      ],
    },
  };
}

function harness(initial = createConfig()) {
  let config = initial;
  let snapshot = wifi;
  let networkListener: (() => void) | null = null;
  const notify = jest.fn();
  const unsubscribe = jest.fn();
  const switchServer = jest.fn(async (serverId: string | null) => {
    config = {
      ...config,
      activeServerIndex:
        serverId === null ? -1 : config.servers.findIndex((server) => server.id === serverId),
    };
    return config;
  });
  const deps: NetworkAutoSwitchDependencies = {
    getConfig: jest.fn(async () => config),
    switchServer,
    getSnapshot: jest.fn(async () => snapshot),
    subscribeNetwork: jest.fn((listener) => {
      networkListener = listener;
      return unsubscribe;
    }),
    notify,
  };
  const service = new NetworkAutoSwitchService(deps);
  return {
    service,
    deps,
    notify,
    switchServer,
    unsubscribe,
    getConfig: () => config,
    setConfig: (next: AppConfig) => {
      config = next;
    },
    setSnapshot: (next: MobileNetworkSnapshot) => {
      snapshot = next;
    },
    emitNetwork: () => networkListener?.(),
  };
}

async function flushMicrotasksUntil(predicate: () => boolean): Promise<void> {
  for (let step = 0; step < 20 && !predicate(); step += 1) {
    await Promise.resolve();
  }
}

describe('NetworkAutoSwitchService', () => {
  beforeEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it.each(['system', 'toast', 'none'] as const)('iOS 自动切换按 %s 模式发送通知', async (mode) => {
    const originalOS = Platform.OS;
    Platform.OS = 'ios';
    const config = createConfig();
    config.networkAutoSwitch.notificationMode = mode;
    const service = new NetworkAutoSwitchService();
    try {
      jest.mocked(configService.getConfig).mockResolvedValue(config);
      jest
        .mocked(configService.setActiveServerById)
        .mockResolvedValue({ ...config, activeServerIndex: 0 });
      jest.mocked(currentNetworkService.getSnapshot).mockResolvedValue(wifi);
      await service.start();
      expect(configService.setActiveServerById).toHaveBeenCalledWith('home');
      if (mode === 'system') {
        expect(showNotification).toHaveBeenCalledWith(
          expect.objectContaining({ content: 'Home Wi-Fi → Home' })
        );
      } else {
        expect(showNotification).not.toHaveBeenCalled();
      }
    } finally {
      await service.stop();
      Platform.OS = originalOS;
    }
  });

  it('未命名服务器的通知只显示主机名，不泄露凭据、路径和查询参数', async () => {
    const config = createConfig();
    config.servers[0].name = undefined;
    config.servers[0].url = 'https://user:pass@sync.example.org/private?token=secret';
    const h = harness(config);
    await h.service.start();
    expect(h.notify).toHaveBeenCalledWith('Home Wi-Fi → sync.example.org', 'system');
  });

  it('启动时按当前网络切换，并仅在实际变化时通知', async () => {
    const h = harness();
    await h.service.start();
    expect(h.switchServer).toHaveBeenCalledWith('home');
    expect(h.notify).toHaveBeenCalledWith('Home Wi-Fi → Home', 'system');
    expect(h.service.getState()).toMatchObject({
      phase: 'matched',
      activeServerId: 'home',
      manualOverride: false,
    });

    await h.service.refresh();
    expect(h.switchServer).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledTimes(1);
  });

  it('关闭自动选服时，第一次手动检测仍读取快照', async () => {
    const config = createConfig();
    config.networkAutoSwitch.enabled = false;
    const h = harness(config);
    await h.service.refresh();
    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(1);
    expect(h.service.getState().snapshot).toEqual(wifi);
    expect(h.switchServer).not.toHaveBeenCalled();
  });

  it('并发启动与同步前检查共享同一次初始化', async () => {
    const h = harness();
    let resolveInitialConfig: ((config: AppConfig) => void) | undefined;
    const initialConfig = new Promise<AppConfig>((resolve) => {
      resolveInitialConfig = resolve;
    });
    const getConfig = h.deps.getConfig as jest.MockedFunction<typeof h.deps.getConfig>;
    getConfig
      .mockImplementationOnce(() => initialConfig)
      .mockImplementation(async () => h.getConfig());

    const startup = h.service.start();
    const preflight = h.service.ensureCurrentServer();
    resolveInitialConfig?.(h.getConfig());
    await Promise.all([startup, preflight]);

    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(1);
    expect(h.switchServer).toHaveBeenCalledTimes(1);
  });

  it('同一次前台的启动和操作共用结果，回前台后并发入口只重新评估一次', async () => {
    const h = harness();
    await Promise.all([h.service.start(), h.service.ensureCurrentServer()]);
    await h.service.onForeground();
    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(1);

    h.service.invalidateCurrentNetwork();
    let release!: (snapshot: MobileNetworkSnapshot) => void;
    jest.mocked(h.deps.getSnapshot).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    const entries = Promise.all([
      h.service.ensureCurrentServer(),
      h.service.onForeground(),
      h.service.ensureCurrentServer(),
    ]);
    await flushMicrotasksUntil(() => h.service.getState().phase === 'detecting');
    release(wifi);
    await entries;
    await h.service.ensureCurrentServer();
    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(2);
  });

  it.each(['keep', 'none', 'defaultServer'] as const)(
    '无法识别网络时共享未匹配策略 %s',
    async (action) => {
      const config = createConfig();
      config.networkAutoSwitch.noMatchAction = action;
      config.networkAutoSwitch.defaultServerId = 'home';
      const h = harness(config);
      jest.mocked(h.deps.getSnapshot).mockRejectedValue(new Error('snapshot unavailable'));
      await Promise.all([
        h.service.start(),
        h.service.ensureCurrentServer(),
        h.service.ensureCurrentServer(),
      ]);
      await h.service.ensureCurrentServer();
      expect(h.deps.getSnapshot).toHaveBeenCalledTimes(1);
      const selected = action === 'keep' ? 'public' : action === 'none' ? null : 'home';
      expect(h.service.getState()).toMatchObject({ phase: 'no-match', activeServerId: selected });
    }
  );

  it('保存选中服务器失败时保留原配置，所有等待者正常完成', async () => {
    const h = harness();
    h.switchServer.mockRejectedValueOnce(new Error('write failed'));
    await Promise.all([h.service.ensureCurrentServer(), h.service.ensureCurrentServer()]);
    await h.service.ensureCurrentServer();
    expect(h.switchServer).toHaveBeenCalledTimes(1);
    expect(h.service.getState()).toMatchObject({ activeServerId: 'public', error: 'write failed' });
    expect(h.getConfig().activeServerIndex).toBe(1);
  });

  it('一次性选择不启动服务或注册网络监听', async () => {
    const h = harness();

    await h.service.selectServerForCurrentNetworkOnce();

    expect(h.service.isRunning()).toBe(false);
    expect(h.deps.subscribeNetwork).not.toHaveBeenCalled();
    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(1);
    expect(h.switchServer).toHaveBeenCalledWith('home');
  });

  it('自动切换关闭时一次性选择不读取网络', async () => {
    const initial = createConfig();
    const h = harness({
      ...initial,
      networkAutoSwitch: { ...initial.networkAutoSwitch, enabled: false },
    });

    await h.service.selectServerForCurrentNetworkOnce();

    expect(h.deps.getSnapshot).not.toHaveBeenCalled();
    expect(h.deps.subscribeNetwork).not.toHaveBeenCalled();
    expect(h.switchServer).not.toHaveBeenCalled();
  });

  it('服务运行时一次性选择委托给同步前检查并保留手动选择', async () => {
    const h = harness(createConfig(0));
    await h.service.start();
    h.service.beginManualOverride();
    h.setConfig({ ...h.getConfig(), activeServerIndex: 1 });
    const ensureCurrentServer = jest.spyOn(h.service, 'ensureCurrentServer');

    await h.service.selectServerForCurrentNetworkOnce();

    expect(ensureCurrentServer).toHaveBeenCalledTimes(1);
    expect(h.switchServer).not.toHaveBeenCalled();
    expect(h.service.getState().phase).toBe('manual-override');
  });

  it('服务处于等待网络时关闭自动切换后忽略旧状态', async () => {
    const h = harness(createConfig(0));
    h.setSnapshot({ ...wifi, isConnected: false, type: 'none' });
    await h.service.start();
    expect(h.service.getState().phase).toBe('no-match');
    const current = h.getConfig();
    h.setConfig({
      ...current,
      networkAutoSwitch: { ...current.networkAutoSwitch, enabled: false },
    });

    await expect(h.service.selectServerForCurrentNetworkOnce()).resolves.toBeUndefined();

    expect(h.switchServer).not.toHaveBeenCalled();
  });

  it('冷启动选服读取网络期间关闭自动切换后保留当前服务器', async () => {
    const h = harness();
    let resolveSnapshot: ((snapshot: MobileNetworkSnapshot) => void) | undefined;
    const pendingSnapshot = new Promise<MobileNetworkSnapshot>((resolve) => {
      resolveSnapshot = resolve;
    });
    (h.deps.getSnapshot as jest.Mock).mockImplementationOnce(() => pendingSnapshot);

    const selection = h.service.selectServerForCurrentNetworkOnce();
    await flushMicrotasksUntil(() => (h.deps.getSnapshot as jest.Mock).mock.calls.length === 1);
    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(1);
    const current = h.getConfig();
    h.setConfig({
      ...current,
      networkAutoSwitch: { ...current.networkAutoSwitch, enabled: false },
    });
    resolveSnapshot?.(wifi);
    await selection;

    expect(h.switchServer).not.toHaveBeenCalled();
    expect(h.getConfig().servers[h.getConfig().activeServerIndex]?.id).toBe('public');
  });

  it('冷启动选服读取网络期间手动选择服务器后不覆盖用户选择', async () => {
    const h = harness(createConfig(0));
    let resolveSnapshot: ((snapshot: MobileNetworkSnapshot) => void) | undefined;
    const pendingSnapshot = new Promise<MobileNetworkSnapshot>((resolve) => {
      resolveSnapshot = resolve;
    });
    (h.deps.getSnapshot as jest.Mock).mockImplementationOnce(() => pendingSnapshot);

    const selection = h.service.selectServerForCurrentNetworkOnce();
    await flushMicrotasksUntil(() => (h.deps.getSnapshot as jest.Mock).mock.calls.length === 1);
    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(1);
    h.service.beginManualOverride();
    h.setConfig({ ...h.getConfig(), activeServerIndex: 1 });
    resolveSnapshot?.(wifi);
    await selection;

    expect(h.switchServer).not.toHaveBeenCalled();
    expect(h.getConfig().servers[h.getConfig().activeServerIndex]?.id).toBe('public');
  });

  it('运行中的评估被网络事件作废后重新读取最新快照', async () => {
    jest.useFakeTimers();
    const h = harness(createConfig(0));
    await h.service.start();
    let resolveStaleSnapshot: ((snapshot: MobileNetworkSnapshot) => void) | undefined;
    const staleSnapshot = new Promise<MobileNetworkSnapshot>((resolve) => {
      resolveStaleSnapshot = resolve;
    });
    (h.deps.getSnapshot as jest.Mock).mockImplementationOnce(() => staleSnapshot);

    h.service.invalidateCurrentNetwork();
    const foregroundEvaluation = h.service.onForeground();
    await flushMicrotasksUntil(() => h.service.getState().phase === 'detecting');
    expect(h.service.getState().phase).toBe('detecting');

    h.setSnapshot({ ...wifi, ssid: 'Office', capturedAt: 200 });
    h.emitNetwork();
    const oneShotSelection = h.service.selectServerForCurrentNetworkOnce();
    resolveStaleSnapshot?.(wifi);
    await Promise.all([foregroundEvaluation, oneShotSelection]);

    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(3);
    expect(h.service.getState()).toMatchObject({
      phase: 'no-match',
      snapshot: expect.objectContaining({ ssid: 'Office' }),
    });
  });

  it('同步前最终评估被网络事件作废后继续读取最新快照', async () => {
    jest.useFakeTimers();
    const h = harness(createConfig(0));
    await h.service.start();
    let resolveStaleSnapshot: ((snapshot: MobileNetworkSnapshot) => void) | undefined;
    const staleSnapshot = new Promise<MobileNetworkSnapshot>((resolve) => {
      resolveStaleSnapshot = resolve;
    });
    (h.deps.getSnapshot as jest.Mock).mockImplementationOnce(() => staleSnapshot);

    h.setSnapshot({ ...wifi, ssid: 'Office', capturedAt: 200 });
    h.emitNetwork();
    const oneShotSelection = h.service.selectServerForCurrentNetworkOnce();
    await flushMicrotasksUntil(() => h.service.getState().phase === 'detecting');
    expect(h.service.getState().phase).toBe('detecting');

    h.setSnapshot({ ...wifi, capturedAt: 300 });
    h.emitNetwork();
    resolveStaleSnapshot?.({ ...wifi, ssid: 'Office', capturedAt: 200 });
    await oneShotSelection;

    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(3);
    expect(h.service.getState()).toMatchObject({
      phase: 'matched',
      snapshot: expect.objectContaining({ ssid: 'Home', capturedAt: 300 }),
    });
  });

  it('启动评估被网络事件作废后重新读取最新快照', async () => {
    jest.useFakeTimers();
    const h = harness(createConfig(0));
    let resolveStartupSnapshot: ((snapshot: MobileNetworkSnapshot) => void) | undefined;
    const startupSnapshot = new Promise<MobileNetworkSnapshot>((resolve) => {
      resolveStartupSnapshot = resolve;
    });
    (h.deps.getSnapshot as jest.Mock).mockImplementationOnce(() => startupSnapshot);

    const startup = h.service.start();
    await flushMicrotasksUntil(() => h.service.getState().phase === 'detecting');
    expect(h.service.getState().phase).toBe('detecting');

    h.setSnapshot({ ...wifi, ssid: 'Office', capturedAt: 200 });
    h.service.handleNetworkChanged();
    const oneShotSelection = h.service.selectServerForCurrentNetworkOnce();
    resolveStartupSnapshot?.(wifi);
    await Promise.all([startup, oneShotSelection]);

    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(2);
    expect(h.service.getState()).toMatchObject({
      phase: 'no-match',
      snapshot: expect.objectContaining({ ssid: 'Office' }),
    });
  });

  it('并发冷启动选服串行执行且最后应用较新的网络快照', async () => {
    const initial = createConfig();
    const h = harness({
      ...initial,
      networkAutoSwitch: {
        ...initial.networkAutoSwitch,
        noMatchAction: 'defaultServer',
        defaultServerId: 'public',
      },
    });
    let resolveFirstSwitch: (() => void) | undefined;
    const firstSwitch = new Promise<void>((resolve) => {
      resolveFirstSwitch = resolve;
    });
    (h.deps.getSnapshot as jest.Mock)
      .mockResolvedValueOnce(wifi)
      .mockResolvedValueOnce({ ...wifi, ssid: 'Office', capturedAt: 200 });
    (h.deps.switchServer as jest.Mock).mockImplementation(async (serverId: string | null) => {
      if (serverId === 'home') await firstSwitch;
      const current = h.getConfig();
      const next = {
        ...current,
        activeServerIndex:
          serverId === null ? -1 : current.servers.findIndex((server) => server.id === serverId),
      };
      h.setConfig(next);
      return next;
    });

    const first = h.service.selectServerForCurrentNetworkOnce();
    const second = h.service.selectServerForCurrentNetworkOnce();
    await flushMicrotasksUntil(() => (h.deps.getSnapshot as jest.Mock).mock.calls.length === 1);
    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(1);

    resolveFirstSwitch?.();
    await Promise.all([first, second]);

    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(2);
    expect(h.getConfig().servers[h.getConfig().activeServerIndex]?.id).toBe('public');
  });

  it('一次性选择离线时使用保持当前服务器策略', async () => {
    const h = harness();
    h.setSnapshot({ ...wifi, isConnected: false, type: 'none' });

    await expect(h.service.selectServerForCurrentNetworkOnce()).resolves.toBeUndefined();

    expect(h.switchServer).not.toHaveBeenCalled();
    expect(h.getConfig().activeServerIndex).toBe(1);
  });

  it('一次性选择读取失败时应用未匹配策略', async () => {
    const h = harness();
    const error = new Error('network unavailable');
    (h.deps.getSnapshot as jest.Mock).mockRejectedValueOnce(error);

    await expect(h.service.selectServerForCurrentNetworkOnce()).resolves.toBeUndefined();

    expect(h.service.isRunning()).toBe(false);
    expect(h.deps.subscribeNetwork).not.toHaveBeenCalled();
    expect(h.switchServer).not.toHaveBeenCalled();
    expect(h.getConfig().activeServerIndex).toBe(1);
  });

  it('按配置选择 Toast 通知方式', async () => {
    const initial = createConfig();
    const h = harness({
      ...initial,
      networkAutoSwitch: { ...initial.networkAutoSwitch, notificationMode: 'toast' },
    });
    await h.service.start();
    expect(h.notify).toHaveBeenCalledWith('Home Wi-Fi → Home', 'toast');
  });

  it('选择不通知时仍切换服务器但不发送提示', async () => {
    const initial = createConfig();
    const h = harness({
      ...initial,
      networkAutoSwitch: { ...initial.networkAutoSwitch, notificationMode: 'none' },
    });
    await h.service.start();
    expect(h.switchServer).toHaveBeenCalledWith('home');
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('断网时按无匹配策略移除当前服务器', async () => {
    const h = harness({
      ...createConfig(),
      networkAutoSwitch: {
        ...createConfig().networkAutoSwitch,
        noMatchAction: 'none',
      },
    });
    h.setSnapshot({ ...wifi, isConnected: false, type: 'none' });
    await h.service.start();
    expect(h.switchServer).toHaveBeenCalledWith(null);
    expect(h.service.getState().phase).toBe('no-match');
  });

  it('连续网络事件只应用最后一份稳定快照', async () => {
    jest.useFakeTimers();
    const h = harness(createConfig(0));
    await h.service.start();
    h.setSnapshot({ ...wifi, ssid: 'Office', type: 'cellular' });
    h.emitNetwork();
    h.setSnapshot({ ...wifi, ssid: 'Home' });
    h.emitNetwork();
    expect(h.switchServer).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(999);
    expect(h.switchServer).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await Promise.resolve();
    expect(h.service.getState().evaluation?.reason).toBe('matched-rule');
  });

  it('稳定网络下同步前不重复读取快照，仅在网络变脏时重新评估', async () => {
    const h = harness(createConfig(0));
    await h.service.start();
    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(1);

    await h.service.ensureCurrentServer();
    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(1);

    h.emitNetwork();
    await h.service.ensureCurrentServer();
    expect(h.deps.getSnapshot).toHaveBeenCalledTimes(2);
    await h.service.stop();
  });

  it('手动选择取消待执行防抖，相同网络不会自动切回', async () => {
    jest.useFakeTimers();
    const h = harness(createConfig(0));
    await h.service.start();
    h.emitNetwork();
    h.service.beginManualOverride();
    h.setConfig({ ...h.getConfig(), activeServerIndex: 1 });
    await jest.advanceTimersByTimeAsync(2500);
    expect(h.switchServer).not.toHaveBeenCalled();
    await h.service.refresh();
    expect(h.switchServer).not.toHaveBeenCalled();
    expect(h.service.getState().phase).toBe('manual-override');

    h.setSnapshot({ ...wifi, ssid: 'Other', type: 'cellular' });
    h.emitNetwork();
    await jest.advanceTimersByTimeAsync(1000);
    await Promise.resolve();
    expect(h.service.getState().manualOverride).toBe(false);
  });

  it('防抖期网络已变化时，手动选择绑定下次获取的新快照', async () => {
    jest.useFakeTimers();
    const h = harness(createConfig(0));
    await h.service.start();

    h.setSnapshot({ ...wifi, ipAddresses: ['192.168.1.21'], capturedAt: 200 });
    h.emitNetwork();
    h.service.beginManualOverride();
    h.setConfig({ ...h.getConfig(), activeServerIndex: 1 });

    await h.service.refresh();
    expect(h.switchServer).not.toHaveBeenCalled();
    expect(h.service.getState()).toMatchObject({
      phase: 'manual-override',
      activeServerId: 'public',
      manualOverride: true,
    });

    await jest.advanceTimersByTimeAsync(1000);
    expect(h.switchServer).not.toHaveBeenCalled();
  });

  it('规则配置变化清除手动覆盖并立即重新评估', async () => {
    const h = harness(createConfig(0));
    await h.service.start();
    h.service.beginManualOverride();
    h.setConfig({
      ...h.getConfig(),
      networkAutoSwitch: {
        ...h.getConfig().networkAutoSwitch,
        rules: [{ ...h.getConfig().networkAutoSwitch.rules[0], name: 'Updated' }],
      },
    });
    await h.service.onConfigChanged();
    expect(h.service.getState().manualOverride).toBe(false);
    expect(h.service.getState().evaluation?.matchedRuleName).toBe('Updated');
  });

  it('关闭功能后解除网络监听且不切换', async () => {
    const h = harness(createConfig(0));
    await h.service.start();
    h.setConfig({
      ...h.getConfig(),
      networkAutoSwitch: { ...h.getConfig().networkAutoSwitch, enabled: false },
    });
    await h.service.onConfigChanged();
    expect(h.unsubscribe).toHaveBeenCalled();
    expect(h.service.getState().phase).toBe('disabled');
  });

  it('读取失败时保留未匹配结果', async () => {
    const h = harness();
    (h.deps.getSnapshot as jest.Mock).mockRejectedValueOnce(new Error('network unavailable'));
    await h.service.start();
    expect(h.switchServer).not.toHaveBeenCalled();
    expect(h.service.getState()).toMatchObject({ phase: 'no-match', error: null });
  });

  it('停止后取消订阅且不响应网络事件', async () => {
    const h = harness(createConfig(0));
    await h.service.start();
    await h.service.stop();
    h.emitNetwork();
    expect(h.unsubscribe).toHaveBeenCalled();
    expect(h.switchServer).not.toHaveBeenCalled();
  });
});

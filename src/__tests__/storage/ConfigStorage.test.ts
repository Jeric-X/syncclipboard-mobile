import { configService } from '@/services/ConfigService';
import { ConfigStorage } from '@/storage/ConfigStorage';
import { AppConfig, DEFAULT_APP_CONFIG, STORAGE_KEYS } from '@/types/storage';
import { ConflictResolution } from '@/types/sync';
import { ServerConfig } from '@/types/api';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  removeItem: jest.fn(),
  clear: jest.fn(),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';

interface TestableConfigStorage extends ConfigStorage {
  initialize(): Promise<void>;
}

interface ConfigStoragePrivate {
  initialized: boolean;
  config: AppConfig | null;
}

describe('ConfigStorage', () => {
  let configStorage: TestableConfigStorage;
  const mockGetItem = AsyncStorage.getItem as jest.Mock;
  const mockSetItem = AsyncStorage.setItem as jest.Mock;

  const getPrivate = (storage: TestableConfigStorage): ConfigStoragePrivate => {
    return storage as unknown as ConfigStoragePrivate;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetItem.mockReset();
    mockSetItem.mockReset();
    configStorage = ConfigStorage.getInstance() as TestableConfigStorage;
    const privateProps = getPrivate(configStorage);
    privateProps.initialized = false;
    privateProps.config = null;
  });

  describe('initialize', () => {
    it.each([undefined, 'newest', 'ask', 'invalid'])(
      '旧策略 %s 使用一秒窗口且不自动覆盖',
      async (conflictResolution) => {
        mockGetItem.mockResolvedValue(JSON.stringify({ conflictResolution, conflictWindowMs: -1 }));
        expect(await configStorage.getConfig()).toMatchObject({
          conflictResolution: 'skip',
          conflictWindowMs: 1000,
        });
      }
    );

    it.each([
      [ConflictResolution.UseLocal, 0],
      [ConflictResolution.UseRemote, 3000],
      [ConflictResolution.Skip, 1000],
    ] as const)(
      '重新加载后保留 %s 和窗口 %i 毫秒',
      async (conflictResolution, conflictWindowMs) => {
        mockGetItem.mockResolvedValue(null);
        const settings = { conflictResolution, conflictWindowMs };
        await configStorage.updateModule('sync', settings);
        mockGetItem.mockResolvedValue(mockSetItem.mock.calls.at(-1)![1]);
        getPrivate(configStorage).initialized = false;
        getPrivate(configStorage).config = null;
        expect(await configStorage.getConfig()).toMatchObject(settings);
      }
    );

    it('旧配置缺少仅自动复制文字字段时默认允许复制图片', async () => {
      mockGetItem.mockResolvedValue(JSON.stringify({ autoSync: true }));

      const config = await configStorage.getConfig();

      expect(config.autoCopyTextOnly).toBe(false);
    });

    it('仅自动复制文字开关可以通过同步模块保存并在重新加载后保留', async () => {
      mockGetItem.mockResolvedValue(null);
      await configStorage.updateModule('sync', { autoCopyTextOnly: true });
      const persisted = mockSetItem.mock.calls.at(-1)![1];
      mockGetItem.mockResolvedValue(persisted);
      getPrivate(configStorage).initialized = false;
      getPrivate(configStorage).config = null;

      expect((await configStorage.getConfig()).autoCopyTextOnly).toBe(true);
    });

    it('并发冷启动只迁移保存一次，所有入口使用与存储一致的稳定 ID', async () => {
      mockGetItem.mockResolvedValue(
        JSON.stringify({
          servers: [{ type: 'syncclipboard', url: 'https://saved.example.com' }],
          activeServerIndex: 0,
          networkAutoSwitch: { rules: [{ name: 'Home', targetServerId: '' }] },
        })
      );
      mockSetItem.mockResolvedValue(undefined);

      const [runtime, toast] = await Promise.all([
        configStorage.getConfig(),
        configStorage.getConfig(),
        configStorage.initialize(),
      ]);

      expect(mockGetItem).toHaveBeenCalledTimes(1);
      expect(mockSetItem).toHaveBeenCalledTimes(1);
      const persisted = JSON.parse(mockSetItem.mock.calls[0][1]);
      expect(runtime).toEqual(persisted);
      expect(toast).toEqual(persisted);
      expect(runtime.servers[0].id).toMatch(/^server_/);
      expect(runtime.networkAutoSwitch.rules[0].id).toMatch(/^rule_/);
    });

    it('迁移保存尚未完成时，后续读取继续等待同一次初始化', async () => {
      let finishSave!: () => void;
      let savingStarted!: () => void;
      const saving = new Promise<void>((resolve) => {
        savingStarted = resolve;
      });
      const save = new Promise<void>((resolve) => {
        finishSave = resolve;
      });
      mockGetItem.mockResolvedValue(null);
      mockSetItem.mockImplementation(() => {
        savingStarted();
        return save;
      });
      const completed = jest.fn();
      const first = configStorage.getConfig().then(completed);
      await saving;
      const second = configStorage.getConfig().then(completed);
      await Promise.resolve();
      const completedWhileSaving = completed.mock.calls.length;
      finishSave();
      await Promise.all([first, second]);

      expect(completedWhileSaving).toBe(0);
      expect(completed).toHaveBeenCalledTimes(2);
      expect(mockGetItem).toHaveBeenCalledTimes(1);
      expect(mockSetItem).toHaveBeenCalledTimes(1);
    });

    it('并发读取失败共同回退到默认配置，不重复初始化', async () => {
      const logError = jest.spyOn(console, 'error').mockImplementation(() => {});
      mockGetItem.mockRejectedValue(new Error('read failed'));
      try {
        const configs = await Promise.all([configStorage.getConfig(), configStorage.getConfig()]);
        expect(configs).toEqual([DEFAULT_APP_CONFIG, DEFAULT_APP_CONFIG]);
        expect(mockGetItem).toHaveBeenCalledTimes(1);
        expect(logError).toHaveBeenCalledTimes(1);
        await configStorage.getConfig();
        expect(mockGetItem).toHaveBeenCalledTimes(1);
      } finally {
        logError.mockRestore();
      }
    });

    it('should load config from storage', async () => {
      const mockConfig: AppConfig = {
        ...DEFAULT_APP_CONFIG,
        servers: [{ type: 'syncclipboard', url: 'https://test.com' }],
        activeServerIndex: 0,
      };
      mockGetItem.mockResolvedValue(JSON.stringify(mockConfig));

      await configStorage.initialize();

      expect(mockGetItem).toHaveBeenCalledWith(STORAGE_KEYS.CONFIG);
      const migrated = await configStorage.getConfig();
      expect(migrated.servers[0].id).toMatch(/^server_/);
    });

    it('should preserve loaded config when migration persistence fails', async () => {
      const mockConfig: AppConfig = {
        ...DEFAULT_APP_CONFIG,
        servers: [{ type: 'syncclipboard', url: 'https://saved.example.com' }],
        activeServerIndex: 0,
      };
      const storageError = new Error('storage unavailable');
      mockGetItem.mockResolvedValue(JSON.stringify(mockConfig));
      mockSetItem.mockRejectedValue(storageError);
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      const consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});

      await configStorage.initialize();

      const loaded = await configStorage.getConfig();
      expect(loaded.servers).toHaveLength(1);
      expect(loaded.servers[0].url).toBe('https://saved.example.com');
      expect(loaded.servers[0].id).toMatch(/^server_/);
      expect(consoleWarn).toHaveBeenCalledWith(
        '[ConfigStorage] Failed to persist migrated config:',
        storageError
      );
      consoleError.mockRestore();
      consoleWarn.mockRestore();
    });

    it('should use default config if no config storage', async () => {
      mockGetItem.mockResolvedValue(null);
      mockSetItem.mockResolvedValue(undefined);

      await configStorage.initialize();

      expect(mockSetItem).toHaveBeenCalled();
    });

    it('should not reload if already initialized', async () => {
      const privateProps = getPrivate(configStorage);
      privateProps.initialized = true;

      await configStorage.initialize();

      expect(mockGetItem).not.toHaveBeenCalled();
    });
  });

  describe('getConfig', () => {
    it('should return config after initialization', async () => {
      const mockConfig: AppConfig = {
        ...DEFAULT_APP_CONFIG,
      };
      mockGetItem.mockResolvedValue(JSON.stringify(mockConfig));

      const result = await configStorage.getConfig();

      expect(result).toBeDefined();
    });

    it('should return a copy of config', async () => {
      mockGetItem.mockResolvedValue(JSON.stringify(DEFAULT_APP_CONFIG));

      const result = await configStorage.getConfig();
      const result2 = await configStorage.getConfig();

      expect(result).not.toBe(result2);
    });
  });

  it('切换服务器只修改自己的字段，不覆盖排队保存的后台任务设置', async () => {
    mockGetItem.mockResolvedValue(
      JSON.stringify({
        ...DEFAULT_APP_CONFIG,
        enableBackgroundTasks: true,
        servers: [{ id: 'a', type: 'syncclipboard', url: 'https://a.example' }],
        activeServerIndex: 0,
      })
    );
    mockSetItem.mockResolvedValue(undefined);
    await configStorage.initialize();
    let finish!: () => void;
    mockSetItem.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    const saving = configStorage.updateConfig({ enableBackgroundTasks: false });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const switching = configService.setActiveServerById('a');
    finish();
    await Promise.all([saving, switching]);
    expect((await configStorage.getConfig()).enableBackgroundTasks).toBe(false);
    expect(JSON.parse(mockSetItem.mock.calls.at(-1)![1]).enableBackgroundTasks).toBe(false);
  });

  it('模块更新只接受所属字段，不会写入旧快照中的其他模块', async () => {
    mockGetItem.mockResolvedValue(null);
    mockSetItem.mockResolvedValue(undefined);
    await configStorage.initialize();
    const old = await configStorage.getConfig();
    await configStorage.updateConfig({ theme: 'dark' });
    await configStorage.updateModule('sync', { ...old, autoSync: false });
    const result = await configStorage.getConfig();
    expect(result.theme).toBe('dark');
    expect(result.autoSync).toBe(false);
  });

  it('服务器更新保存失败不会提前改变内存服务器列表', async () => {
    mockGetItem.mockResolvedValue(
      JSON.stringify({
        ...DEFAULT_APP_CONFIG,
        servers: [{ id: 'a', type: 'syncclipboard', url: 'https://a.example' }],
        activeServerIndex: 0,
      })
    );
    mockSetItem.mockResolvedValue(undefined);
    await configStorage.initialize();
    mockSetItem.mockRejectedValueOnce(new Error('disk failed'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(configService.updateServer(0, { url: 'https://new.example' })).rejects.toThrow(
        'disk failed'
      );
      expect((await configService.getActiveServer())?.url).toBe('https://a.example');
    } finally {
      log.mockRestore();
    }
  });

  it.each(['reset', 'replace'])('%s 完整替换配置，不保留旧可选字段', async (operation) => {
    await configStorage.updateConfig({ needsHistoryReorganize: true });
    if (operation === 'reset') {
      await configService.resetConfig();
    } else {
      await configStorage.replaceConfig(DEFAULT_APP_CONFIG);
    }
    expect((await configStorage.getConfig()).needsHistoryReorganize).toBeUndefined();
  });

  describe('本机历史整理标记', () => {
    const initial = {
      servers: [
        { id: 'a', type: 'syncclipboard', url: 'https://a.example' },
        { id: 'b', type: 'webdav', url: 'https://b.example' },
      ],
      activeServerIndex: 0,
      enableHistorySync: true,
      needsHistoryReorganize: false,
    };

    beforeEach(async () => {
      mockGetItem.mockResolvedValue(JSON.stringify(initial));
      await configStorage.initialize();
      mockSetItem.mockClear();
    });

    const changes = [
      { name: '手动切服', save: () => configService.setActiveServer(1) },
      { name: '自动切服', save: () => configService.setActiveServerById('b') },
      {
        name: '导入配置切服',
        save: () =>
          configService.importConfig(JSON.stringify({ ...initial, activeServerIndex: 1 })),
      },
      {
        name: '关闭历史同步',
        save: () => configService.updateModule('history', { enableHistorySync: false }),
      },
      {
        name: '导入配置关闭历史同步',
        save: () =>
          configService.importConfig(JSON.stringify({ ...initial, enableHistorySync: false })),
      },
    ];

    it.each(changes)('「$name」时与整理标记只写入一次', async ({ save }) => {
      const saved = await save();
      expect(mockSetItem).toHaveBeenCalledTimes(1);
      expect(JSON.parse(mockSetItem.mock.calls[0][1])).toMatchObject({
        activeServerIndex: saved.activeServerIndex,
        enableHistorySync: saved.enableHistorySync,
        needsHistoryReorganize: true,
      });
      expect(saved.needsHistoryReorganize).toBe(true);
    });

    it.each(changes)('「$name」保存失败保留原配置和标记', async ({ save }) => {
      mockSetItem.mockRejectedValueOnce(new Error('disk full'));
      await expect(save()).rejects.toThrow('disk full');
      expect(await configService.getConfig()).toMatchObject(initial);
    });

    it.each([true, false])('活动账号不变时导入仍保留本机标记 %s', async (pending) => {
      await configStorage.updateConfig({ needsHistoryReorganize: pending });
      const imported = { ...initial, needsHistoryReorganize: !pending };
      const saved = await configService.importConfig(JSON.stringify(imported));
      expect(saved.needsHistoryReorganize).toBe(pending);
    });

    it('重选当前服务器、改密或编辑非活动服务器不会触发整理', async () => {
      await configService.setActiveServerById('a');
      await configService.updateServer(0, { password: 'new' });
      await configService.updateServer(1, { url: 'https://other.example' });
      expect((await configService.getConfig()).needsHistoryReorganize).toBe(false);
    });

    it('导入文件没有整理标记时仍保留本机待整理状态', async () => {
      await configStorage.updateConfig({ needsHistoryReorganize: true });
      const saved = await configService.importConfig(
        JSON.stringify({ servers: initial.servers, activeServerIndex: 0, enableHistorySync: true })
      );
      expect(saved.needsHistoryReorganize).toBe(true);
    });

    it('整理取消、普通模块写入和清除失败均保留标记，整理成功才清除', async () => {
      const config = await configService.setActiveServer(1);
      const cancelled = new AbortController();
      cancelled.abort();
      await configService.completeHistoryReorganization(cancelled.signal);
      await configService.completeHistoryReorganization();
      const stale = { ...config, needsHistoryReorganize: false };
      await configService.updateModule('history', stale);
      expect((await configService.getConfig()).needsHistoryReorganize).toBe(true);

      const signal = new AbortController().signal;
      mockSetItem.mockRejectedValueOnce(new Error('disk full'));
      await expect(configService.completeHistoryReorganization(signal)).rejects.toThrow(
        'disk full'
      );
      expect((await configService.getConfig()).needsHistoryReorganize).toBe(true);
      await configService.completeHistoryReorganization(signal);
      expect((await configService.getConfig()).needsHistoryReorganize).toBe(false);
    });

    it('恢复历史同步后允许跳过整理并清除标记', async () => {
      await configService.updateModule('history', { enableHistorySync: false });
      await configService.updateModule('history', { enableHistorySync: true });
      expect((await configService.getConfig()).needsHistoryReorganize).toBe(true);
      await configService.completeHistoryReorganization();
      expect((await configService.getConfig()).needsHistoryReorganize).toBe(false);
    });

    it('删除活动服务器后需要整理', async () => {
      const saved = await configService.deleteServer(0);
      expect(saved.needsHistoryReorganize).toBe(true);
    });
  });

  it('并发规则更新基于队列中的最新规则，不撤销另一条规则的编辑', async () => {
    mockGetItem.mockResolvedValue(null);
    mockSetItem.mockResolvedValue(undefined);
    await configStorage.initialize();
    const rule = {
      name: 'rule',
      enabled: true,
      targetServerId: 'server',
      networkTypes: [],
      ssids: [],
      ipRanges: [],
      matchMode: 'all' as const,
    };
    await configService.updateNetworkAutoSwitch({
      rules: [
        { ...rule, id: 'a' },
        { ...rule, id: 'b' },
      ],
    });
    await Promise.all(
      ['a', 'b'].map((id) =>
        configService.updateNetworkAutoSwitch((current) => ({
          rules: current.rules.map((item) => (item.id === id ? { ...item, enabled: false } : item)),
        }))
      )
    );
    expect(
      (await configStorage.getConfig()).networkAutoSwitch.rules.map((rule) => rule.enabled)
    ).toEqual([false, false]);
  });

  it('删除服务器与自动切服规则编辑共用队列，保留其他服务器的新规则', async () => {
    await configService.importConfig(
      JSON.stringify({
        servers: [
          { id: 'a', type: 'webdav', url: 'https://a.example' },
          { id: 'b', type: 'webdav', url: 'https://b.example' },
        ],
        activeServerIndex: 0,
      })
    );
    const rule = {
      name: 'Wi-Fi',
      enabled: true,
      networkTypes: [],
      ssids: [],
      ipRanges: [],
      matchMode: 'all' as const,
    };
    await Promise.all([
      configService.updateNetworkAutoSwitch({
        rules: [
          { ...rule, id: 'first', targetServerId: 'a' },
          { ...rule, id: 'second', targetServerId: 'b' },
        ],
      }),
      configService.deleteServer(0),
    ]);
    const saved = await configStorage.getConfig();
    expect(saved.networkAutoSwitch.rules.map((entry) => entry.id)).toEqual(['second']);
  });

  describe('updateConfig', () => {
    it('首笔保存失败不会污染并发的后续更新，读者只看到已提交配置', async () => {
      mockGetItem.mockResolvedValue(JSON.stringify(DEFAULT_APP_CONFIG));
      mockSetItem.mockResolvedValue(undefined);
      await configStorage.initialize();
      mockSetItem.mockClear();
      let rejectFirst!: (error: Error) => void;
      let started!: () => void;
      const writing = new Promise<void>((resolve) => {
        started = resolve;
      });
      mockSetItem.mockImplementationOnce(() => {
        started();
        return new Promise<void>((_resolve, reject) => {
          rejectFirst = reject;
        });
      });
      const logError = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const first = configStorage.updateConfig({ debugColdStartToast: true });
        const firstResult = first.catch((error: Error) => error);
        await writing;
        const second = configStorage.updateConfig({ syncInterval: 10000 });
        const whileWriting = await configStorage.getConfig();
        const error = new Error('disk full');
        rejectFirst(error);
        expect(await firstResult).toBe(error);
        await second;
        const committed = await configStorage.getConfig();
        expect(whileWriting.debugColdStartToast).toBe(false);
        expect(committed.debugColdStartToast).toBe(false);
        expect(committed.syncInterval).toBe(10000);
        expect(JSON.parse(mockSetItem.mock.calls[1][1])).toEqual(committed);
      } finally {
        logError.mockRestore();
      }
    });

    it('并发成功更新保留各字段，后续失败也不撤销已提交字段', async () => {
      mockGetItem.mockResolvedValue(JSON.stringify(DEFAULT_APP_CONFIG));
      mockSetItem.mockResolvedValue(undefined);
      await configStorage.initialize();
      await Promise.all([
        configStorage.updateConfig({ debugColdStartToast: true }),
        configStorage.updateConfig({ syncInterval: 10000 }),
      ]);
      const committed = await configStorage.getConfig();
      expect(committed.debugColdStartToast).toBe(true);
      expect(committed.syncInterval).toBe(10000);
      const logError = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        mockSetItem.mockRejectedValueOnce(new Error('disk full'));
        await expect(configStorage.updateConfig({ debugColdStartToast: false })).rejects.toThrow(
          'disk full'
        );
        expect(await configStorage.getConfig()).toEqual(committed);
        await configStorage.updateConfig({ syncInterval: 20000 });
        expect((await configStorage.getConfig()).syncInterval).toBe(20000);
      } finally {
        logError.mockRestore();
      }
    });

    it('保存冷启动开关失败时拒绝更新且不保留未保存的缓存', async () => {
      mockGetItem.mockResolvedValue(JSON.stringify(DEFAULT_APP_CONFIG));
      mockSetItem.mockResolvedValue(undefined);
      await configStorage.initialize();
      const error = new Error('disk full');
      mockSetItem.mockRejectedValueOnce(error);
      await expect(configStorage.updateConfig({ debugColdStartToast: true })).rejects.toBe(error);
      expect((await configStorage.getConfig()).debugColdStartToast).toBe(false);
    });

    it('should update config and save', async () => {
      mockGetItem.mockResolvedValue(JSON.stringify(DEFAULT_APP_CONFIG));
      mockSetItem.mockResolvedValue(undefined);

      await configStorage.updateConfig({ syncInterval: 10000 });

      expect(mockSetItem).toHaveBeenCalled();
    });
  });

  describe('resetConfig', () => {
    it('should reset to default config', async () => {
      mockGetItem.mockResolvedValue(JSON.stringify(DEFAULT_APP_CONFIG));
      mockSetItem.mockResolvedValue(undefined);

      await configStorage.resetConfig();

      expect(mockSetItem).toHaveBeenCalledWith(
        STORAGE_KEYS.CONFIG,
        JSON.stringify(DEFAULT_APP_CONFIG)
      );
    });
  });

  describe('importConfig', () => {
    beforeEach(async () => {
      mockGetItem.mockResolvedValue(JSON.stringify(DEFAULT_APP_CONFIG));
      mockSetItem.mockResolvedValue(undefined);
      await configStorage.initialize();
    });

    it('should preserve missing auto-switch references and clear the active server', async () => {
      const imported: AppConfig = {
        ...DEFAULT_APP_CONFIG,
        servers: [{ id: 'home', type: 'syncclipboard', url: 'https://home.example.com' }],
        activeServerIndex: 0,
        networkAutoSwitch: {
          enabled: true,
          notificationMode: 'none',
          noMatchAction: 'defaultServer',
          defaultServerId: 'missing-default',
          rules: [
            {
              id: 'missing-rule',
              name: 'Missing target',
              enabled: true,
              targetServerId: 'missing-target',
              networkTypes: ['wifi'],
              ssids: [],
              ipRanges: [],
              matchMode: 'all',
            },
          ],
        },
      };

      await configService.importConfig(JSON.stringify(imported));

      const result = await configStorage.getConfig();
      expect(result.activeServerIndex).toBe(-1);
      expect(result.networkAutoSwitch.defaultServerId).toBe('missing-default');
      expect(result.networkAutoSwitch.rules[0].targetServerId).toBe('missing-target');
    });
  });

  describe('Server Management', () => {
    beforeEach(async () => {
      const mockConfig: AppConfig = {
        ...DEFAULT_APP_CONFIG,
        servers: [{ type: 'syncclipboard', url: 'https://server1.com' }],
        activeServerIndex: 0,
      };
      mockGetItem.mockResolvedValue(JSON.stringify(mockConfig));
      await configStorage.initialize();
    });

    describe('getServers', () => {
      it('should return all servers', async () => {
        const servers = await configService.getServers();

        expect(servers).toHaveLength(1);
        expect(servers[0].url).toBe('https://server1.com');
      });

      it('should return a copy of servers array', async () => {
        const servers = await configService.getServers();
        servers.push({ type: 'webdav', url: 'https://server2.com' });

        const servers2 = await configService.getServers();
        expect(servers2).toHaveLength(1);
      });
    });

    describe('getActiveServer', () => {
      it('should return active server', async () => {
        const server = await configService.getActiveServer();

        expect(server).not.toBeNull();
        expect(server?.url).toBe('https://server1.com');
      });

      it('should return null if no active server', async () => {
        mockGetItem.mockResolvedValue(
          JSON.stringify({ ...DEFAULT_APP_CONFIG, servers: [], activeServerIndex: -1 })
        );
        const privateProps = getPrivate(configStorage);
        privateProps.initialized = false;
        await configStorage.initialize();

        const server = await configService.getActiveServer();

        expect(server).toBeNull();
      });
    });

    describe('addServer', () => {
      it('should append the server with a stable ID', async () => {
        const newServer: ServerConfig = { type: 'syncclipboard', url: 'https://server2.com' };
        mockSetItem.mockResolvedValue(undefined);

        const saved = await configService.addServer(newServer);

        expect(saved.servers[1]).toMatchObject(newServer);
        expect((await configService.getServers())[1].id).toMatch(/^server_/);
      });

      it('should auto-activate first server', async () => {
        const newServer: ServerConfig = { type: 'syncclipboard', url: 'https://server2.com' };
        mockGetItem.mockResolvedValue(
          JSON.stringify({ ...DEFAULT_APP_CONFIG, servers: [], activeServerIndex: -1 })
        );
        const privateProps = getPrivate(configStorage);
        privateProps.initialized = false;
        await configStorage.initialize();
        mockSetItem.mockResolvedValue(undefined);

        await configService.addServer(newServer);

        const server = await configService.getActiveServer();
        expect(server).not.toBeNull();
      });
    });

    describe('updateServer', () => {
      it('should update server at index', async () => {
        mockSetItem.mockResolvedValue(undefined);

        await configService.updateServer(0, { url: 'https://updated.com' });

        const servers = await configService.getServers();
        expect(servers[0].url).toBe('https://updated.com');
      });

      it('should throw error for invalid index', async () => {
        await expect(configService.updateServer(99, { url: 'https://test.com' })).rejects.toThrow(
          'Invalid server index'
        );
      });

      it('should keep immutable server id while editing', async () => {
        const before = (await configService.getServers())[0].id;
        await configService.updateServer(0, { id: 'replaced', name: 'Updated' });
        expect((await configService.getServers())[0].id).toBe(before);
      });
    });

    describe('deleteServer', () => {
      it('should delete server at index', async () => {
        mockSetItem.mockResolvedValue(undefined);

        await configService.deleteServer(0);

        const servers = await configService.getServers();
        expect(servers).toHaveLength(0);
      });

      it('should adjust active index when deleting active server', async () => {
        mockSetItem.mockResolvedValue(undefined);

        await configService.deleteServer(0);

        const config = await configStorage.getConfig();
        expect(config.activeServerIndex).toBe(-1);
      });

      it('should throw error for invalid index', async () => {
        await expect(configService.deleteServer(99)).rejects.toThrow('Invalid server index');
      });

      it('should remove associated rules and repair default action', async () => {
        const serverId = (await configService.getServers())[0].id!;
        await configStorage.updateConfig({
          networkAutoSwitch: {
            enabled: true,
            notificationMode: 'system',
            noMatchAction: 'defaultServer',
            defaultServerId: serverId,
            rules: [
              {
                id: 'rule-1',
                name: 'Home',
                enabled: true,
                targetServerId: serverId,
                networkTypes: ['wifi'],
                ssids: [],
                ipRanges: [],
                matchMode: 'all',
              },
            ],
          },
        });

        await configService.deleteServer(0);
        const result = await configStorage.getConfig();
        expect(result.networkAutoSwitch.rules).toEqual([]);
        expect(result.networkAutoSwitch.defaultServerId).toBeUndefined();
        expect(result.networkAutoSwitch.noMatchAction).toBe('none');
      });
    });

    describe('setActiveServer', () => {
      it('should set active server index', async () => {
        mockGetItem.mockResolvedValue(
          JSON.stringify({
            ...DEFAULT_APP_CONFIG,
            servers: [
              { type: 'syncclipboard', url: 'https://server1.com' },
              { type: 'webdav', url: 'https://server2.com' },
            ],
            activeServerIndex: 0,
          })
        );
        const privateProps = getPrivate(configStorage);
        privateProps.initialized = false;
        await configStorage.initialize();
        mockSetItem.mockResolvedValue(undefined);

        await configService.setActiveServer(1);

        const config = await configStorage.getConfig();
        expect(config.activeServerIndex).toBe(1);
      });
    });
  });
});

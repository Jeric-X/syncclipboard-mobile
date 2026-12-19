/**
 * Settings Store
 * 设置状态管理 - 使用 Zustand
 */

import { create } from 'zustand';
import * as ForegroundService from 'foreground-service';
import { AppConfig } from '../types/storage';
import { ServerConfig } from '../types/api';
import { ConflictResolution } from '../types/sync';
import { configService } from '../services/ConfigService';
import {
  backgroundRuntimeState,
  updateBackgroundTaskPause,
} from '../services/BackgroundRuntimeState';
import type { NetworkAutoSwitchUpdate, NetworkAutoSwitchRule } from '../types/networkAutoSwitch';
import { createStableId } from '../utils/id';
import { normalizeNetworkRule, validateNetworkRule } from '../utils/networkAutoSwitch';
import { networkAutoSwitchService } from '../services/NetworkAutoSwitchService';
import { ConfigModule, ConfigModuleUpdates, pickModuleUpdates } from '../types/configModules';

/**
 * 设置状态接口
 */
interface SettingsState {
  // 状态
  /** 应用配置 */
  config: AppConfig | null;

  /** 是否已加载 */
  isLoaded: boolean;

  /** 是否正在保存 */
  isSaving: boolean;

  /** 错误信息 */
  error: string | null;

  // 动作
  /** 加载配置 */
  loadConfig: () => Promise<void>;

  /** 更新配置 */
  updateModule: <K extends ConfigModule>(
    module: K,
    updates: ConfigModuleUpdates<K>
  ) => Promise<void>;

  /** 重置配置 */
  resetConfig: () => Promise<void>;

  // 服务器管理
  /** 获取服务器列表 */
  getServers: () => ServerConfig[];

  /** 获取当前服务器 */
  getActiveServer: () => ServerConfig | null;

  /** 添加服务器 */
  addServer: (server: ServerConfig) => Promise<void>;

  /** 更新服务器 */
  updateServer: (index: number, updates: Partial<ServerConfig>) => Promise<void>;

  /** 删除服务器 */
  deleteServer: (index: number) => Promise<void>;

  /** 设置激活服务器 */
  setActiveServer: (index: number) => Promise<void>;

  /** 更新网络自动切换全局配置。 */
  updateNetworkAutoSwitch: (updates: NetworkAutoSwitchUpdate) => Promise<void>;

  /** 新增或替换规则，返回保存后的规则 ID。 */
  saveNetworkAutoSwitchRule: (rule: NetworkAutoSwitchRule) => Promise<string>;

  deleteNetworkAutoSwitchRule: (ruleId: string) => Promise<void>;

  moveNetworkAutoSwitchRule: (ruleId: string, direction: -1 | 1) => Promise<void>;

  // 主题设置
  /** 获取主题 */
  getTheme: () => 'light' | 'dark' | 'auto';

  /** 设置主题 */
  setTheme: (theme: 'light' | 'dark' | 'auto') => Promise<void>;

  // 同步设置
  /** 设置同步间隔 */
  setSyncInterval: (interval: number) => Promise<void>;

  /** 设置冲突解决策略 */
  setConflictResolution: (strategy: string) => Promise<void>;

  /** 设置大文件同步 */
  setLargeFileSync: (enabled: boolean, threshold?: number) => Promise<void>;

  // 通知设置
  /** 设置通知 */
  setNotifications: (enabled: boolean) => Promise<void>;

  /** 设置后台同步 */
  setSyncInBackground: (enabled: boolean) => Promise<void>;

  /** 设置启动时同步 */
  setSyncOnStartup: (enabled: boolean) => Promise<void>;

  /** 设置自动同步 */
  setAutoSync: (enabled: boolean) => Promise<void>;

  /** 设置自动下载最大文件大小（字节） */
  setAutoDownloadMaxSize: (sizeInBytes: number) => Promise<void>;

  /** 设置自动检查更新 */
  setAutoCheckUpdate: (enabled: boolean) => Promise<void>;

  /** 设置上次检查更新日期 */
  setLastUpdateCheckDate: (date: string) => Promise<void>;

  /** 设置是否更新到测试版 */
  setUpdateToBeta: (enabled: boolean) => Promise<void>;

  /** 设置更新通道 */
  setUpdateChannel: (channel: 'github' | 'gitee') => Promise<void>;

  /** 设置是否启用历史记录同步 */
  setEnableHistorySync: (enabled: boolean) => Promise<void>;

  /** 设置日志等级 */
  setLogLevel: (level: 'debug' | 'info' | 'warn' | 'error') => Promise<void>;

  /** 设置远程轮询间隔（毫秒） */
  setRemotePollingInterval: (interval: number) => Promise<void>;

  /** 设置本地轮询间隔（毫秒） */
  setLocalPollingInterval: (interval: number) => Promise<void>;

  /** 设置后台任务总开关 */
  setEnableBackgroundTasks: (enabled: boolean) => Promise<void>;

  /** 是否被临时停止（恢复时同步清理原生暂停标记） */
  isTempDisabledBackgroundTasks: boolean;

  /** 临时禁用/恢复后台任务（不修改持久化配置） */
  setTempDisabledBackgroundTasks: (disabled: boolean) => void;

  /** 设置后台下载远程 */
  setEnableBackgroundDownload: (enabled: boolean) => Promise<void>;

  /** 设置后台上传本地 */
  setEnableBackgroundUpload: (enabled: boolean) => Promise<void>;

  /** 设置悬浮窗获取剪贴板 */
  setEnableClipboardOverlay: (enabled: boolean) => Promise<void>;

  /** 设置 Shizuku 获取剪贴板 */
  setEnableShizukuClipboard: (enabled: boolean) => Promise<void>;

  /** 设置自动上传短信验证码 */
  setEnableSmsForwarding: (enabled: boolean) => Promise<void>;

  /** 设置自动保存同步文件 */
  setAutoSaveSyncFile: (enabled: boolean) => Promise<void>;

  /** 设置同步文件保存路径 */
  setSyncFileSavePath: (path: string) => Promise<void>;

  // 导入/导出
  /** 导出配置 */
  exportConfig: () => Promise<string>;

  /** 导入配置 */
  importConfig: (json: string) => Promise<void>;

  /** 清除错误 */
  clearError: () => void;
}

/**
 * 初始状态
 */
const initialState = {
  config: null,
  isLoaded: false,
  isSaving: false,
  error: null,
  isTempDisabledBackgroundTasks: false,
};

/**
 * 创建设置 Store
 */
export const useSettingsStore = create<SettingsState>((set, get) => ({
  ...initialState,

  loadConfig: async () => {
    try {
      const config = await configService.getConfig();
      syncTileRecoveryPreference(config);
      set({ config, isLoaded: true, error: null });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to load config';
      set({ error: errorMessage, isLoaded: false });
    }
  },

  updateModule: async (module, updates) => {
    const patch = pickModuleUpdates(module, updates);
    set((state) => ({
      config: state.config ? { ...state.config, ...patch } : null,
      isSaving: true,
      error: null,
    }));

    try {
      const config = await configService.updateModule(module, updates);
      set({ config, isSaving: false });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to update config';
      set({ error: errorMessage, isSaving: false });
    }
  },

  resetConfig: async () => {
    set({ isSaving: true, error: null });

    try {
      const config = await configService.resetConfig();
      set({ config, isSaving: false });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to reset config';
      set({ error: errorMessage, isSaving: false });
    }
  },

  getServers: () => {
    const { config } = get();
    return config?.servers || [];
  },

  getActiveServer: () => {
    const { config } = get();
    if (!config || config.activeServerIndex < 0) {
      return null;
    }
    return config.servers[config.activeServerIndex] || null;
  },

  addServer: async (server: ServerConfig) => {
    set({ isSaving: true, error: null });

    try {
      const config = await configService.addServer(server);
      set({ config, isSaving: false });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to add server';
      set({ error: errorMessage, isSaving: false });
    }
  },

  updateServer: async (index: number, updates: Partial<ServerConfig>) => {
    set({ isSaving: true, error: null });

    try {
      const config = await configService.updateServer(index, updates);
      set({ config, isSaving: false });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to update server';
      set({ error: errorMessage, isSaving: false });
    }
  },

  deleteServer: async (index: number) => {
    set({ isSaving: true, error: null });

    try {
      const config = await configService.deleteServer(index);
      set({ config, isSaving: false });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to delete server';
      set({ error: errorMessage, isSaving: false });
    }
  },

  setActiveServer: async (index: number) => {
    set({ isSaving: true, error: null });

    try {
      if (get().config?.networkAutoSwitch.enabled) {
        networkAutoSwitchService.beginManualOverride();
      }
      const config = await configService.setActiveServer(index);
      set({ config, isSaving: false });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to set active server';
      set({ error: errorMessage, isSaving: false });
      throw error;
    }
  },

  updateNetworkAutoSwitch: async (updates: NetworkAutoSwitchUpdate) => {
    const config = get().config;
    if (!config) throw new Error('Config not loaded');
    set({ isSaving: true, error: null });
    try {
      const updated = await configService.updateNetworkAutoSwitch(updates);
      set({ config: updated, isSaving: false });
    } catch (error) {
      set({
        error: error instanceof Error ? error.message : 'Failed to update config',
        isSaving: false,
      });
    }
  },

  saveNetworkAutoSwitchRule: async (input: NetworkAutoSwitchRule) => {
    const config = get().config;
    if (!config) throw new Error('Config not loaded');
    const id = input.id?.trim() || createStableId('rule');
    const normalized = normalizeNetworkRule({ ...input, id });
    validateNetworkRule(
      normalized,
      new Set(
        config.servers
          .map((server) => server.id)
          .filter((serverId): serverId is string => typeof serverId === 'string')
      )
    );
    await get().updateNetworkAutoSwitch((current) => {
      const rules = [...current.rules];
      const index = rules.findIndex((rule) => rule.id === id);
      if (index >= 0) rules[index] = normalized;
      else rules.push(normalized);
      return { rules };
    });
    return id;
  },

  deleteNetworkAutoSwitchRule: async (ruleId: string) => {
    const config = get().config;
    if (!config) throw new Error('Config not loaded');
    await get().updateNetworkAutoSwitch((current) => ({
      rules: current.rules.filter((rule) => rule.id !== ruleId),
    }));
  },

  moveNetworkAutoSwitchRule: async (ruleId: string, direction: -1 | 1) => {
    const config = get().config;
    if (!config) throw new Error('Config not loaded');
    await get().updateNetworkAutoSwitch((current) => {
      const rules = [...current.rules];
      const index = rules.findIndex((rule) => rule.id === ruleId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= rules.length) return {};
      [rules[index], rules[target]] = [rules[target], rules[index]];
      return { rules };
    });
  },

  getTheme: () => {
    const { config } = get();
    return config?.theme || 'auto';
  },

  setTheme: async (theme: 'light' | 'dark' | 'auto') => {
    await get().updateModule('appearance', { theme });
  },

  setSyncInterval: async (interval: number) => {
    await get().updateModule('sync', { syncInterval: interval });
  },

  setConflictResolution: async (strategy: string) => {
    await get().updateModule('sync', { conflictResolution: strategy as ConflictResolution });
  },

  setLargeFileSync: async (enabled: boolean, threshold?: number) => {
    const updates: Partial<AppConfig> = { syncLargeFiles: enabled };
    if (threshold !== undefined) {
      updates.largeFileThreshold = threshold;
    }
    await get().updateModule('sync', updates);
  },

  setNotifications: async (enabled: boolean) => {
    await get().updateModule('notifications', { enableNotifications: enabled });
  },

  setSyncInBackground: async (enabled: boolean) => {
    await get().updateModule('sync', { syncInBackground: enabled });
  },

  setSyncOnStartup: async (enabled: boolean) => {
    await get().updateModule('sync', { syncOnStartup: enabled });
  },

  setAutoSync: async (enabled: boolean) => {
    await get().updateModule('sync', { autoSync: enabled });
  },

  setAutoDownloadMaxSize: async (sizeInBytes: number) => {
    await get().updateModule('sync', { autoDownloadMaxSize: sizeInBytes });
  },

  setAutoCheckUpdate: async (enabled: boolean) => {
    await get().updateModule('updates', { autoCheckUpdate: enabled });
  },

  setLastUpdateCheckDate: async (date: string) => {
    await get().updateModule('updates', { lastUpdateCheckDate: date });
  },

  setUpdateToBeta: async (enabled: boolean) => {
    await get().updateModule('updates', { updateToBeta: enabled });
  },

  setUpdateChannel: async (channel: 'github' | 'gitee') => {
    await get().updateModule('updates', { updateChannel: channel });
  },

  setEnableHistorySync: async (enabled: boolean) => {
    set({ isSaving: true, error: null });
    try {
      const config = await configService.updateModule('history', { enableHistorySync: enabled });
      set({ config, isSaving: false });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to update history sync';
      set({ error: errorMessage, isSaving: false });
      throw error;
    }
  },

  setLogLevel: async (level: 'debug' | 'info' | 'warn' | 'error') => {
    await get().updateModule('debug', { logLevel: level });
  },

  setRemotePollingInterval: async (interval: number) => {
    await get().updateModule('sync', { remotePollingInterval: interval });
  },

  setLocalPollingInterval: async (interval: number) => {
    await get().updateModule('sync', { localPollingInterval: interval });
  },

  setEnableBackgroundTasks: async (enabled: boolean) => {
    if (enabled) {
      // 用户主动开启时清除临时停止标志
      get().setTempDisabledBackgroundTasks(false);
    }
    await get().updateModule('background', { enableBackgroundTasks: enabled });
  },

  setTempDisabledBackgroundTasks: (disabled: boolean) => {
    updateBackgroundTaskPause(disabled, {
      getStopReason: ForegroundService.getStopReason,
      clearStopReason: ForegroundService.clearStopReason,
      setTempDisabled: (value) => backgroundRuntimeState.setTempDisabled(value),
    });
    set({ isTempDisabledBackgroundTasks: disabled });
  },

  setEnableBackgroundDownload: async (enabled: boolean) => {
    await get().updateModule('background', { enableBackgroundDownload: enabled });
  },

  setEnableBackgroundUpload: async (enabled: boolean) => {
    await get().updateModule('background', { enableBackgroundUpload: enabled });
  },

  setEnableClipboardOverlay: async (enabled: boolean) => {
    await get().updateModule('clipboard', { enableClipboardOverlay: enabled });
  },

  setEnableShizukuClipboard: async (enabled: boolean) => {
    await get().updateModule('clipboard', { enableShizukuClipboard: enabled });
  },

  setEnableSmsForwarding: async (enabled: boolean) => {
    await get().updateModule('clipboard', { enableSmsForwarding: enabled });
  },

  setAutoSaveSyncFile: async (enabled: boolean) => {
    await get().updateModule('storage', { autoSaveSyncFile: enabled });
  },

  setSyncFileSavePath: async (path: string) => {
    await get().updateModule('storage', { syncFileSavePath: path });
  },

  exportConfig: async () => {
    try {
      return await configService.exportConfig();
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to export config';
      set({ error: errorMessage });
      throw error;
    }
  },

  importConfig: async (json: string) => {
    set({ isSaving: true, error: null });

    try {
      const config = await configService.importConfig(json);
      set({ config, isSaving: false });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to import config';
      set({ error: errorMessage, isSaving: false });
      throw error;
    }
  },

  clearError: () => {
    set({ error: null });
  },
}));

/**
 * 订阅 backgroundRuntimeState 变化，将临时禁用状态同步到 settingsStore。
 *
 * backgroundRuntimeState 是真正的写入源头（由 BackgroundServiceManager 的
 * ForegroundService.addTempStopListener 驱动），settingsStore 只作镜像以驱动 UI。
 * 模块加载时立即注册，生命周期与应用相同，无需取消订阅。
 */
backgroundRuntimeState.subscribe(() => {
  useSettingsStore.setState({
    isTempDisabledBackgroundTasks: backgroundRuntimeState.isTempDisabled(),
  });
});

/** 原生磁贴冷启动前即可读取许可；只同步已加载/保存的配置，不使用 UI 乐观状态。 */
function syncTileRecoveryPreference(config: AppConfig): void {
  try {
    ForegroundService.setTileRecoveryEnabled(
      config.enableBackgroundTasks && config.enableTileRecovery === true
    );
  } catch (error) {
    console.error('[SettingsStore] Failed to sync Quick Settings recovery preference:', error);
  }
}

// 自动切换等 service 层写入也必须及时驱动设置页和首页刷新。
configService.subscribe((config) => {
  syncTileRecoveryPreference(config);
  useSettingsStore.setState({ config, isLoaded: true });
});

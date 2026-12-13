/**
 * ConfigService
 * 配置服务中间层——settingsStore 和 service 层的桥梁。
 *
 * 职责：
 * - 封装 configStorage 的所有读写操作
 * - 提供发布订阅机制，让 service 层订阅配置变化
 * - 变更方法返回最新 AppConfig，避免调用方二次读取
 */

import { configStorage } from '../storage/ConfigStorage';
import { DEFAULT_APP_CONFIG, type AppConfig } from '../types/storage';
import { isHistorySyncEnabled } from '../utils/config';
import { migrateAppConfig } from '../utils/configMigration';
import { createStableId } from '../utils/id';
import type { ServerConfig } from '../types/api';

import {
  CONFIG_MODULE_FIELDS,
  pickModuleUpdates,
  type ConfigModule,
  type ConfigModuleUpdates,
} from '../types/configModules';
import type { NetworkAutoSwitchUpdate } from '../types/networkAutoSwitch';

type ConfigChangeListener = (config: AppConfig, previous?: AppConfig) => void;

type ModuleConfig<K extends ConfigModule> = Pick<
  AppConfig,
  (typeof CONFIG_MODULE_FIELDS)[K][number]
>;

function moduleConfig<K extends ConfigModule>(module: K, config: AppConfig): ModuleConfig<K> {
  return Object.fromEntries(
    CONFIG_MODULE_FIELDS[module].map((key) => [key, config[key]])
  ) as ModuleConfig<K>;
}

// 两个标记都属于本机历史，不能从导入文件继承。改密不改变历史所属账号。
function historyFlags(previous: AppConfig, next: AppConfig) {
  const oldServer = previous.servers[previous.activeServerIndex];
  const server = next.servers[next.activeServerIndex];
  const accountFields = ['id', 'type', 'url', 'username'] as const;
  const changed = accountFields.some((key) => server?.[key] !== oldServer?.[key]);
  // 整理可能移除仅远端可用的记录，再次开启同步时必须忽略旧游标。
  const disabled = previous.enableHistorySync && !next.enableHistorySync;
  const invalidateHistory = changed || disabled;
  return {
    needsHistoryReorganize: invalidateHistory || previous.needsHistoryReorganize,
    needsHistoryFullSync:
      server?.type === 'syncclipboard'
        ? invalidateHistory || previous.needsHistoryFullSync
        : undefined,
  };
}

function parseImportedConfig(json: string): AppConfig {
  try {
    const config = JSON.parse(json) as AppConfig;

    // 验证必需字段
    if (!config.servers || !Array.isArray(config.servers)) {
      throw new Error('Invalid config: missing servers array');
    }

    const importedIds = config.servers
      .map((server) => server.id?.trim())
      .filter((id): id is string => !!id);
    if (new Set(importedIds).size !== importedIds.length) {
      throw new Error('Invalid config: duplicate server ids');
    }

    const migrated = migrateAppConfig(config, DEFAULT_APP_CONFIG);
    const validIds = new Set(
      migrated.servers
        .map((server) => server.id)
        .filter((id): id is string => typeof id === 'string')
    );
    const autoSwitch = migrated.networkAutoSwitch;
    const hasMissingRuleTarget = autoSwitch.rules.some(
      (rule) => !validIds.has(rule.targetServerId)
    );
    const hasMissingDefaultServer = () =>
      autoSwitch.defaultServerId !== undefined && !validIds.has(autoSwitch.defaultServerId);
    if (hasMissingRuleTarget || hasMissingDefaultServer()) {
      // 保留失效引用供 UI 提示和修复，但不继承可能错误的当前服务器选择。
      migrated.activeServerIndex = -1;
    }

    return migrated;
  } catch (error) {
    console.error('[ConfigService] Failed to import config:', error);
    throw new Error('Invalid config JSON');
  }
}

class ConfigServiceClass {
  private _listeners = new Set<ConfigChangeListener>();
  private serverChangeListeners = new Set<() => void>();
  private pendingWrite: Promise<unknown> = Promise.resolve();

  // ─── 发布订阅 ────────────────────────────────────────────────

  /** 订阅配置变化，返回取消订阅函数 */
  subscribe(listener: ConfigChangeListener): () => void {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  /** 只在模块字段提交变化后通知，回调仅接收该模块的配置。 */
  subscribeModule<K extends ConfigModule>(
    module: K,
    listener: (config: ModuleConfig<K>) => void
  ): () => void {
    return this.subscribe((current, previous) => {
      if (
        previous &&
        CONFIG_MODULE_FIELDS[module].every((key) => Object.is(current[key], previous[key]))
      ) {
        return;
      }
      listener(moduleConfig(module, current));
    });
  }

  /** 当前选中的服务器 ID 变化时通知订阅者。 */
  subscribeActiveServerChange(listener: () => void): () => void {
    this.serverChangeListeners.add(listener);
    return () => this.serverChangeListeners.delete(listener);
  }

  /** 将读取、写入和通知作为一次操作排队，确保连续切服不会跳过中间的服务器。 */
  private write(save: (previous: AppConfig) => Promise<unknown>): Promise<AppConfig> {
    const operation = this.pendingWrite.then(async () => {
      const previous = await configStorage.getConfig();
      await save(previous);
      const current = await configStorage.getConfig();
      const previousId = previous.servers[previous.activeServerIndex]?.id;
      if (previousId !== current.servers[current.activeServerIndex]?.id) {
        for (const listener of this.serverChangeListeners) {
          try {
            listener();
          } catch (error) {
            console.error('[ConfigService] Active server listener failed:', error);
          }
        }
      }
      this._listeners.forEach((listener) => listener(current, previous));
      return current;
    });
    this.pendingWrite = operation.catch(() => {});
    return operation;
  }

  // ─── 读取 ────────────────────────────────────────────────────

  /** 等待已请求的写入完成通知后，读取对业务可见的配置。 */
  async getConfig(): Promise<AppConfig> {
    await this.pendingWrite;
    return configStorage.getConfig();
  }

  /** 读取指定模块已提交的配置。 */
  async getModule<K extends ConfigModule>(module: K): Promise<ModuleConfig<K>> {
    return moduleConfig(module, await this.getConfig());
  }

  /**
   * 获取所有服务器配置
   */
  public async getServers(): Promise<ServerConfig[]> {
    const config = await this.getConfig();
    return [...config.servers];
  }

  /**
   * 获取当前激活的服务器配置
   */
  public async getActiveServer(): Promise<ServerConfig | null> {
    const config = await this.getConfig();
    if (config.activeServerIndex >= 0 && config.activeServerIndex < config.servers.length) {
      return { ...config.servers[config.activeServerIndex] };
    }
    return null;
  }

  // ─── 写入（均返回最新 AppConfig 并通知订阅者）────────────────

  /** 更新配置字段 */
  async updateModule<K extends ConfigModule>(
    module: K,
    updates: ConfigModuleUpdates<K>
  ): Promise<AppConfig> {
    if (module === 'history') {
      return this.writeWithHistoryFlags(() => pickModuleUpdates(module, updates));
    }
    return this.write(() => configStorage.updateModule(module, updates));
  }

  /** 整理成功或恢复同步后清除标记，提交前再次确认未取消或仍可同步。 */
  async completeHistoryReorganization(signal?: AbortSignal): Promise<void> {
    await this.write(async (current) => {
      const completed = signal ? !signal.aborted : isHistorySyncEnabled(current);
      if (completed && current.needsHistoryReorganize) {
        await configStorage.updateConfig({ needsHistoryReorganize: false });
      }
    });
  }

  /** 与切服共用写入队列，旧同步只能清除其绑定仍有效时的标记。 */
  async completeHistoryFullSync(signal: AbortSignal): Promise<void> {
    await this.write(async () => {
      if (!signal.aborted) {
        await configStorage.updateConfig({ needsHistoryFullSync: false });
      }
    });
  }

  /** 网络自动切换只合并提交的子字段，不回写其他配置。 */
  async updateNetworkAutoSwitch(updates: NetworkAutoSwitchUpdate): Promise<AppConfig> {
    return this.write((config) => {
      const current = config.networkAutoSwitch;
      const patch = typeof updates === 'function' ? updates(current) : updates;
      return configStorage.updateConfig({ networkAutoSwitch: { ...current, ...patch } });
    });
  }

  /** 重置为默认配置 */
  async resetConfig(): Promise<AppConfig> {
    return this.write(() => configStorage.resetConfig());
  }

  /** 服务器或历史设置变更和本机历史标记在同一次配置提交中生效。 */
  private writeWithHistoryFlags(
    change: (current: AppConfig) => Partial<AppConfig>
  ): Promise<AppConfig> {
    return this.write((current) => {
      const updates = change(current);
      return configStorage.updateConfig({
        ...updates,
        ...historyFlags(current, { ...current, ...updates }),
      });
    });
  }

  // ─── 服务器管理 ──────────────────────────────────────────────

  /**
   * 添加服务器配置
   */
  async addServer(server: ServerConfig): Promise<AppConfig> {
    return this.writeWithHistoryFlags((config) => {
      const usedIds = new Set(config.servers.map((item) => item.id));
      const requestedId = server.id?.trim();
      const id = requestedId && !usedIds.has(requestedId) ? requestedId : createStableId('server');
      const servers = [...config.servers, { ...server, id }];
      return { servers, ...(servers.length === 1 ? { activeServerIndex: 0 } : {}) };
    });
  }

  /** 更新指定服务器，保留不可变的 ID；不回写其他模块。 */
  async updateServer(index: number, updates: Partial<ServerConfig>): Promise<AppConfig> {
    return this.writeWithHistoryFlags((config) => {
      if (index < 0 || index >= config.servers.length) {
        throw new Error(`Invalid server index: ${index}`);
      }
      const servers = [...config.servers];
      const current = servers[index];
      servers[index] = { ...current, ...updates, id: current.id };
      return { servers };
    });
  }

  /** 删除服务器并修复相关引用。 */
  async deleteServer(index: number): Promise<AppConfig> {
    return this.writeWithHistoryFlags((config) => {
      if (index < 0 || index >= config.servers.length) {
        throw new Error(`Invalid server index: ${index}`);
      }
      const servers = [...config.servers];
      const [deletedServer] = servers.splice(index, 1);
      let activeServerIndex = config.activeServerIndex;
      if (activeServerIndex === index) {
        activeServerIndex = servers.length > 0 ? 0 : -1;
      } else if (activeServerIndex > index) {
        activeServerIndex--;
      }
      const patch: Partial<AppConfig> = { servers, activeServerIndex };
      if (deletedServer.id) {
        const autoSwitch = config.networkAutoSwitch;
        const wasDefault = autoSwitch.defaultServerId === deletedServer.id;
        patch.networkAutoSwitch = {
          ...autoSwitch,
          rules: autoSwitch.rules.filter((rule) => rule.targetServerId !== deletedServer.id),
          defaultServerId: wasDefault ? undefined : autoSwitch.defaultServerId,
          noMatchAction: wasDefault ? 'none' : autoSwitch.noMatchAction,
        };
      }
      return patch;
    });
  }

  /** 仅更新当前服务器选择。 */
  async setActiveServer(index: number): Promise<AppConfig> {
    return this.writeWithHistoryFlags((config) => {
      if (index < -1 || index >= config.servers.length) {
        throw new Error(`Invalid server index: ${index}`);
      }
      return { activeServerIndex: index };
    });
  }

  /** 使用稳定 ID 设置当前服务器；null 表示不使用服务器。 */
  async setActiveServerById(serverId: string | null): Promise<AppConfig> {
    return this.writeWithHistoryFlags((config) => {
      const index =
        serverId === null ? -1 : config.servers.findIndex((server) => server.id === serverId);
      if (serverId !== null && index < 0) {
        throw new Error(`Invalid server id: ${serverId}`);
      }
      return { activeServerIndex: index };
    });
  }

  // ─── 导入/导出 ───────────────────────────────────────────────

  /** 导出配置为 JSON */
  async exportConfig(): Promise<string> {
    await this.pendingWrite;
    return configStorage.exportConfig();
  }

  /** 从 JSON 导入配置 */
  async importConfig(json: string): Promise<AppConfig> {
    return this.write((current) => {
      const imported = parseImportedConfig(json);
      return configStorage.replaceConfig({
        ...imported,
        ...historyFlags(current, imported),
      });
    });
  }
}

export const configService = new ConfigServiceClass();

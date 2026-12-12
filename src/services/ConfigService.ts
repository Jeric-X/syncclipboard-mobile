/**
 * ConfigService
 * 配置服务中间层——settingsStore 和 service 层的桥梁。
 *
 * 职责：
 * - 封装 configStorage 的所有读写操作
 * - 提供发布订阅机制，让 service 层订阅配置变化
 * - 变更方法返回最新 AppConfig，避免调用方二次读取
 */

import { configStorage, type PrepareConfig } from '../storage/ConfigStorage';
import type { AppConfig } from '../types/storage';
import type { ServerConfig } from '../types/api';

import {
  CONFIG_MODULE_FIELDS,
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

function prepareServerChange(previous: AppConfig, next: AppConfig): AppConfig {
  const server = next.servers[next.activeServerIndex];
  if (server?.type !== 'syncclipboard') {
    return { ...next, needsHistoryFullSync: undefined };
  }

  const oldServer = previous.servers[previous.activeServerIndex];
  const connectionFields = ['id', 'type', 'url', 'username', 'password'] as const;
  const changed = connectionFields.some((key) => server[key] !== oldServer?.[key]);
  // 同一连接沿用本机标记，导入配置中携带的标记不代表本机历史状态。
  return { ...next, needsHistoryFullSync: changed || previous.needsHistoryFullSync };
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
  private write(save: () => Promise<unknown>): Promise<AppConfig> {
    const operation = this.pendingWrite.then(async () => {
      const previous = await configStorage.getConfig();
      await save();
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

  /** 获取当前激活的服务器配置 */
  async getActiveServer(): Promise<ServerConfig | null> {
    await this.pendingWrite;
    return configStorage.getActiveServer();
  }

  // ─── 写入（均返回最新 AppConfig 并通知订阅者）────────────────

  /** 更新配置字段 */
  async updateModule<K extends ConfigModule>(
    module: K,
    updates: ConfigModuleUpdates<K>
  ): Promise<AppConfig> {
    return this.write(() => configStorage.updateModule(module, updates));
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
    return this.write(() => configStorage.updateNetworkAutoSwitch(updates));
  }

  /** 重置为默认配置 */
  async resetConfig(): Promise<AppConfig> {
    return this.write(() => configStorage.resetConfig());
  }

  // ─── 服务器管理 ──────────────────────────────────────────────

  /** 服务器变更和本机待全量状态在同一次配置提交中生效。 */
  private writeServerChange(
    save: (prepare: PrepareConfig) => Promise<unknown>
  ): Promise<AppConfig> {
    return this.write(() => save(prepareServerChange));
  }

  /** 添加服务器 */
  async addServer(server: ServerConfig): Promise<AppConfig> {
    return this.writeServerChange((prepare) => configStorage.addServer(server, prepare));
  }

  /** 更新服务器 */
  async updateServer(index: number, updates: Partial<ServerConfig>): Promise<AppConfig> {
    return this.writeServerChange((prepare) => configStorage.updateServer(index, updates, prepare));
  }

  /** 删除服务器 */
  async deleteServer(index: number): Promise<AppConfig> {
    return this.writeServerChange((prepare) => configStorage.deleteServer(index, prepare));
  }

  /** 设置激活的服务器 */
  async setActiveServer(index: number): Promise<AppConfig> {
    return this.writeServerChange((prepare) => configStorage.setActiveServer(index, prepare));
  }

  /** 使用稳定服务器 ID 切换，null 表示不使用服务器。 */
  async setActiveServerById(serverId: string | null): Promise<AppConfig> {
    return this.writeServerChange((prepare) =>
      configStorage.setActiveServerById(serverId, prepare)
    );
  }

  // ─── 导入/导出 ───────────────────────────────────────────────

  /** 导出配置为 JSON */
  async exportConfig(): Promise<string> {
    await this.pendingWrite;
    return configStorage.exportConfig();
  }

  /** 从 JSON 导入配置 */
  async importConfig(json: string): Promise<AppConfig> {
    return this.writeServerChange((prepare) => configStorage.importConfig(json, prepare));
  }
}

export const configService = new ConfigServiceClass();

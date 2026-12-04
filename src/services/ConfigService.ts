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
import type { AppConfig } from '../types/storage';
import type { ServerConfig } from '../types/api';

import type { ConfigModule, ConfigModuleUpdates } from '../types/configModules';
import type { NetworkAutoSwitchUpdate } from '../types/networkAutoSwitch';

type ConfigChangeListener = (config: AppConfig) => void;

class ConfigServiceClass {
  private _listeners = new Set<ConfigChangeListener>();
  private serverChangeListeners = new Set<() => void>();
  private activeServerController = new AbortController();
  private pendingWrite: Promise<unknown> = Promise.resolve();

  // ─── 发布订阅 ────────────────────────────────────────────────

  /** 订阅配置变化，返回取消订阅函数 */
  subscribe(listener: ConfigChangeListener): () => void {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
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
      const previousServer = previous.servers[previous.activeServerIndex];
      const currentServer = current.servers[current.activeServerIndex];
      if (JSON.stringify(previousServer) !== JSON.stringify(currentServer)) {
        const expired = this.activeServerController;
        this.activeServerController = new AbortController();
        expired.abort();
      }
      if (previousServer?.id !== currentServer?.id) {
        for (const listener of this.serverChangeListeners) {
          try {
            listener();
          } catch (error) {
            console.error('[ConfigService] Active server listener failed:', error);
          }
        }
      }
      this._listeners.forEach((listener) => listener(current));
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

  /** 获取当前激活的服务器配置 */
  async getActiveServer(): Promise<ServerConfig | null> {
    await this.pendingWrite;
    return configStorage.getActiveServer();
  }

  /** 返回活动服务器和本次选择的有效期。读取期间若切服，重新取得配对的快照。 */
  async getActiveServerBinding(): Promise<{ server: ServerConfig | null; signal: AbortSignal }> {
    let signal: AbortSignal;
    let server: ServerConfig | null;
    do {
      signal = this.activeServerController.signal;
      server = await this.getActiveServer();
    } while (signal.aborted);
    return { server, signal };
  }

  // ─── 写入（均返回最新 AppConfig 并通知订阅者）────────────────

  /** 更新配置字段 */
  async updateModule<K extends ConfigModule>(
    module: K,
    updates: ConfigModuleUpdates<K>
  ): Promise<AppConfig> {
    return this.write(() => configStorage.updateModule(module, updates));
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

  /** 添加服务器 */
  async addServer(server: ServerConfig): Promise<AppConfig> {
    return this.write(() => configStorage.addServer(server));
  }

  /** 更新服务器 */
  async updateServer(index: number, updates: Partial<ServerConfig>): Promise<AppConfig> {
    return this.write(() => configStorage.updateServer(index, updates));
  }

  /** 删除服务器 */
  async deleteServer(index: number): Promise<AppConfig> {
    return this.write(() => configStorage.deleteServer(index));
  }

  /** 设置激活的服务器 */
  async setActiveServer(index: number): Promise<AppConfig> {
    return this.write(() => configStorage.setActiveServer(index));
  }

  /** 使用稳定服务器 ID 切换，null 表示不使用服务器。 */
  async setActiveServerById(serverId: string | null): Promise<AppConfig> {
    return this.write(() => configStorage.setActiveServerById(serverId));
  }

  // ─── 导入/导出 ───────────────────────────────────────────────

  /** 导出配置为 JSON */
  async exportConfig(): Promise<string> {
    await this.pendingWrite;
    return configStorage.exportConfig();
  }

  /** 从 JSON 导入配置 */
  async importConfig(json: string): Promise<AppConfig> {
    return this.write(() => configStorage.importConfig(json));
  }
}

export const configService = new ConfigServiceClass();

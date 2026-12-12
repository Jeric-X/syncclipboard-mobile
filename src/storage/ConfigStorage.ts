/**
 * Config Storage Service
 * 配置存储服务 - 管理应用配置和服务器配置
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppConfig, DEFAULT_APP_CONFIG, STORAGE_KEYS } from '../types/storage';
import { migrateAppConfig } from '../utils/configMigration';
import { ConfigModule, ConfigModuleUpdates, pickModuleUpdates } from '../types/configModules';

function createDefaultConfig(): AppConfig {
  return migrateAppConfig(DEFAULT_APP_CONFIG, DEFAULT_APP_CONFIG);
}

/**
 * 配置存储服务
 */
export class ConfigStorage {
  private static instance: ConfigStorage | null = null;
  private config: AppConfig | null = null;
  private initialized = false;
  private initializing: Promise<void> | null = null;
  private updates: Promise<void> = Promise.resolve();

  private constructor() {}

  /**
   * 获取单例实例
   */
  public static getInstance(): ConfigStorage {
    if (!ConfigStorage.instance) {
      ConfigStorage.instance = new ConfigStorage();
    }
    return ConfigStorage.instance;
  }

  /**
   * 初始化配置存储
   */
  public async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }

    if (!this.initializing) {
      // UI、服务和冷启动 Toast 共用一次读取/迁移，避免并发生成不同的稳定 ID。
      this.initializing = this.loadConfig()
        .catch((error) => {
          console.error('[ConfigStorage] Failed to initialize:', error);
          this.config = createDefaultConfig();
        })
        .then(() => {
          this.initialized = true;
        })
        .finally(() => {
          this.initializing = null;
        });
    }
    await this.initializing;
  }

  /**
   * 加载配置
   */
  private async loadConfig(): Promise<void> {
    const configJson = await AsyncStorage.getItem(STORAGE_KEYS.CONFIG);

    if (configJson) {
      const savedConfig = JSON.parse(configJson);
      this.config = migrateAppConfig(savedConfig, DEFAULT_APP_CONFIG);
      // 迁移生成的稳定 ID 需要立即持久化，确保重启后引用不变化。
      try {
        await this.saveConfig();
      } catch (error) {
        // 已成功读取的配置仍可在本次会话中使用，持久化失败不应回退为默认配置。
        console.warn('[ConfigStorage] Failed to persist migrated config:', error);
      }
    } else {
      this.config = createDefaultConfig();
      await this.saveConfig();
    }
  }

  /**
   * 保存配置
   */
  private async saveConfig(config: AppConfig | null = this.config): Promise<void> {
    if (!config) {
      throw new Error('Config not initialized');
    }

    try {
      await AsyncStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(config));
    } catch (error) {
      console.error('[ConfigStorage] Failed to save config:', error);
      throw error;
    }
  }

  /**
   * 获取完整配置
   */
  public async getConfig(): Promise<AppConfig> {
    if (!this.initialized) {
      await this.initialize();
    }

    return { ...this.config! };
  }

  /**
   * 更新配置
   */
  public async updateConfig(updates: Partial<AppConfig>): Promise<void> {
    await this.writeConfig((current) => ({ ...current, ...updates }));
  }

  /** 只接受所选模块的字段，调用方携带的其他模块快照不会被写入。 */
  public async updateModule<K extends ConfigModule>(
    module: K,
    updates: ConfigModuleUpdates<K>
  ): Promise<void> {
    await this.updateConfig(pickModuleUpdates(module, updates));
  }

  /** 完整替换配置，同时移除新配置中缺失的可选字段。 */
  public async replaceConfig(config: AppConfig): Promise<void> {
    await this.writeConfig(() => config);
  }

  private async writeConfig(build: (config: AppConfig) => AppConfig): Promise<void> {
    const operation = this.updates
      .catch(() => {})
      .then(async () => {
        await this.initialize();
        const next = build(this.config!);
        await this.saveConfig(next);
        this.config = next;
      });
    this.updates = operation;
    await operation;
  }

  /**
   * 重置配置为默认值
   */
  public async resetConfig(): Promise<void> {
    await this.writeConfig(createDefaultConfig);
  }

  // ========== 主题管理 ==========

  /**
   * 获取主题设置
   */
  public async getTheme(): Promise<'light' | 'dark' | 'auto'> {
    const config = await this.getConfig();
    return config.theme;
  }

  /**
   * 设置主题
   */
  public async setTheme(theme: 'light' | 'dark' | 'auto'): Promise<void> {
    await this.updateConfig({ theme });
  }

  // ========== 同步设置管理 ==========

  /**
   * 获取同步间隔
   */
  public async getSyncInterval(): Promise<number> {
    const config = await this.getConfig();
    return config.syncInterval;
  }

  /**
   * 设置同步间隔
   */
  public async setSyncInterval(interval: number): Promise<void> {
    if (interval < 1000) {
      throw new Error('Sync interval must be at least 1000ms');
    }
    await this.updateConfig({ syncInterval: interval });
  }

  // ========== 通知设置管理 ==========

  /**
   * 是否启用通知
   */
  public async isNotificationsEnabled(): Promise<boolean> {
    const config = await this.getConfig();
    return config.enableNotifications;
  }

  /**
   * 设置通知开关
   */
  public async setNotificationsEnabled(enabled: boolean): Promise<void> {
    await this.updateConfig({ enableNotifications: enabled });
  }

  // ========== 导入/导出 ==========

  /**
   * 导出配置为 JSON
   */
  public async exportConfig(): Promise<string> {
    const config = await this.getConfig();
    return JSON.stringify(config, null, 2);
  }

  /**
   * 清空所有配置
   */
  public async clear(): Promise<void> {
    await AsyncStorage.removeItem(STORAGE_KEYS.CONFIG);
    this.config = createDefaultConfig();
    this.initialized = false;
  }
}

// 导出单例
export const configStorage = ConfigStorage.getInstance();

/**
 * 应用更新服务。
 * 统一管理检查、安装包下载与 Android 安装，并通过发布订阅向 UI 暴露进度状态。
 */

import { abortError } from '@/utils/async';
import { openFile } from '@/utils/fileActions';
import { APP_VERSION } from '@/constants';
import { configService } from '@/services/ConfigService';
import {
  checkUpdateCache,
  cleanOldUpdateCache,
  downloadUpdatePackage,
  findAssetForAbi,
  getPreferredAbi,
  type UpdateSource,
} from '@/services/update/updateDownload';
import { checkForUpdate, type ReleaseAssetInfo, type UpdateCheckResult } from '@/utils/update';
import i18n from '@/i18n';
import { getSupportedAbis } from 'native-util';
import { Platform } from 'react-native';
import type { AppConfig } from '@/types/storage';

export interface UpdateServiceState {
  isChecking: boolean;
  availableUpdate: UpdateCheckResult | null;
  isDownloading: boolean;
  downloadProgress: number;
}

type UpdateStateListener = (state: UpdateServiceState) => void;

export interface UpdateServiceDependencies {
  getConfig: () => Promise<AppConfig>;
  setLastCheckDate: (date: string) => Promise<void>;
  check: typeof checkForUpdate;
  cleanCache: typeof cleanOldUpdateCache;
  getSupportedAbis: typeof getSupportedAbis;
  checkCache: typeof checkUpdateCache;
  download: typeof downloadUpdatePackage;
  install: typeof openFile;
  getToday: () => string;
  platform: typeof Platform.OS;
}

const initialState: UpdateServiceState = {
  isChecking: false,
  availableUpdate: null,
  isDownloading: false,
  downloadProgress: 0,
};

const defaultDependencies: UpdateServiceDependencies = {
  getConfig: () => configService.getConfig(),
  setLastCheckDate: async (date) => {
    await configService.updateModule('updates', { lastUpdateCheckDate: date });
  },
  check: checkForUpdate,
  cleanCache: cleanOldUpdateCache,
  getSupportedAbis,
  checkCache: checkUpdateCache,
  download: downloadUpdatePackage,
  install: openFile,
  getToday: () => new Date().toISOString().slice(0, 10),
  platform: Platform.OS,
};

export class UpdateService {
  private state: UpdateServiceState = { ...initialState };
  private readonly listeners = new Set<UpdateStateListener>();
  private checkAbortController: AbortController | null = null;
  private downloadAbortController: AbortController | null = null;
  private autoCheckStarted = false;

  constructor(private readonly dependencies: UpdateServiceDependencies = defaultDependencies) {}

  getState(): UpdateServiceState {
    return this.state;
  }

  subscribe(listener: UpdateStateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private setState(patch: Partial<UpdateServiceState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener(this.state));
  }

  /** 首页调用；每个进程生命周期最多尝试一次，并遵循自动检查配置和每日限制。 */
  async checkAutomatically(): Promise<UpdateCheckResult | null> {
    if (this.autoCheckStarted) return null;
    this.autoCheckStarted = true;
    const { platform } = this.dependencies;
    if (platform !== 'android' && platform !== 'ios') {
      return null;
    }

    const config = await this.dependencies.getConfig();
    if (!config.autoCheckUpdate) return null;

    const today = this.dependencies.getToday();
    if (!config.debugUpdateCheckNoLimit && config.lastUpdateCheckDate === today) return null;

    return this.checkForUpdates(config.updateToBeta);
  }

  /** 执行一次更新检查，并将结果写入全局更新状态。 */
  async checkForUpdates(includeBeta?: boolean): Promise<UpdateCheckResult> {
    const { platform } = this.dependencies;
    if (platform !== 'android' && platform !== 'ios') {
      throw new Error(i18n.t('settings.updateNotSupportedMessage'));
    }
    this.cancelCheck();
    const abortController = new AbortController();
    this.checkAbortController = abortController;
    this.setState({ isChecking: true });

    try {
      const config = await this.dependencies.getConfig();
      await this.dependencies.setLastCheckDate(this.dependencies.getToday());
      const result = await this.dependencies.check(
        APP_VERSION,
        platform,
        includeBeta ?? config.updateToBeta,
        config.updateChannel,
        abortController.signal,
        platform === 'android' ? (assets) => !!this.selectAsset(assets) : undefined
      );
      this.throwIfCancelled(abortController, this.checkAbortController);

      const cacheUpdate = result.hasUpdate && !result.isFallback;
      this.setState({ availableUpdate: cacheUpdate ? result : null });
      this.dependencies.cleanCache(APP_VERSION);
      return result;
    } catch (error) {
      // Expo fetch 取消时可能抛出普通 Error，以本次检查的取消状态为准。
      this.throwIfCancelled(abortController, this.checkAbortController);
      throw error;
    } finally {
      if (this.checkAbortController === abortController) {
        this.checkAbortController = null;
        this.setState({ isChecking: false });
      }
    }
  }

  cancelCheck(): void {
    this.checkAbortController?.abort();
    this.checkAbortController = null;
    this.setState({ isChecking: false });
  }

  /** 仅使用已有缓存，未命中时由界面确认是否下载。 */
  async installCachedUpdate(version: string, assets: ReleaseAssetInfo[]) {
    const result = await this.downloadUpdate('cacheOnly', version, assets);
    return result ?? true;
  }

  /** 共享下载、缓存与取消逻辑。iOS 将文件交给界面等待分享，Android 直接启动安装器。 */
  async downloadUpdate(
    source: UpdateSource | 'cacheOnly',
    version: string,
    assets: ReleaseAssetInfo[]
  ): Promise<{ uri: string; name: string } | false | undefined> {
    const { platform } = this.dependencies;
    if (platform !== 'ios' && platform !== 'android') {
      throw new Error(i18n.t('settings.updateNotSupportedMessage'));
    }
    if (this.downloadAbortController) {
      return;
    }

    const asset =
      platform === 'ios'
        ? assets.find((item) => item.name.toLowerCase().endsWith('.ipa'))
        : this.selectAsset(assets);
    if (!asset) {
      throw new Error(
        i18n.t(platform === 'ios' ? 'home.fileDownloadFailed' : 'settings.noSuitableApk')
      );
    }

    const abortController = new AbortController();
    this.downloadAbortController = abortController;
    this.setState({ isDownloading: true, downloadProgress: 0 });

    try {
      let fileUri = await this.dependencies.checkCache(version, asset, abortController.signal);
      this.throwIfCancelled(abortController, this.downloadAbortController);
      if (!fileUri) {
        if (source === 'cacheOnly') {
          return false;
        }
        fileUri = await this.dependencies.download({
          asset,
          source,
          version,
          signal: abortController.signal,
          onProgress: (info) => {
            if (this.downloadAbortController === abortController) {
              this.setState({ downloadProgress: info.progress });
            }
          },
        });
      }
      this.throwIfCancelled(abortController, this.downloadAbortController);

      if (platform === 'android') {
        await this.dependencies.install(fileUri);
      }
      this.setState({ availableUpdate: null });
      if (platform === 'ios') {
        return { uri: fileUri, name: asset.name };
      }
    } finally {
      if (this.downloadAbortController === abortController) {
        this.downloadAbortController = null;
        this.setState({ isDownloading: false, downloadProgress: 0 });
      }
    }
  }

  cancelDownload(): void {
    this.downloadAbortController?.abort();
  }

  /** 更新通道切换时取消旧任务并清空旧通道的检查结果。 */
  reset(): void {
    this.cancelCheck();
    this.cancelDownload();
    const isDownloading = this.downloadAbortController !== null;
    this.setState({
      ...initialState,
      isDownloading,
      downloadProgress: isDownloading ? this.state.downloadProgress : 0,
    });
  }

  private selectAsset(assets: ReleaseAssetInfo[]): ReleaseAssetInfo | undefined {
    let preferredAbi: Parameters<typeof findAssetForAbi>[1] = 'universal';
    try {
      preferredAbi = getPreferredAbi(this.dependencies.getSupportedAbis());
    } catch (error) {
      console.warn('[UpdateService] getSupportedAbis failed:', error);
    }
    return findAssetForAbi(assets, preferredAbi);
  }

  private throwIfCancelled(
    controller: AbortController,
    activeController: AbortController | null
  ): void {
    if (controller.signal.aborted || activeController !== controller) {
      throw abortError();
    }
  }
}

export const updateService = new UpdateService();

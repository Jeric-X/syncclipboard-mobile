import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖提供 renderer，但未附带类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { Alert, Linking, Platform } from 'react-native';
import { useUpdateDialog } from '@/hooks/useUpdateDialog';
import { UpdateService, updateService, type UpdateServiceDependencies } from '@/services/update';
import { DEFAULT_APP_CONFIG } from '@/types/storage';
import { checkForUpdate, type UpdateCheckResult } from '@/utils/update';

jest.mock('expo-application', () => ({ nativeApplicationVersion: '1.0.0' }));

const updateResult: UpdateCheckResult = {
  hasUpdate: true,
  latestVersion: '9.9.9',
  tagName: 'v9.9.9',
  releaseUrl: 'https://example.com/release',
  channel: 'github',
  assets: [
    {
      name: 'SyncClipboard-9.9.9-universal.apk',
      githubDownloadUrl: 'https://example.com/github.apk',
      giteeDownloadUrl: 'https://example.com/gitee.apk',
    },
  ],
  releaseNotes: 'notes',
};

function createDependencies(
  overrides: Partial<UpdateServiceDependencies> = {}
): UpdateServiceDependencies {
  return {
    getConfig: jest.fn(async () => ({ ...DEFAULT_APP_CONFIG })),
    setLastCheckDate: jest.fn(async () => {}),
    check: jest.fn(async () => updateResult),
    cleanCache: jest.fn(),
    getSupportedAbis: jest.fn(() => ['arm64-v8a']),
    checkCache: jest.fn(async () => null),
    download: jest.fn(async () => 'file:///update.apk'),
    install: jest.fn(async () => {}),
    getToday: jest.fn(() => '2026-08-23'),
    platform: 'android',
    ...overrides,
  };
}

describe('UpdateService', () => {
  it('当天已经自动检查时不重复请求', async () => {
    const dependencies = createDependencies({
      getConfig: jest.fn(async () => ({
        ...DEFAULT_APP_CONFIG,
        lastUpdateCheckDate: '2026-08-23',
      })),
    });
    const service = new UpdateService(dependencies);

    await expect(service.checkAutomatically()).resolves.toBeNull();
    expect(dependencies.check).not.toHaveBeenCalled();
  });

  it('首页自动检查后发布可更新状态', async () => {
    const dependencies = createDependencies();
    const service = new UpdateService(dependencies);

    await expect(service.checkAutomatically()).resolves.toEqual(updateResult);
    expect(dependencies.setLastCheckDate).toHaveBeenCalledWith('2026-08-23');
    expect(service.getState()).toMatchObject({
      isChecking: false,
      availableUpdate: updateResult,
    });
  });

  describe.each(['github', 'gitee'] as const)('%s 发行版', (channel) => {
    const originalFetch = global.fetch;
    const release = (tag: string, names: string[]) => ({
      tag_name: tag,
      name: tag,
      assets: names.map((name) => ({
        name,
        browser_download_url: `https://example.com/${name}`,
        digest: 'sha256:ABC',
        state: channel === 'github' ? 'uploaded' : undefined,
      })),
    });
    const apk = 'SyncClipboard-universal.apk';
    const ipa = 'SyncClipboard.ipa';
    const mockReleases = (releases: unknown[]) => {
      global.fetch = jest.fn(async () => ({ ok: true, json: async () => releases }) as Response);
    };

    afterEach(() => {
      global.fetch = originalFetch;
    });

    function createService(platform: 'ios' | 'android', includeBeta = false) {
      const dependencies = createDependencies({
        platform,
        getConfig: async () => ({
          ...DEFAULT_APP_CONFIG,
          updateChannel: channel,
          updateToBeta: includeBeta,
        }),
        check: checkForUpdate,
      });
      return { service: new UpdateService(dependencies), dependencies };
    }

    it('iOS 自动检查跳过草稿、测试版及仅含 APK 的发行版，且不操作 APK', async () => {
      mockReleases([
        { ...release('v5.0.0', [ipa]), draft: true },
        { ...release('v4.0.0-beta1', [ipa]), prerelease: true },
        release('v3.0.0', [apk]),
        release('v2.0.0', [apk, ipa]),
      ]);
      const { service, dependencies } = createService('ios');
      const result = await service.checkAutomatically();
      expect(result).toMatchObject({
        hasUpdate: true,
        latestVersion: '2.0.0',
        assets: [{ name: ipa }],
      });
      expect(service.getState().availableUpdate).toBeNull();
      await expect(service.checkAutomatically()).resolves.toBeNull();
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(dependencies.cleanCache).not.toHaveBeenCalled();
      await expect(service.installCachedUpdate('2.0.0', result!.assets)).resolves.toBe(false);
      await expect(service.downloadAndInstall(channel, '2.0.0', result!.assets)).rejects.toThrow();
      expect(dependencies.checkCache).not.toHaveBeenCalled();
      expect(dependencies.download).not.toHaveBeenCalled();
      expect(dependencies.install).not.toHaveBeenCalled();
    });

    if (channel === 'github') {
      it('Android 不缓存只有其他架构可用的附件列表，允许重新检查', async () => {
        const { service } = createService('android');
        const partial = release('v2.0.0', ['SyncClipboard-x86_64.apk', apk]);
        partial.assets[1].state = 'starter';
        mockReleases([partial]);
        await expect(service.checkForUpdates()).resolves.toMatchObject({ hasUpdate: false });
        expect(service.getState().availableUpdate).toBeNull();
        mockReleases([partial, release('v1.5.0', [apk])]);
        await expect(service.checkForUpdates()).resolves.toMatchObject({
          hasUpdate: true,
          latestVersion: '1.5.0',
        });
        expect(service.getState().availableUpdate).toBeNull();
        mockReleases([release('v2.0.0', [apk])]);
        await service.checkForUpdates();
        expect(service.getState().availableUpdate?.assets).toMatchObject([{ name: apk }]);
      });

      it('忽略未上传完成的 GitHub 附件，回退到有可用 IPA 的发行版', async () => {
        const { service } = createService('ios');
        const pending = release('v3.0.0', [ipa]);
        pending.assets[0].state = 'starter';
        const previous = release('v2.0.0', ['pending.ipa', ipa]);
        previous.assets[0].state = 'starter';
        mockReleases([pending, previous]);
        await expect(service.checkForUpdates()).resolves.toMatchObject({
          latestVersion: '2.0.0',
          assets: [{ name: ipa }],
        });
      });
    }

    it('手动检查不将无 IPA 或同版本识别为 iOS 更新', async () => {
      const { service } = createService('ios');
      mockReleases([release('v2.0.0', [apk, 'test.ipa.zip'])]);
      await expect(service.checkForUpdates()).resolves.toMatchObject({
        hasUpdate: false,
        assets: [],
      });
      mockReleases([release('v1.0.0', [ipa])]);
      await expect(service.checkForUpdates()).resolves.toMatchObject({ hasUpdate: false });
    });

    it('允许测试版时选中已发布的 IPA 和对应渠道的发行页', async () => {
      const { service } = createService('ios', true);
      const beta = release('v2.0.0-beta1', [ipa]);
      const pending = { ...release('v3.0.0', [ipa]), name: 'WIP: v3.0.0' };
      mockReleases(channel === 'gitee' ? [pending, beta] : [beta]);
      const result = await service.checkForUpdates();
      const repository = channel === 'github' ? 'github.com/Jeric-X' : 'gitee.com/JericX';
      expect(result).toMatchObject({
        hasUpdate: true,
        channel,
        releaseUrl: `https://${repository}/syncclipboard-mobile/releases/tag/v2.0.0-beta1`,
      });
    });

    it('Android 仅选取 APK，保留 GitHub 校验值', async () => {
      mockReleases([release('v3.0.0', [ipa]), release('v2.0.0', [apk, ipa])]);
      const { service } = createService('android');
      const result = await service.checkForUpdates();
      expect(result.assets).toMatchObject([{ name: apk }]);
      expect(result.assets[0].sha256).toBe(channel === 'github' ? 'abc' : undefined);
    });
  });

  it('下载时持续发布进度并在完成后调用安装器', async () => {
    const dependencies = createDependencies({
      download: jest.fn(async (options) => {
        options.onProgress?.({ progress: 0.42, bytesReceived: 42, totalBytes: 100 });
        return 'file:///update.apk';
      }),
    });
    const service = new UpdateService(dependencies);
    const progressValues: number[] = [];
    service.subscribe((state) => progressValues.push(state.downloadProgress));

    await service.downloadAndInstall('github', updateResult.latestVersion, updateResult.assets);

    expect(progressValues).toContain(0.42);
    expect(dependencies.install).toHaveBeenCalledWith('file:///update.apk');
    expect(service.getState()).toMatchObject({ isDownloading: false, downloadProgress: 0 });
  });

  it('取消尚未退出的下载时保持互斥，阻止立即重试覆盖同一缓存文件', async () => {
    const dependencies = createDependencies({
      download: jest.fn(
        (options) =>
          new Promise<string>((_resolve, reject) => {
            options.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          })
      ),
    });
    const service = new UpdateService(dependencies);
    const firstDownload = service.downloadAndInstall(
      'github',
      updateResult.latestVersion,
      updateResult.assets
    );
    await Promise.resolve();
    await Promise.resolve();

    service.cancelDownload();
    const retry = service.downloadAndInstall(
      'github',
      updateResult.latestVersion,
      updateResult.assets
    );

    expect(service.getState().isDownloading).toBe(true);
    expect(dependencies.download).toHaveBeenCalledTimes(1);
    await expect(retry).resolves.toBeUndefined();
    await expect(firstDownload).rejects.toMatchObject({ name: 'AbortError' });
    expect(service.getState().isDownloading).toBe(false);
  });

  it('安装器启动失败时保留可重试的更新状态', async () => {
    const dependencies = createDependencies({
      install: jest.fn(async () => {
        throw new Error('installer unavailable');
      }),
    });
    const service = new UpdateService(dependencies);
    await service.checkForUpdates();

    await expect(
      service.downloadAndInstall('github', updateResult.latestVersion, updateResult.assets)
    ).rejects.toThrow('installer unavailable');
    expect(service.getState()).toMatchObject({
      availableUpdate: updateResult,
    });
  });

  it('命中缓存并启动安装器后清空可更新状态', async () => {
    const dependencies = createDependencies({
      checkCache: jest.fn(async () => 'file:///cached-update.apk'),
    });
    const service = new UpdateService(dependencies);
    await service.checkForUpdates();

    await expect(
      service.installCachedUpdate(updateResult.latestVersion, updateResult.assets)
    ).resolves.toBe(true);
    expect(dependencies.install).toHaveBeenCalledWith('file:///cached-update.apk');
    expect(service.getState()).toMatchObject({
      availableUpdate: null,
    });
  });

  it('缓存安装器启动失败时保留可重试的更新状态', async () => {
    const dependencies = createDependencies({
      checkCache: jest.fn(async () => 'file:///cached-update.apk'),
      install: jest.fn(async () => {
        throw new Error('installer unavailable');
      }),
    });
    const service = new UpdateService(dependencies);
    await service.checkForUpdates();

    await expect(
      service.installCachedUpdate(updateResult.latestVersion, updateResult.assets)
    ).rejects.toThrow('installer unavailable');
    expect(service.getState()).toMatchObject({
      availableUpdate: updateResult,
    });
  });
});

it.each(['ios', 'android'] as const)('%s 确认更新后只执行本平台的操作', async (platform) => {
  const previousPlatform = Platform.OS;
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const install = jest.spyOn(updateService, 'downloadAndInstall').mockResolvedValue(undefined);
  let root: ReturnType<typeof TestRenderer.create>;
  let show!: ReturnType<typeof useUpdateDialog>['showUpdateDialog'];
  function Dialog() {
    show = useUpdateDialog(jest.fn()).showUpdateDialog;
    return null;
  }

  try {
    Platform.OS = platform;
    await act(async () => {
      root = TestRenderer.create(React.createElement(Dialog));
    });
    show(updateResult);
    expect(open).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    const buttons = alert.mock.calls[0][2]!;
    buttons[1].onPress?.();
    if (platform === 'ios') {
      expect(open).toHaveBeenCalledWith(updateResult.releaseUrl);
      expect(install).not.toHaveBeenCalled();
    } else {
      expect(open).not.toHaveBeenCalled();
      expect(install).toHaveBeenCalledWith(
        'github',
        updateResult.latestVersion,
        updateResult.assets
      );
    }
  } finally {
    Platform.OS = previousPlatform;
    alert.mockRestore();
    open.mockRestore();
    install.mockRestore();
    await act(async () => root?.unmount());
  }
});

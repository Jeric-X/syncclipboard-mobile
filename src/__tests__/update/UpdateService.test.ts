import { act, renderHook } from '@testing-library/react-native';
import { Alert, Platform } from 'react-native';
import { File } from 'expo-file-system';
import { nativeCalculateFileHash, nativeDownloadFile } from 'native-util';
import { checkUpdateCache, downloadUpdatePackage } from '@/services/update/updateDownload';
import { shareFile } from '@/utils/fileActions';
import { useUpdateDialog } from '@/hooks/useUpdateDialog';
import { UpdateService, updateService, type UpdateServiceDependencies } from '@/services/update';
import { DEFAULT_APP_CONFIG } from '@/types/storage';
import { checkForUpdate, type UpdateCheckResult } from '@/utils/update';

jest.mock('native-util', () => ({
  nativeCalculateFileHash: jest.fn(),
  nativeDownloadFile: jest.fn(),
  getSupportedAbis: jest.fn(),
}));
jest.mock('@/utils/fileActions', () => ({ shareFile: jest.fn(), openFile: jest.fn() }));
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

const ipaAsset = {
  name: 'SyncClipboard.ipa',
  githubDownloadUrl: 'https://example.com/github.ipa',
  giteeDownloadUrl: 'https://example.com/gitee.ipa',
};
const ipaFile = { uri: 'file:///cache/SyncClipboard.ipa', name: ipaAsset.name };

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
    builtinUpdateEnabled: true,
    ...overrides,
  };
}

describe('IPA 文件下载', () => {
  // 含 Payload/Test.app/Info.plist 和 ZIP 注释的最小测试包。
  const archive = [
    ...Buffer.from(
      'UEsDBBQAAAAAAFZxjV1VeTNJCAAAAAgAAAAbAAAAUGF5bG9hZC9UZXN0LmFwcC9JbmZvLnBsaXN0PHBsaXN0Lz5QSwECFAMUAAAAAABWcY1dVXkzSQgAAAAIAAAAGwAAAAAAAAAAAAAAgAEAAAAAUGF5bG9hZC9UZXN0LmFwcC9JbmZvLnBsaXN0UEsFBgAAAAABAAEASQAAAEEAAAAEAFRlc3Q=',
      'base64'
    ),
  ];
  function mockFile(contents = archive, exists = false) {
    const remove = jest.fn();
    const handle = {
      size: contents.length,
      offset: 0,
      async readBytes(length: number) {
        const result = new Uint8Array(contents.slice(this.offset, this.offset + length));
        this.offset += result.length;
        return result;
      },
      close: jest.fn(),
    };
    const file = {
      exists,
      open: jest.fn(() => handle),
      delete: remove,
      uri: ipaFile.uri,
      parentDirectory: { create: jest.fn() },
    };
    jest.mocked(File).mockImplementationOnce(() => file as unknown as File);
    return { remove, handle, open: file.open };
  }

  afterEach(() => {
    jest.clearAllMocks();
  });

  it.each(['github', 'gitee'] as const)('使用 %s 直链及独立缓存目录', async (source) => {
    const { remove, handle } = mockFile();
    const signal = new AbortController().signal;
    const url = source === 'github' ? ipaAsset.githubDownloadUrl : ipaAsset.giteeDownloadUrl;
    const uri = await downloadUpdatePackage({ source, asset: ipaAsset, version: '2.0.0', signal });
    expect(uri).toBe(ipaFile.uri);
    expect(remove).not.toHaveBeenCalled();
    expect(handle.close).toHaveBeenCalledTimes(1);
    expect(File).toHaveBeenCalledWith(expect.anything(), source, ipaAsset.name);
    expect(nativeDownloadFile).toHaveBeenCalledWith(url, {}, uri, signal, undefined);
  });

  it.each([
    ['空响应', []],
    ['截断的 IPA', archive.slice(0, -12)],
    ['错误网页', [60, 104, 116, 109]],
  ] as const)('没有哈希时拒绝分享并清理%s的下载和缓存', async (_, header) => {
    const { remove } = mockFile([...header]);
    await expect(
      downloadUpdatePackage({
        source: 'gitee',
        asset: ipaAsset,
        version: '2.0.0',
      })
    ).rejects.toThrow();
    expect(remove).toHaveBeenCalledTimes(1);
    const { remove: clearCache } = mockFile([...header], true);
    await expect(checkUpdateCache('2.0.0', ipaAsset, 'gitee')).resolves.toBeNull();
    expect(clearCache).toHaveBeenCalledTimes(1);
  });

  it('读取 ZIP 期间取消时关闭句柄，忽略迟到的无效结果', async () => {
    const { remove, handle } = mockFile();
    const controller = new AbortController();
    jest.spyOn(handle, 'readBytes').mockImplementationOnce(async () => {
      controller.abort();
      return new Uint8Array();
    });

    await expect(
      downloadUpdatePackage({
        source: 'github',
        asset: ipaAsset,
        version: '2.0.0',
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(handle.close).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });

  it('下载带摘要的 IPA 时只校验 SHA-256', async () => {
    const { remove, open } = mockFile();
    jest.mocked(nativeCalculateFileHash).mockResolvedValueOnce('ABC');
    const asset = { ...ipaAsset, sha256: 'abc' };
    await expect(
      downloadUpdatePackage({ source: 'github', asset, version: '2.0.0' })
    ).resolves.toBe(ipaFile.uri);
    expect(nativeCalculateFileHash).toHaveBeenCalledWith(ipaFile.uri, undefined);
    expect(open).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('同版本重新发布时只复用摘要匹配的 IPA', async () => {
    mockFile(archive, true);
    await expect(checkUpdateCache('2.0.0', ipaAsset, 'gitee')).resolves.toBeNull();
    mockFile(archive, true);
    jest.mocked(nativeCalculateFileHash).mockResolvedValueOnce('ABC');
    await expect(checkUpdateCache('2.0.0', { ...ipaAsset, sha256: 'abc' }, 'github')).resolves.toBe(
      ipaFile.uri
    );
  });

  it('取消缓存校验会中止原生哈希，退出后可重新校验同一文件', async () => {
    const { remove } = mockFile(archive, true);
    const asset = { ...ipaAsset, sha256: 'abc' };
    const dependencies = createDependencies({ platform: 'ios', checkCache: checkUpdateCache });
    const service = new UpdateService(dependencies);
    const onAbort = jest.fn();
    jest.mocked(nativeCalculateFileHash).mockImplementationOnce(
      (_uri, signal) =>
        new Promise<string>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            onAbort();
            reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
          });
        })
    );

    const pending = service.downloadUpdate('github', '2.0.0', [asset]);
    service.cancelDownload();
    expect(onAbort).toHaveBeenCalledTimes(1);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(service.getState().isDownloading).toBe(false);
    expect(remove).not.toHaveBeenCalled();

    mockFile(archive, true);
    jest.mocked(nativeCalculateFileHash).mockResolvedValueOnce('ABC');
    await expect(service.downloadUpdate('github', '2.0.0', [asset])).resolves.toEqual(ipaFile);
    expect(dependencies.download).not.toHaveBeenCalled();
  });

  it('取消后迟到的哈希不匹配结果不会删除缓存', async () => {
    const { remove } = mockFile(archive, true);
    const asset = { ...ipaAsset, sha256: 'abc' };
    const controller = new AbortController();
    jest.mocked(nativeCalculateFileHash).mockResolvedValueOnce('wrong');

    const pending = checkUpdateCache('2.0.0', asset, 'github', controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(remove).not.toHaveBeenCalled();
  });

  it('提前取消时不启动缓存哈希校验', async () => {
    const controller = new AbortController();
    controller.abort();
    const asset = { ...ipaAsset, sha256: 'abc' };
    await expect(
      checkUpdateCache('2.0.0', asset, 'github', controller.signal)
    ).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(nativeCalculateFileHash).not.toHaveBeenCalled();
  });

  it('校验失败删除损坏的 IPA，不返回待分享文件', async () => {
    const { remove } = mockFile();
    jest.mocked(nativeCalculateFileHash).mockResolvedValueOnce('wrong');
    const asset = { ...ipaAsset, sha256: 'expected' };
    await expect(
      downloadUpdatePackage({ source: 'github', asset, version: '2.0.0' })
    ).rejects.toThrow();
    expect(remove).toHaveBeenCalledTimes(1);
  });
});

describe('UpdateService', () => {
  it('App Store 版忽略已开启的自动检查并阻止手动检查和 IPA 下载', async () => {
    const dependencies = createDependencies({ platform: 'ios', builtinUpdateEnabled: false });
    const service = new UpdateService(dependencies);

    await expect(service.checkAutomatically()).resolves.toBeNull();
    await expect(service.checkForUpdates(true)).rejects.toThrow();
    await expect(service.downloadUpdate('github', '2.0.0', [ipaAsset])).rejects.toThrow();

    expect(dependencies.getConfig).not.toHaveBeenCalled();
    expect(dependencies.setLastCheckDate).not.toHaveBeenCalled();
    expect(dependencies.check).not.toHaveBeenCalled();
    expect(dependencies.checkCache).not.toHaveBeenCalled();
    expect(dependencies.download).not.toHaveBeenCalled();
  });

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

    it('取消检查时将 Expo fetch 的普通错误识别为取消，允许重新查询', async () => {
      const { service } = createService('ios');
      global.fetch = jest.fn(async () => {
        service.cancelCheck();
        throw new Error('fetch failed: The operation was aborted.');
      });

      await expect(service.checkForUpdates()).rejects.toMatchObject({ name: 'AbortError' });
      expect(global.fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ signal: expect.objectContaining({ aborted: true }) })
      );
      expect(service.getState().isChecking).toBe(false);
      mockReleases([release('v2.0.0', [ipa])]);
      await expect(service.checkForUpdates()).resolves.toMatchObject({ hasUpdate: true });
    });

    it('未取消时保留 fetch 的原始错误', async () => {
      const { service } = createService('ios');
      const error = new Error('fetch failed: offline');
      global.fetch = jest.fn().mockRejectedValue(error);

      await expect(service.checkForUpdates()).rejects.toBe(error);
      expect(service.getState().isChecking).toBe(false);
    });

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
      expect(dependencies.cleanCache).toHaveBeenCalledWith('1.0.0');
      await expect(service.installCachedUpdate('2.0.0', result!.assets)).resolves.toBe(false);
      expect(dependencies.checkCache).not.toHaveBeenCalled();
      expect(dependencies.download).not.toHaveBeenCalled();
      expect(dependencies.install).not.toHaveBeenCalled();
    });

    it('iOS 下载对应渠道的 IPA，发布进度后返回文件且不调用安装器', async () => {
      const dependencies = createDependencies({
        platform: 'ios',
        download: jest.fn(async (options) => {
          options.onProgress?.({ progress: 0.6, bytesReceived: 60, totalBytes: 100 });
          return ipaFile.uri;
        }),
      });
      const service = new UpdateService(dependencies);
      const progress: number[] = [];
      service.subscribe((state) => progress.push(state.downloadProgress));
      const files = [...updateResult.assets, ipaAsset];
      await expect(service.downloadUpdate(channel, '2.0.0', files)).resolves.toEqual(ipaFile);
      expect(dependencies.download).toHaveBeenCalledWith(
        expect.objectContaining({
          asset: ipaAsset,
          source: channel,
          version: '2.0.0',
        })
      );
      expect(progress).toContain(0.6);
      expect(service.getState().isDownloading).toBe(false);
      expect(dependencies.install).not.toHaveBeenCalled();
      expect(dependencies.getSupportedAbis).not.toHaveBeenCalled();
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

  it('iOS 仅有 APK 时拒绝下载，命中 IPA 缓存时直接返回文件', async () => {
    const dependencies = createDependencies({
      platform: 'ios',
      checkCache: jest.fn(async () => ipaFile.uri),
    });
    const service = new UpdateService(dependencies);
    await expect(service.downloadUpdate('github', '2.0.0', updateResult.assets)).rejects.toThrow();
    await expect(service.downloadUpdate('github', '2.0.0', [ipaAsset])).resolves.toEqual(ipaFile);
    expect(dependencies.download).not.toHaveBeenCalled();
    expect(dependencies.install).not.toHaveBeenCalled();
  });

  it('取消 iOS 下载后即使下载迟到完成也不交付分享文件', async () => {
    let finish!: (uri: string) => void;
    const service = new UpdateService(
      createDependencies({
        platform: 'ios',
        download: () =>
          new Promise<string>((resolve) => {
            finish = resolve;
          }),
      })
    );
    const pending = service.downloadUpdate('github', '2.0.0', [ipaAsset]);
    await Promise.resolve();
    await Promise.resolve();
    service.cancelDownload();
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'DOMException');
    try {
      Reflect.deleteProperty(globalThis, 'DOMException');
      finish(ipaFile.uri);
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      if (descriptor) {
        Object.defineProperty(globalThis, 'DOMException', descriptor);
      }
    }
    expect(service.getState().isDownloading).toBe(false);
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

    await service.downloadUpdate('github', updateResult.latestVersion, updateResult.assets);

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
    const firstDownload = service.downloadUpdate(
      'github',
      updateResult.latestVersion,
      updateResult.assets
    );
    await Promise.resolve();
    await Promise.resolve();

    service.cancelDownload();
    const retry = service.downloadUpdate('github', updateResult.latestVersion, updateResult.assets);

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
      service.downloadUpdate('github', updateResult.latestVersion, updateResult.assets)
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
  const file = platform === 'ios' ? ipaFile : undefined;
  const result = platform === 'ios' ? { ...updateResult, assets: [ipaAsset] } : updateResult;
  const download = jest.spyOn(updateService, 'downloadUpdate').mockResolvedValue(file);
  const share = jest.mocked(shareFile).mockResolvedValue(undefined);
  try {
    Platform.OS = platform;
    const dialog = await renderHook(() => useUpdateDialog(jest.fn()));
    dialog.result.current.showUpdateDialog(result);
    expect(download).not.toHaveBeenCalled();
    await act(async () => alert.mock.calls[0][2]![1].onPress?.());
    expect(download).toHaveBeenCalledWith(result.channel, result.latestVersion, result.assets);
    expect(share).not.toHaveBeenCalled();
    if (platform === 'ios') {
      expect(alert.mock.calls[1][1]).toContain(ipaFile.name);
      const buttons = alert.mock.calls[1][2]!;
      expect(buttons[0].style).toBe('cancel');
      await act(async () => buttons[1].onPress?.());
      expect(share).toHaveBeenCalledWith(ipaFile.uri, ipaFile.name);
    } else {
      expect(alert).toHaveBeenCalledTimes(1);
    }
  } finally {
    Platform.OS = previousPlatform;
    alert.mockRestore();
    share.mockReset();
    download.mockRestore();
  }
});

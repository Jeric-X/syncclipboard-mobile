import axios from 'axios';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ClipboardContent } from '../../types/clipboard';
import type { ProgressDetail } from '../../types/progress';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
}));

const mockDownloadData = jest.fn();
const mockSetRemoteClipboard = jest.fn();

jest.mock('../../services/history/HistoryService', () => ({
  historyService: {
    addLocalContent: jest.fn(),
    addRemoteContent: jest.fn(async () => ({})),
    getItem: jest.fn(async () => null),
  },
}));

jest.mock('../../services/client/ClientService', () => ({
  getClientService: () => ({
    downloadData: mockDownloadData,
    setRemoteClipboard: mockSetRemoteClipboard,
  }),
}));

jest.mock('../../services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: {
    ensureCurrentServer: jest.fn(async () => undefined),
  },
}));

const mockGetClipboard = jest.fn();
jest.mock('../../services/ClientFactory', () => ({
  ...jest.requireActual('../../services/ClientFactory'),
  getAPIClient: () => ({ getClipboard: mockGetClipboard }),
}));
jest.mock('native-timer', () => ({ setTimer: jest.fn(), clearTimer: jest.fn() }));
jest.mock('signalr-client', () => ({ getSignalRClient: jest.fn() }));

jest.mock('../../services/sync/SyncState', () => ({
  clipboardSyncState: {
    getState: jest.fn(() => ({ remoteContent: null })),
    setState: jest.fn(),
    setDownloadProgress: jest.fn(),
    clearDownloadState: jest.fn(),
    clearSyncError: jest.fn(),
    clearUploadState: jest.fn(),
    setUploadProgress: jest.fn(),
    setRemoteContent: jest.fn(),
  },
}));

jest.mock('../../services/clipboard/ClipboardMonitor', () => ({
  clipboardMonitor: {
    getLastContent: jest.fn(),
    triggerCheck: jest.fn(),
  },
}));

jest.mock('../../services/clipboard/LocalClipboard', () => ({
  localClipboard: {
    setClipboardContent: jest.fn(),
  },
}));

import {
  cancelClipboardTransfer,
  uploadLocalClipboard,
  downloadRemoteClipboard,
  fetchRemoteClipboard,
  RemoteClipboardChangedError,
  setLocalClipboardFromRemote,
  setRemoteClipboard,
} from '../../services/sync/ClipboardSyncActions';
import { remoteClipboardMonitor } from '../../services/sync/RemoteClipboardMonitor';
import { clearJustUploadedHash } from '../../services/sync/JustSetHash';
import { getAutoSyncSignal, pauseAutoSync } from '../../services/sync/autoSyncPause';
import { ClipboardChangedHandler } from '../../services/sync/ClipboardChangedHandler';
import { AsyncSemaphore, waitAsync } from '../../utils/async';
import { clipboardSyncState } from '../../services/sync/SyncState';
import { localClipboard } from '../../services/clipboard/LocalClipboard';
import { historyService } from '../../services/history/HistoryService';
import * as startupClock from '../../services/StartupTiming';
import { DEFAULT_APP_CONFIG } from '../../types/storage';
import { configService } from '../../services/ConfigService';
import { networkAutoSwitchService } from '../../services/NetworkAutoSwitchService';

async function configureTwoServers() {
  await configService.importConfig(
    JSON.stringify({
      servers: [
        { id: 'a', type: 'webdav', url: 'https://a.example' },
        { id: 'b', type: 'webdav', url: 'https://b.example' },
      ],
      activeServerIndex: 0,
    })
  );
}

describe('setRemoteClipboard', () => {
  const localContent: ClipboardContent = {
    type: 'Text',
    text: 'local text',
    hasData: false,
    profileHash: 'local',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(configService, 'getActiveServer').mockResolvedValue({
      id: 'home',
      type: 'syncclipboard',
      url: 'https://home.example',
    });
  });

  it('同 ID 修改活动服务器地址只取消正在进行的上传，新上传可正常完成', async () => {
    await configureTwoServers();
    const started = deferred<AbortSignal>();
    const finish = deferred<void>();
    mockSetRemoteClipboard.mockImplementationOnce((_content, _progress, signal) => {
      started.resolve(signal);
      return finish.promise;
    });
    const upload = setRemoteClipboard(localContent, new AbortController().signal);
    const signal = await started.promise;
    await configService.setActiveServerById('a');
    expect(signal.aborted).toBe(false);
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('save failed'));
    await expect(configService.setActiveServer(1)).rejects.toThrow('save failed');
    expect(signal.aborted).toBe(false);
    const cancelled = expect(upload).rejects.toMatchObject({ name: 'AbortError' });
    await configService.updateServer(0, { url: 'https://new.example' });
    expect(signal.aborted).toBe(true);
    finish.resolve();
    await cancelled;
    expect(clipboardSyncState.setRemoteContent).not.toHaveBeenCalled();
    await expect(setRemoteClipboard(localContent, new AbortController().signal)).resolves.toBe(
      true
    );
  });

  it('上传前等待当前网络的选服结果', async () => {
    await setRemoteClipboard(localContent, new AbortController().signal);

    expect(networkAutoSwitchService.ensureCurrentServer).toHaveBeenCalled();
    expect(mockSetRemoteClipboard).toHaveBeenCalledWith(
      localContent,
      expect.any(Function),
      expect.any(AbortSignal)
    );
  });
  it('选服期间新内容取代旧上传，即使旧等待最后结束也只发送新内容', async () => {
    const pending = deferred<void>();
    jest.mocked(networkAutoSwitchService.ensureCurrentServer).mockReturnValueOnce(pending.promise);
    const first = setRemoteClipboard(localContent, new AbortController().signal);
    const cancelled = expect(first).rejects.toMatchObject({ name: 'AbortError' });
    const latest = { ...localContent, text: 'latest', profileHash: 'latest' };
    await setRemoteClipboard(latest, new AbortController().signal);
    pending.resolve();
    await cancelled;
    expect(mockSetRemoteClipboard.mock.calls.map(([content]) => content)).toEqual([latest]);
  });

  it('上传触发切服时继续在新客户端发送', async () => {
    await configureTwoServers();
    jest.mocked(networkAutoSwitchService.ensureCurrentServer).mockImplementationOnce(async () => {
      await configService.setActiveServerById('b');
    });
    await expect(setRemoteClipboard(localContent, new AbortController().signal)).resolves.toBe(
      true
    );
    expect((await configService.getConfig()).activeServerIndex).toBe(1);
    expect(mockSetRemoteClipboard).toHaveBeenCalledTimes(1);
  });

  it('两个相同上传共享任务，实际切服时两个调用一起取消', async () => {
    await configureTwoServers();
    const started = deferred<AbortSignal>();
    const finish = deferred<void>();
    mockSetRemoteClipboard.mockImplementationOnce((_content, _progress, signal) => {
      started.resolve(signal);
      return finish.promise;
    });
    const first = setRemoteClipboard(localContent, new AbortController().signal);
    const signal = await started.promise;
    const second = setRemoteClipboard(localContent, new AbortController().signal);
    const cancelled = Promise.all(
      [first, second].map((upload) => expect(upload).rejects.toMatchObject({ name: 'AbortError' }))
    );
    try {
      await configService.setActiveServerById('a');
      expect(signal.aborted).toBe(false);
      expect(mockSetRemoteClipboard).toHaveBeenCalledTimes(1);
      await configService.setActiveServerById('b');
      expect(signal.aborted).toBe(true);
    } finally {
      finish.resolve();
    }
    await cancelled;
    expect(networkAutoSwitchService.ensureCurrentServer).toHaveBeenCalledTimes(1);
    await expect(setRemoteClipboard(localContent, new AbortController().signal)).resolves.toBe(
      true
    );
    expect(mockSetRemoteClipboard).toHaveBeenCalledTimes(2);
  });

  it('首页在选服期间取消上传，不写入远端', async () => {
    const pending = deferred<void>();
    jest.mocked(networkAutoSwitchService.ensureCurrentServer).mockReturnValueOnce(pending.promise);
    const upload = uploadLocalClipboard(localContent);
    cancelClipboardTransfer('upload', localContent);
    await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
    pending.resolve();
    expect(mockSetRemoteClipboard).not.toHaveBeenCalled();
  });

  it('未匹配策略不使用服务器时，保留分享文件历史且不上传', async () => {
    const file: ClipboardContent = {
      type: 'File',
      text: 'share.txt',
      hasData: true,
      fileName: 'share.txt',
      fileUri: 'file:///share.txt',
      profileHash: 'shared',
    };
    jest.mocked(configService.getActiveServer).mockResolvedValueOnce(null);
    await expect(setRemoteClipboard(file, new AbortController().signal)).rejects.toThrow();
    expect(historyService.addLocalContent).toHaveBeenCalledWith(file);
    expect(mockSetRemoteClipboard).not.toHaveBeenCalled();
  });
});

describe('downloadRemoteClipboard', () => {
  const remoteContent: ClipboardContent = {
    type: 'Image',
    text: 'remote.png',
    hasData: true,
    fileName: 'remote.png',
    fileSize: 10,
    profileHash: 'remote',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockDownloadData.mockResolvedValue({ ...remoteContent, fileUri: 'file:///remote.png' });
  });

  it('切服取消首页和快捷入口共用的下载，允许重新下载相同附件', async () => {
    await configureTwoServers();
    const started = deferred<AbortSignal>();
    const finish = deferred<ClipboardContent>();
    mockDownloadData.mockImplementationOnce((_content, _progress, signal) => {
      started.resolve(signal);
      return finish.promise;
    });
    const home = downloadRemoteClipboard(remoteContent);
    const signal = await started.promise;
    const quick = setLocalClipboardFromRemote(undefined, undefined, remoteContent);
    const results = Promise.allSettled([home, quick]);
    try {
      await configService.setActiveServer(0);
      expect(signal.aborted).toBe(false);
      expect(mockDownloadData).toHaveBeenCalledTimes(1);
      await configService.setActiveServer(1);
      expect(signal.aborted).toBe(true);
      await expect(results).resolves.toEqual([
        { status: 'fulfilled', value: null },
        { status: 'rejected', reason: expect.objectContaining({ name: 'AbortError' }) },
      ]);
    } finally {
      finish.resolve({ ...remoteContent, fileUri: 'file:///old.png' });
      await results;
    }
    await expect(downloadRemoteClipboard(remoteContent)).resolves.toMatchObject({
      fileUri: 'file:///remote.png',
    });
    expect(mockDownloadData).toHaveBeenCalledTimes(2);
    expect(clipboardSyncState.setRemoteContent).toHaveBeenCalledTimes(1);
    expect(clipboardSyncState.setRemoteContent).toHaveBeenCalledWith(
      expect.objectContaining({ fileUri: 'file:///remote.png' })
    );
  });

  it('信任已获取的远程内容，下载前不重新拉取', async () => {
    await downloadRemoteClipboard(remoteContent);

    expect(mockGetClipboard).not.toHaveBeenCalled();
    expect(mockDownloadData).toHaveBeenCalledWith(
      remoteContent,
      expect.any(Function),
      expect.any(AbortSignal)
    );
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('远端剪贴板拉取去重', () => {
  it('已取消的调用不能继承正在进行的拉取结果', async () => {
    mockGetClipboard.mockClear();
    mockGetClipboard.mockResolvedValueOnce({ type: 'Text', text: 'B', hasData: false });
    const active = remoteClipboardMonitor.fetchLatest();
    const cancelled = new AbortController();
    cancelled.abort();

    const duplicate = remoteClipboardMonitor.fetchLatest(cancelled.signal);

    await expect(duplicate).rejects.toMatchObject({ name: 'AbortError' });
    await expect(active).resolves.toMatchObject({ text: 'B' });
    expect(mockGetClipboard).toHaveBeenCalledTimes(1);
  });
});

describe('当前剪贴板下载被新内容取代', () => {
  const image: ClipboardContent = {
    type: 'Image',
    text: 'a.png',
    fileName: 'a.png',
    fileSize: 100,
    hasData: true,
    profileHash: 'A0B1C2',
  };
  const text: ClipboardContent = { type: 'Text', text: 'B', hasData: false, profileHash: 'text-B' };
  let handler: ClipboardChangedHandler;

  beforeEach(() => {
    jest.clearAllMocks();
    clearJustUploadedHash();
    handler = new ClipboardChangedHandler();
    remoteClipboardMonitor.setLastContentHash(null);
    jest.spyOn(startupClock, 'getStartupElapsedMs').mockReturnValue(3000);
    jest.spyOn(configService, 'getActiveServer').mockResolvedValue({
      id: 'server',
      type: 'syncclipboard',
      url: 'https://example.com',
    });
  });

  afterEach(() => jest.restoreAllMocks());

  it.each([false, true])(
    '快捷下载接管同一附件，原自动流程不再复制或同步，手动共用 %s',
    async (manual) => {
      jest
        .spyOn(configService, 'getConfig')
        .mockResolvedValue({ ...DEFAULT_APP_CONFIG, autoSync: true });
      const started = deferred<AbortSignal>();
      const finish = deferred<ClipboardContent>();
      mockDownloadData.mockImplementationOnce((_content, _progress, signal) => {
        started.resolve(signal);
        return finish.promise;
      });
      const automatic = handler.processRemoteClipboardContent(image);
      const network = await started.promise;
      const home = manual ? downloadRemoteClipboard(image) : undefined;
      const startup = pauseAutoSync(undefined, 'download');
      const controller = new AbortController();
      const release = pauseAutoSync(controller.signal, 'download');
      startup();
      const file = { ...image, fileUri: 'file:///a.png' };
      try {
        await automatic;
        expect(network.aborted).toBe(false);
        finish.resolve(file);
        // 已拿到文件，快捷入口尚在读取远端元数据。
        await new Promise<void>((resolve) => setImmediate(resolve));
        await expect(
          setLocalClipboardFromRemote(undefined, controller.signal, image)
        ).resolves.toEqual(file);
        if (home) {
          await expect(home).resolves.toEqual(file);
        }
        await handler.handleAutoUpload(text);
        await handler.processRemoteClipboardContent({ ...image, profileHash: 'other' });
        expect(mockDownloadData).toHaveBeenCalledTimes(1);
        expect(mockSetRemoteClipboard).not.toHaveBeenCalled();
        expect(localClipboard.setClipboardContent).not.toHaveBeenCalled();
      } finally {
        finish.resolve(file);
        release();
      }
      expect(getAutoSyncSignal().aborted).toBe(false);
    }
  );

  it('快捷上传复用正在发送的内容，原自动上传不再刷新远端', async () => {
    jest
      .spyOn(configService, 'getConfig')
      .mockResolvedValue({ ...DEFAULT_APP_CONFIG, autoSync: true });
    const refresh = jest.spyOn(remoteClipboardMonitor, 'refresh').mockResolvedValue();
    const started = deferred<AbortSignal>();
    const finish = deferred<void>();
    mockSetRemoteClipboard.mockImplementationOnce((_content, _progress, signal) => {
      started.resolve(signal);
      return finish.promise;
    });
    const automatic = handler.handleAutoUpload(text);
    const network = await started.promise;
    const controller = new AbortController();
    const release = pauseAutoSync(controller.signal, 'upload');
    try {
      expect(network.aborted).toBe(false);
      const quick = setRemoteClipboard({ ...text }, controller.signal);
      finish.resolve();
      await expect(quick).resolves.toBe(true);
      await automatic;
      await handler.processRemoteClipboardContent(image);
      expect(mockSetRemoteClipboard).toHaveBeenCalledTimes(1);
      expect(mockDownloadData).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      finish.resolve();
      release();
    }
  });

  it.each(['识别内容时', '接管后'])(
    '%s取消快捷上传，终止保留的原请求并释放暂停',
    async (timing) => {
      const started = deferred<AbortSignal>();
      const finish = deferred<void>();
      mockSetRemoteClipboard.mockImplementationOnce((_content, _progress, signal) => {
        started.resolve(signal);
        return finish.promise;
      });
      const automatic = uploadLocalClipboard(text, getAutoSyncSignal());
      const network = await started.promise;
      const controller = new AbortController();
      const release = pauseAutoSync(controller.signal, 'upload');
      const uploads = [automatic];
      if (timing === '接管后') {
        uploads.push(setRemoteClipboard(text, controller.signal));
      }
      const settled = Promise.allSettled(uploads);
      try {
        expect(network.aborted).toBe(false);
        controller.abort();
        expect(network.aborted).toBe(true);
        expect(getAutoSyncSignal().aborted).toBe(false);
      } finally {
        release();
        finish.resolve();
      }
      for (const result of await settled) {
        expect(result).toMatchObject({ status: 'rejected', reason: { name: 'AbortError' } });
      }
      expect(mockSetRemoteClipboard).toHaveBeenCalledTimes(1);
      expect(clipboardSyncState.setRemoteContent).not.toHaveBeenCalled();
    }
  );

  it.each(['识别内容时', '接管后'])(
    '快捷上传%s普通卸载，首页的手动请求仍可完成',
    async (timing) => {
      const started = deferred<AbortSignal>();
      const finish = deferred<void>();
      mockSetRemoteClipboard.mockImplementationOnce((_content, _progress, signal) => {
        started.resolve(signal);
        return finish.promise;
      });
      const home = uploadLocalClipboard(text);
      const network = await started.promise;
      const controller = new AbortController();
      const release = pauseAutoSync(controller.signal, 'upload');
      const quick = timing === '接管后' ? setRemoteClipboard(text, controller.signal) : undefined;
      const settled = Promise.allSettled([home, quick]);
      try {
        controller.abort();
        expect(network.aborted).toBe(false);
        expect(mockSetRemoteClipboard).toHaveBeenCalledTimes(1);
      } finally {
        release();
        finish.resolve();
        await settled;
      }
      await expect(home).resolves.toBe(true);
    }
  );

  it('被快捷下载盖住的菜单上传即使稍后才算出哈希，也不能发布', async () => {
    const menu = new AbortController();
    const releaseMenu = pauseAutoSync(menu.signal, 'upload');
    const releaseQuick = pauseAutoSync(new AbortController().signal, 'download');
    try {
      releaseQuick();
      expect(getAutoSyncSignal().aborted).toBe(false);
      await expect(setRemoteClipboard(image, menu.signal)).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(mockSetRemoteClipboard).not.toHaveBeenCalled();
    } finally {
      releaseQuick();
      releaseMenu();
    }
  });

  it.each(['接管前卸载', '接管后卸载', '新任务读取失败'])(
    '悬浮窗替换旧的菜单上传，%s',
    async (timing) => {
      const match = timing !== '新任务读取失败';
      const started = deferred<AbortSignal>();
      const finish = deferred<void>();
      mockSetRemoteClipboard.mockImplementationOnce((_content, _progress, signal) => {
        started.resolve(signal);
        return finish.promise;
      });
      const menu = new AbortController();
      const releaseMenu = pauseAutoSync(menu.signal, 'upload');
      const old = setRemoteClipboard(text, menu.signal);
      const settled = Promise.allSettled([old]);
      const network = await started.promise;
      const quick = new AbortController();
      const startup = pauseAutoSync(undefined, 'upload');
      if (timing === '接管前卸载') {
        menu.abort();
      }
      const releaseQuick = pauseAutoSync(quick.signal, 'upload');
      startup();
      try {
        const transfer = match ? setRemoteClipboard(text, quick.signal) : undefined;
        if (!match) {
          releaseQuick();
        } else {
          menu.abort();
        }
        finish.resolve();
        if (transfer) {
          await expect(transfer).resolves.toBe(true);
        }
        expect(network.aborted).toBe(!match);
        expect(mockSetRemoteClipboard).toHaveBeenCalledTimes(1);
        expect(clipboardSyncState.setRemoteContent).toHaveBeenCalledTimes(match ? 1 : 0);
      } finally {
        releaseQuick();
        releaseMenu();
        finish.resolve();
        await settled;
      }
    }
  );

  it('悬浮窗上传打断手动下载，旧结果不能更新卡片', async () => {
    const started = deferred<AbortSignal>();
    const finish = deferred<ClipboardContent>();
    mockDownloadData.mockImplementationOnce((_content, _progress, signal) => {
      started.resolve(signal);
      return finish.promise;
    });
    const manual = downloadRemoteClipboard(image);
    const network = await started.promise;
    const release = pauseAutoSync(undefined, 'upload');
    try {
      expect(network.aborted).toBe(true);
      finish.resolve({ ...image, fileUri: 'file:///old.png' });
      await expect(manual).resolves.toBeNull();
      expect(clipboardSyncState.setRemoteContent).not.toHaveBeenCalled();
    } finally {
      finish.resolve(image);
      release();
    }
  });

  it.each([true, false])('旧附件传完后等候悬浮窗确认，内容相同才发布剪贴板 %s', async (same) => {
    const transport = axios.create();
    const put = jest.spyOn(transport, 'put').mockResolvedValue({ data: {} });
    const create = jest.spyOn(axios, 'create').mockReturnValueOnce(transport);
    const client = new WebDAVClient({ baseURL: 'https://dav.example.com' });
    create.mockRestore();
    const started = deferred<void>();
    const finish = deferred<void>();
    mockSetRemoteClipboard.mockImplementationOnce(async (_content, _progress, signal) => {
      started.resolve();
      await finish.promise;
      await client.putClipboard({ ...image, dataName: image.fileName }, signal);
    });
    const automatic = uploadLocalClipboard(image, getAutoSyncSignal());
    const settled = Promise.allSettled([automatic]);
    await started.promise;
    const controller = new AbortController();
    const release = pauseAutoSync(controller.signal, 'upload');
    try {
      finish.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(put).not.toHaveBeenCalled();
      await setRemoteClipboard(same ? image : text, controller.signal);
      const [result] = await settled;
      expect(result.status).toBe(same ? 'fulfilled' : 'rejected');
      expect(put).toHaveBeenCalledTimes(same ? 1 : 0);
    } finally {
      release();
      await settled;
    }
  });

  it('WebDAV 目录创建期间开始接管，未确认的旧上传不能删除附件', async () => {
    const started = deferred<void>();
    const finish = deferred<void>();
    const methods: string[] = [];
    const transport = axios.create({
      adapter: async (config) => {
        methods.push(config.method ?? '');
        started.resolve();
        await finish.promise;
        return { config, data: '', headers: {}, status: 201, statusText: 'Created' };
      },
    });
    const create = jest.spyOn(axios, 'create').mockReturnValueOnce(transport);
    const client = new WebDAVClient({
      baseURL: 'https://dav.example.com',
      deletePreviousFilesOnPush: true,
    });
    create.mockRestore();
    mockSetRemoteClipboard.mockImplementationOnce((_content, _progress, signal) =>
      client.putClipboard({ ...text, text: 'old' }, signal)
    );
    const automatic = uploadLocalClipboard(text, getAutoSyncSignal());
    const settled = Promise.allSettled([automatic]);
    await started.promise;
    const release = pauseAutoSync(undefined, 'upload');
    try {
      finish.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(methods).toEqual(['mkcol']);
    } finally {
      release();
      await settled;
    }
    expect(methods).toEqual(['mkcol']);
  });

  it('识别上传内容期间不发送旧内容，发现不同时只发送悬浮窗的内容', async () => {
    const pending = deferred<void>();
    jest.mocked(networkAutoSwitchService.ensureCurrentServer).mockReturnValueOnce(pending.promise);
    const automatic = uploadLocalClipboard(text, getAutoSyncSignal());
    const cancelled = expect(automatic).rejects.toMatchObject({ name: 'AbortError' });
    const controller = new AbortController();
    const release = pauseAutoSync(controller.signal, 'upload');
    try {
      pending.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(mockSetRemoteClipboard).not.toHaveBeenCalled();
      await setRemoteClipboard(image, controller.signal);
      await cancelled;
      expect(mockSetRemoteClipboard.mock.calls.map(([content]) => content)).toEqual([image]);
    } finally {
      release();
    }
  });

  it('快捷拉到不同的远端文本时，下载入口取消旧附件并丢弃迟到结果', async () => {
    const started = deferred<AbortSignal>();
    const finished = deferred<ClipboardContent>();
    mockDownloadData.mockImplementationOnce((_content, _progress, signal) => {
      started.resolve(signal);
      return finished.promise;
    });
    const downloading = downloadRemoteClipboard(image);
    const signal = await started.promise;
    const quickA = setLocalClipboardFromRemote(undefined, undefined, image);
    const cancelled = expect(quickA).rejects.toBeInstanceOf(RemoteClipboardChangedError);
    mockGetClipboard.mockResolvedValueOnce({
      type: 'Text',
      text: 'B',
      hash: 'text-B',
      hasData: false,
    });
    const result = { ...image, fileUri: 'file:///completed.png' };
    try {
      await expect(setLocalClipboardFromRemote()).resolves.toMatchObject({ text: 'B' });
      expect(signal.aborted).toBe(true);
    } finally {
      finished.resolve(result);
      await expect(downloading).resolves.toBeNull();
      await cancelled;
      await expect(quickA).rejects.toHaveProperty(
        'message',
        'Download canceled because the remote clipboard changed.'
      );
    }
    expect(clipboardSyncState.setRemoteContent).not.toHaveBeenCalledWith(result);
  });

  it.each([
    [image.profileHash, undefined],
    [undefined, image.profileHash],
  ])('相同附件继续下载，哈希从 %s 变成 %s 时取消并重新下载', async (oldHash, newHash) => {
    const started = deferred<AbortSignal>();
    const finished = deferred<ClipboardContent>();
    mockDownloadData.mockImplementationOnce((_content, _progress, signal) => {
      started.resolve(signal);
      return finished.promise;
    });
    const transfer = downloadRemoteClipboard({ ...image, profileHash: oldHash });
    const signal = await started.promise;
    const profile = {
      type: 'Image',
      text: image.text,
      hasData: true,
      dataName: image.fileName,
      size: image.fileSize,
    };
    try {
      mockGetClipboard.mockResolvedValueOnce({ ...profile, hash: oldHash?.toLowerCase() });
      await remoteClipboardMonitor.fetchLatest();
      expect(signal.aborted).toBe(false);
      mockGetClipboard.mockResolvedValueOnce({ ...profile, hash: newHash });
      await remoteClipboardMonitor.fetchLatest();
      expect(signal.aborted).toBe(true);
    } finally {
      finished.resolve(image);
      await transfer;
    }
    await downloadRemoteClipboard({ ...image, profileHash: newHash });
    expect(mockDownloadData).toHaveBeenCalledTimes(2);
  });

  it('手动请求同内容可加入快捷下载并共享进度', async () => {
    mockGetClipboard.mockResolvedValueOnce({
      type: 'Image',
      text: image.text,
      hash: image.profileHash?.toLowerCase(),
      dataName: image.fileName,
      size: image.fileSize,
      hasData: true,
    });
    const started = deferred<(info: ProgressDetail) => void>();
    const finished = deferred<ClipboardContent>();
    mockDownloadData.mockImplementationOnce((_content, notify) => {
      started.resolve(notify);
      return finished.promise;
    });
    const quickProgress = jest.fn();
    const manualProgress = jest.fn();
    const subscribed = jest.spyOn(remoteClipboardMonitor, 'addCallback');
    const quick = setLocalClipboardFromRemote(quickProgress);
    const notify = await started.promise;
    const manual = downloadRemoteClipboard(image, manualProgress);
    expect(subscribed).not.toHaveBeenCalled();
    const progress = { progress: 0.9, bytesTransferred: 9, totalBytes: 10 };
    notify(progress);
    const file = { ...image, fileUri: 'file:///a.png' };
    finished.resolve(file);
    await expect(Promise.all([quick, manual])).resolves.toEqual([file, file]);
    expect(mockDownloadData).toHaveBeenCalledTimes(1);
    expect(quickProgress).toHaveBeenCalledWith(progress);
    expect(manualProgress).toHaveBeenCalledWith(progress);
    expect(clipboardSyncState.setDownloadProgress).toHaveBeenCalledWith(
      expect.objectContaining({ type: image.type, profileHash: image.profileHash }),
      progress
    );
  });

  it.each(['快捷下载', '自动同步'] as const)(
    '%s 后加入同一下载也能取消底层传输',
    async (joined) => {
      jest
        .spyOn(configService, 'getConfig')
        .mockResolvedValue({ ...DEFAULT_APP_CONFIG, autoSync: true });
      const started = deferred<AbortSignal>();
      const finished = deferred<ClipboardContent>();
      mockDownloadData.mockImplementationOnce((_content, _progress, signal) => {
        started.resolve(signal);
        return finished.promise;
      });
      const controller = new AbortController();
      const quick = () => setLocalClipboardFromRemote(undefined, controller.signal, image);
      const auto = () => handler.processRemoteClipboardContent(image);
      const first = joined === '快捷下载' ? auto() : quick();
      const signal = await started.promise;
      const second = joined === '快捷下载' ? quick() : auto();
      const home = downloadRemoteClipboard(image);
      const settled = Promise.allSettled([first, second, home]);
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (joined === '快捷下载') {
          controller.abort();
        } else {
          handler.resetLastRemoteProfileHash();
        }
        expect(signal.aborted).toBe(true);
        expect(mockDownloadData).toHaveBeenCalledTimes(1);
      } finally {
        finished.resolve({ ...image, fileUri: 'file:///a.png' });
        await settled;
      }
      const quickResult = joined === '快捷下载' ? second : first;
      await expect(quickResult).rejects.toHaveProperty('name', 'AbortError');
      await expect(home).resolves.toBeNull();
      expect(localClipboard.setClipboardContent).not.toHaveBeenCalled();
    }
  );

  it('启动时连续收到两个不同文本，只复制第二个', async () => {
    const getUptime = jest.spyOn(startupClock, 'getStartupElapsedMs').mockReturnValue(500);
    jest
      .spyOn(configService, 'getConfig')
      .mockResolvedValue({ ...DEFAULT_APP_CONFIG, autoSync: true });
    const first = handler.processRemoteClipboardContent({
      ...text,
      text: 'A',
      profileHash: 'text-A',
    });
    const second = handler.processRemoteClipboardContent(text);
    await Promise.all([first, second]);
    expect(getUptime).toHaveBeenCalledTimes(1);
    expect(localClipboard.setClipboardContent).toHaveBeenCalledTimes(1);
    expect(localClipboard.setClipboardContent).toHaveBeenCalledWith(
      text,
      true,
      expect.any(AbortSignal)
    );
  });

  it('A 的历史写完后跳过 B，最后复制 C', async () => {
    jest
      .spyOn(configService, 'getConfig')
      .mockResolvedValue({ ...DEFAULT_APP_CONFIG, autoSync: true });
    const started = deferred<void>();
    const release = deferred<void>();
    const recorded: string[] = [];
    const history = jest.spyOn(historyService, 'addRemoteContent');
    const add = history.getMockImplementation()!;
    history.mockImplementation(async (item) => {
      recorded.push(item.text);
      if (item.text === 'A') {
        started.resolve();
        await release.promise;
      }
      return add(item);
    });
    const handle = (value: string) =>
      handler.processRemoteClipboardContent({
        ...text,
        text: value,
        profileHash: value,
      });
    const first = handle('A');
    await started.promise;
    const middle = handle('B');
    const latest = handle('C');
    try {
      await new Promise<void>((done) => setImmediate(done));
      expect(recorded).toEqual(['A']);
      expect(localClipboard.setClipboardContent).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await Promise.all([first, middle, latest]);
      history.mockImplementation(add);
    }
    expect(recorded).toEqual(['A', 'C']);
    const copied = jest
      .mocked(localClipboard.setClipboardContent)
      .mock.calls.map(([item]) => item.text);
    expect([['C'], ['A', 'C']]).toContainEqual(copied);
  });

  it('已开始写剪贴板的旧操作先收尾，新文本最后写入', async () => {
    jest
      .spyOn(configService, 'getConfig')
      .mockResolvedValue({ ...DEFAULT_APP_CONFIG, autoSync: true });
    handler.setLastLocalProfileHash(text.profileHash!);
    const started = deferred<void>();
    const release = deferred<void>();
    const applied: string[] = [];
    jest
      .mocked(localClipboard.setClipboardContent)
      .mockImplementationOnce(async (item) => {
        started.resolve();
        await release.promise;
        applied.push(item.text);
      })
      .mockImplementationOnce(async (item) => {
        applied.push(item.text);
      });
    const a = handler.processRemoteClipboardContent({ ...text, text: 'A', profileHash: 'text-A' });
    await started.promise;
    const b = handler.processRemoteClipboardContent(text);
    await new Promise<void>((resolve) => setImmediate(resolve));
    release.resolve();
    await Promise.all([a, b]);
    expect(applied).toEqual(['A', 'B']);
  });

  it('取消正在下载和排队的旧内容，只让最新附件在清理结束后启动', async () => {
    const started = deferred<AbortSignal>();
    const finished = deferred<ClipboardContent>();
    mockDownloadData
      .mockImplementationOnce((_content, _progress, signal) => {
        started.resolve(signal);
        return finished.promise;
      })
      .mockImplementation(async (content) => content);
    const a = downloadRemoteClipboard(image);
    const signal = await started.promise;
    const next = { ...image, profileHash: 'image-B' };
    const latest = { ...image, profileHash: 'image-C' };
    const b = downloadRemoteClipboard(next);
    const c = downloadRemoteClipboard(latest);
    const shared = downloadRemoteClipboard({ ...image, profileHash: 'image-C' });
    const results = Promise.allSettled([a, b, c, shared]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const startedBeforeRelease = mockDownloadData.mock.calls.length;
    finished.resolve(image);
    const settled = await results;
    expect(signal.aborted).toBe(true);
    expect(startedBeforeRelease).toBe(1);
    expect(mockDownloadData.mock.calls.map(([item]) => item.profileHash)).toEqual([
      image.profileHash,
      'image-C',
    ]);
    expect(settled.slice(0, 2)).toEqual([
      { status: 'fulfilled', value: null },
      { status: 'fulfilled', value: null },
    ]);
    expect(settled.slice(2)).toEqual([
      { status: 'fulfilled', value: { ...image, profileHash: 'image-C' } },
      { status: 'fulfilled', value: { ...image, profileHash: 'image-C' } },
    ]);
  });
});

describe('waitAsync', () => {
  it('只取消指定等待者，其他等待者仍然取得同一任务的结果', async () => {
    const task = deferred<number>();
    const first = new AbortController();
    const second = new AbortController();
    const cancelled = waitAsync(task.promise, first.signal);
    const remaining = waitAsync(task.promise, second.signal);
    first.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    task.resolve(42);
    await expect(remaining).resolves.toBe(42);
  });

  it('保留已完成任务的结果或异常，预先取消的信号立即结束对未完成任务的等待', async () => {
    const controller = new AbortController();
    controller.abort();
    const error = new Error('transfer failed');
    await expect(waitAsync(Promise.resolve(42), controller.signal)).resolves.toBe(42);
    await expect(waitAsync(Promise.reject(error), controller.signal)).rejects.toBe(error);
    const task = deferred<void>();
    await expect(waitAsync(task.promise, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    task.resolve();
  });
});

describe('AsyncSemaphore', () => {
  it('两个许可可同时持有，主动取消一个等待者后，其余等待者均可取得许可', async () => {
    const semaphore = new AsyncSemaphore(2);
    await semaphore.acquire();
    await semaphore.acquire();
    const controller = new AbortController();
    const cancelled = semaphore.acquire(controller.signal);
    const entered: string[] = [];
    const b = semaphore.acquire().then(() => entered.push('B'));
    const c = semaphore.acquire().then(() => entered.push('C'));
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    expect(entered).toEqual([]);
    semaphore.release();
    await b;
    expect(entered).toEqual(['B']);
    semaphore.release();
    await c;
    expect(entered).toEqual(['B', 'C']);
    semaphore.release();
    semaphore.release();
  });
});

it('已取消的远端拉取直接结束，不触发选服', async () => {
  const selection = jest.mocked(networkAutoSwitchService.ensureCurrentServer);
  selection.mockClear();
  const controller = new AbortController();
  controller.abort();
  await expect(fetchRemoteClipboard(controller.signal)).rejects.toHaveProperty(
    'name',
    'AbortError'
  );
  expect(selection).not.toHaveBeenCalled();
});

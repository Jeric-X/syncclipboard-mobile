import type { ClipboardContent } from '../../types/clipboard';
import type { ProgressDetail } from '../../types/progress';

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

jest.mock('../../services/ConfigService', () => ({
  configService: {
    subscribe: jest.fn(() => jest.fn()),
    getActiveServer: jest.fn(),
    getConfig: jest.fn(),
  },
}));

jest.mock('../../services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: {
    ensureCurrentServer: jest.fn(async () => undefined),
  },
}));

const mockGetClipboard = jest.fn();
jest.mock('../../services/ClientFactory', () => ({
  getAPIClient: () => ({ getClipboard: mockGetClipboard }),
}));
jest.mock('native-timer', () => ({ setTimer: jest.fn(), clearTimer: jest.fn() }));
jest.mock('signalr-client', () => ({ getSignalRClient: jest.fn() }));

jest.mock('../../services/sync/SyncState', () => ({
  clipboardSyncState: {
    getState: jest.fn(() => ({ remoteContent: null })),
    setState: jest.fn(),
    setDownloadingRemote: jest.fn(),
    setDownloadProgress: jest.fn(),
    clearDownloadState: jest.fn(),
    clearSyncError: jest.fn(),
    setUploadingClipboard: jest.fn(),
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
  downloadRemoteClipboard,
  RemoteClipboardChangedError,
  setLocalClipboardFromRemote,
  uploadLocalClipboard,
  setRemoteClipboard,
} from '../../services/sync/ClipboardSyncActions';
import { remoteClipboardMonitor } from '../../services/sync/RemoteClipboardMonitor';
import { getClipboardChangedHandler } from '../../services/sync/ClipboardChangedHandler';
import { AsyncSemaphore, waitAsync } from '../../utils/async';
import { clipboardSyncState } from '../../services/sync/SyncState';
import { localClipboard } from '../../services/clipboard/LocalClipboard';
import { historyService } from '../../services/history/HistoryService';
import * as startupClock from '../../services/StartupTiming';
import { DEFAULT_APP_CONFIG } from '../../types/storage';
import { configService } from '../../services/ConfigService';
import { networkAutoSwitchService } from '../../services/NetworkAutoSwitchService';

describe('setRemoteClipboard', () => {
  const localContent: ClipboardContent = {
    type: 'Text',
    text: 'local text',
    hasData: false,
    profileHash: 'local',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (configService.getActiveServer as jest.Mock).mockResolvedValue({
      id: 'home',
      type: 'syncclipboard',
      url: 'https://home.example',
    });
  });

  it('上传底层不执行网络自动切换预检', async () => {
    await setRemoteClipboard(localContent, new AbortController().signal);

    expect(networkAutoSwitchService.ensureCurrentServer).not.toHaveBeenCalled();
    expect(mockSetRemoteClipboard).toHaveBeenCalledWith(
      localContent,
      expect.any(Function),
      expect.any(AbortSignal),
      expect.objectContaining({ id: 'home' })
    );
  });
  it('切服后相同内容重新上传，旧请求迟到不能更新卡片', async () => {
    const started = deferred<void>();
    const complete = deferred<void>();
    const next = { id: 'work', type: 'webdav' as const, url: 'https://work.example' };
    mockSetRemoteClipboard.mockImplementationOnce(() => {
      started.resolve();
      return complete.promise;
    });
    const first = setRemoteClipboard(localContent, new AbortController().signal);
    await started.promise;
    const oldSignal: AbortSignal = mockSetRemoteClipboard.mock.calls[0][2];
    const configChanged = jest.mocked(configService.subscribe).mock.calls[0][0];
    configChanged({ ...DEFAULT_APP_CONFIG, servers: [next], activeServerIndex: 0 });
    jest.mocked(configService.getActiveServer).mockResolvedValue(next);
    await setRemoteClipboard(localContent, new AbortController().signal);
    complete.resolve();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(oldSignal.aborted).toBe(true);
    expect(mockSetRemoteClipboard.mock.calls[1][3]).toEqual(next);
    expect(clipboardSyncState.setRemoteContent).toHaveBeenCalledTimes(1);
  });
  it('切服时历史写入完成后结束旧请求，同一附件重试共用本地写入', async () => {
    const attachment: ClipboardContent = {
      type: 'File',
      text: 'a.txt',
      fileName: 'a.txt',
      profileHash: 'attachment',
      hasData: true,
    };
    const started = deferred<void>();
    const finishCopy = deferred<Awaited<ReturnType<typeof historyService.addLocalContent>>>();
    jest.mocked(historyService.addLocalContent).mockImplementationOnce(() => {
      started.resolve();
      return finishCopy.promise;
    });
    const first = uploadLocalClipboard(attachment);
    await started.promise;
    const next = { type: 'webdav' as const, url: 'https://work.example' };
    jest.mocked(configService.getActiveServer).mockResolvedValue(next);
    jest
      .mocked(configService.subscribe)
      .mock.calls[0][0]({ ...DEFAULT_APP_CONFIG, servers: [next], activeServerIndex: 0 });
    let settled = false;
    const cancelled = expect(
      first.finally(() => {
        settled = true;
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    const retry = uploadLocalClipboard(attachment);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(historyService.addLocalContent).toHaveBeenCalledTimes(1);
    expect(mockSetRemoteClipboard).not.toHaveBeenCalled();
    finishCopy.resolve({} as Awaited<ReturnType<typeof historyService.addLocalContent>>);
    await cancelled;
    await expect(retry).resolves.toBe(true);
    expect(mockSetRemoteClipboard.mock.calls[0][3]).toEqual(next);
  });

  it.each(['webdav', 's3'] as const)('修改 %s 名称并补全缺省值时继续上传', async (type) => {
    const server = { type, url: 'https://home.example', bucketName: 'clipboard' };
    jest.mocked(configService.getActiveServer).mockResolvedValue(server);
    const started = deferred<void>();
    const finish = deferred<void>();
    mockSetRemoteClipboard.mockImplementationOnce(() => {
      started.resolve();
      return finish.promise;
    });
    const upload = setRemoteClipboard(localContent, new AbortController().signal);
    await started.promise;
    const renamed = {
      ...server,
      name: 'Home',
      username: '',
      password: '',
      forcePathStyle: false,
      region: 'us-east-1',
      objectPrefix: '',
    };
    jest
      .mocked(configService.subscribe)
      .mock.calls[0][0]({ ...DEFAULT_APP_CONFIG, servers: [renamed], activeServerIndex: 0 });
    finish.resolve();
    await expect(upload).resolves.toBe(true);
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

describe('当前剪贴板下载被新内容取代', () => {
  const image: ClipboardContent = {
    type: 'Image',
    text: 'a.png',
    fileName: 'a.png',
    fileSize: 100,
    hasData: true,
    profileHash: 'image-A',
  };
  const text: ClipboardContent = { type: 'Text', text: 'B', hasData: false, profileHash: 'text-B' };
  const handler = getClipboardChangedHandler();

  beforeEach(() => {
    jest.clearAllMocks();
    handler.resetHashes();
    remoteClipboardMonitor.setLastContentHash(null);
    jest.spyOn(startupClock, 'getStartupElapsedMs').mockReturnValue(3000);
    jest.mocked(configService.getActiveServer).mockResolvedValue({
      id: 'server',
      type: 'syncclipboard',
      url: 'https://example.com',
    });
  });

  afterEach(() => jest.restoreAllMocks());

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
      mockGetClipboard.mockResolvedValueOnce({ ...profile, hash: oldHash });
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
      hash: image.profileHash,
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
    expect(clipboardSyncState.setDownloadProgress).toHaveBeenCalledWith(progress);
  });

  it.each(['快捷下载', '自动同步'] as const)(
    '%s 后加入同一下载也能取消底层传输',
    async (joined) => {
      jest
        .mocked(configService.getConfig)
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
    jest.spyOn(startupClock, 'getStartupElapsedMs').mockReturnValue(500);
    jest
      .mocked(configService.getConfig)
      .mockResolvedValue({ ...DEFAULT_APP_CONFIG, autoSync: true });
    const first = handler.processRemoteClipboardContent({
      ...text,
      text: 'A',
      profileHash: 'text-A',
    });
    const second = handler.processRemoteClipboardContent(text);
    await Promise.all([first, second]);
    expect(localClipboard.setClipboardContent).toHaveBeenCalledTimes(1);
    expect(localClipboard.setClipboardContent).toHaveBeenCalledWith(text, true);
  });

  it('A 的历史写完后跳过 B，最后复制 C', async () => {
    jest
      .mocked(configService.getConfig)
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
      .mocked(configService.getConfig)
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
      'image-A',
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

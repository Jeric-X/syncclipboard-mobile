import { File } from 'expo-file-system';
import { createHistoryItem, type ClipboardContent } from '../types/clipboard';
import type { ProgressDetail } from '../types/progress';

const mockDownloadData = jest.fn();
const mockSetRemoteClipboard = jest.fn();

jest.mock('../services/history/HistoryService', () => ({
  historyService: {
    addLocalContent: jest.fn(),
    addRemoteContent: jest.fn(async () => ({})),
    getItem: jest.fn(async () => null),
  },
}));

jest.mock('../services/client/ClientService', () => ({
  getClientService: () => ({
    downloadData: mockDownloadData,
    setRemoteClipboard: mockSetRemoteClipboard,
  }),
}));

jest.mock('../services/ConfigService', () => ({
  configService: {
    getActiveServer: jest.fn(),
    getConfig: jest.fn(),
  },
}));

jest.mock('../services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: {
    ensureCurrentServer: jest.fn(async () => undefined),
  },
}));

const mockGetClipboard = jest.fn();
jest.mock('../services/ClientFactory', () => ({
  getAPIClient: () => ({ getClipboard: mockGetClipboard }),
}));
jest.mock('native-timer', () => ({ setTimer: jest.fn(), clearTimer: jest.fn() }));
jest.mock('signalr-client', () => ({ getSignalRClient: jest.fn() }));

jest.mock('../services/sync/SyncState', () => ({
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

jest.mock('../services/clipboard/ClipboardMonitor', () => ({
  clipboardMonitor: {
    getLastContent: jest.fn(),
    triggerCheck: jest.fn(),
  },
}));

jest.mock('../services/clipboard/LocalClipboard', () => ({
  localClipboard: {
    setClipboardContent: jest.fn(),
  },
}));

import {
  downloadRemoteClipboard,
  setLocalClipboardFromRemote,
  setRemoteClipboard,
} from '../services/sync/ClipboardSyncActions';
import { getClipboardChangedHandler } from '../services/sync/ClipboardChangedHandler';
import { remoteClipboardMonitor } from '../services/sync/RemoteClipboardMonitor';
import { AsyncSemaphore, waitAsync } from '../utils/async';
import { clipboardSyncState } from '../services/sync/SyncState';
import { localClipboard } from '../services/clipboard/LocalClipboard';
import { historyService } from '../services/history/HistoryService';
import * as startupClock from '../services/StartupTiming';
import { DEFAULT_APP_CONFIG } from '../types/storage';
import { configService } from '../services/ConfigService';
import { networkAutoSwitchService } from '../services/NetworkAutoSwitchService';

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
      expect.any(AbortSignal)
    );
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
    remoteClipboardMonitor.publish(remoteContent);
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

  function receive(content: ClipboardContent): Promise<void> {
    // 通过正式订阅路径接收通知，保留 handler 的 promise 以便等待处理完成。
    let handled = Promise.resolve();
    const onChange = (item: ClipboardContent) => {
      handled = handler.processRemoteClipboardContent(item);
    };
    remoteClipboardMonitor.addCallback(onChange);
    try {
      remoteClipboardMonitor.publish(content);
    } finally {
      remoteClipboardMonitor.removeCallback(onChange);
    }
    return handled;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    remoteClipboardMonitor.setLastContentHash(null);
    remoteClipboardMonitor.publish(image, 'upload');
    handler.resetHashes();
    jest.spyOn(startupClock, 'getStartupElapsedMs').mockReturnValue(3000);
    jest.mocked(configService.getActiveServer).mockResolvedValue({
      id: 'server',
      type: 'syncclipboard',
      url: 'https://example.com',
    });
  });

  afterEach(() => jest.restoreAllMocks());

  it.each([true, false])(
    '文本到达立即取消图片，迟到结果不能覆盖文本（自动复制 %s）',
    async (autoSync) => {
      jest.mocked(configService.getConfig).mockResolvedValue({ ...DEFAULT_APP_CONFIG, autoSync });
      const started = deferred<AbortSignal>();
      const finished = deferred<ClipboardContent>();
      mockDownloadData.mockImplementationOnce((_content, _progress, signal) => {
        started.resolve(signal);
        return finished.promise;
      });

      const first = receive(image);
      const signal = await started.promise;
      const next = receive(text);
      const cancelledOnArrival = signal.aborted;
      await next;
      const late = { ...image, fileUri: 'file:///late.png' };
      finished.resolve(late);
      await first;

      expect(cancelledOnArrival).toBe(true);
      expect(clipboardSyncState.setRemoteContent).toHaveBeenLastCalledWith(text);
      expect(clipboardSyncState.setState).not.toHaveBeenCalledWith({ remoteContent: late });
      expect(localClipboard.setClipboardContent).toHaveBeenCalledTimes(autoSync ? 1 : 0);
      if (autoSync) expect(localClipboard.setClipboardContent).toHaveBeenCalledWith(text, true);
    }
  );

  it('首页下载时收到相同内容继续，收到新文本立即取消', async () => {
    const started = deferred<AbortSignal>();
    const finished = deferred<ClipboardContent>();
    mockDownloadData.mockImplementationOnce((_content, _progress, signal) => {
      started.resolve(signal);
      return finished.promise;
    });
    const attachment: ClipboardContent = {
      ...image,
      type: 'Text',
      text: 'same preview',
      profileHash: undefined,
    };
    remoteClipboardMonitor.publish(attachment);
    const download = downloadRemoteClipboard(attachment);
    const signal = await started.promise;
    remoteClipboardMonitor.publish({ ...attachment });
    expect(signal.aborted).toBe(false);
    remoteClipboardMonitor.publish({ type: 'Text', text: attachment.text, hasData: false });
    expect(signal.aborted).toBe(true);
    await expect(downloadRemoteClipboard({ ...attachment })).resolves.toBeNull();
    finished.resolve(attachment);
    await expect(download).resolves.toBeNull();
  });

  it('快捷操作拿到的文本已被取代时结束为取消', async () => {
    remoteClipboardMonitor.publish(image);
    await expect(setLocalClipboardFromRemote(undefined, undefined, text)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(localClipboard.setClipboardContent).not.toHaveBeenCalled();
  });

  it('快捷下载拉到纯文本时，取消首页正在下载的图片', async () => {
    const started = deferred<AbortSignal>();
    const finished = deferred<ClipboardContent>();
    mockDownloadData.mockImplementationOnce((_content, _progress, signal) => {
      started.resolve(signal);
      return finished.promise;
    });
    const homepage = downloadRemoteClipboard(image);
    try {
      const signal = await started.promise;
      mockGetClipboard.mockResolvedValueOnce({
        type: 'Text',
        text: 'B',
        hash: 'text-B',
        hasData: false,
      });
      const result = await setLocalClipboardFromRemote();
      expect(result?.text).toBe('B');
      expect(signal.aborted).toBe(true);
      expect(mockGetClipboard).toHaveBeenCalledTimes(1);
      expect(mockDownloadData).toHaveBeenCalledTimes(1);
    } finally {
      finished.resolve(image);
      await homepage;
    }
  });

  it('A → B → A 后，手动请求同内容可加入快捷下载并共享进度', async () => {
    remoteClipboardMonitor.publish(text);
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
    const quick = setLocalClipboardFromRemote(quickProgress);
    const notify = await started.promise;
    const manual = downloadRemoteClipboard(image, manualProgress);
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

  it('首页仍持有无哈希副本时，已知哈希变化会取消同名同尺寸的旧下载', async () => {
    const started = deferred<AbortSignal>();
    const finished = deferred<ClipboardContent>();
    mockDownloadData.mockImplementationOnce((_content, _progress, signal) => {
      started.resolve(signal);
      return finished.promise;
    });
    const download = downloadRemoteClipboard({ ...image, profileHash: undefined });
    try {
      const signal = await started.promise;
      expect(mockDownloadData.mock.calls[0][0].profileHash).toBe(image.profileHash);
      remoteClipboardMonitor.publish({ ...image, profileHash: 'different-bytes' });
      expect(signal.aborted).toBe(true);
    } finally {
      finished.resolve(image);
      await download;
    }
  });

  it.each([undefined, ''])(
    '历史附件清除后，首页可以重新下载服务器上的无哈希附件（%p）',
    async (profileHash) => {
      const remote = { ...image, profileHash };
      const downloaded = { ...image, profileHash: 'locally-calculated', fileUri: 'file:///a.png' };
      remoteClipboardMonitor.publish(remote);
      mockDownloadData.mockResolvedValue(downloaded);
      await expect(downloadRemoteClipboard(remote)).resolves.toEqual(downloaded);

      jest.mocked(clipboardSyncState.getState).mockReturnValueOnce({
        ...clipboardSyncState.getState(),
        remoteContent: { ...downloaded, fileUri: undefined },
      });
      await expect(downloadRemoteClipboard()).resolves.toEqual(downloaded);
      expect(mockDownloadData).toHaveBeenCalledTimes(2);
      expect(mockDownloadData.mock.calls[1][0]).toEqual(remote);
      expect(historyService.getItem).toHaveBeenCalledWith(downloaded.profileHash);
    }
  );

  it.each([false, true])(
    '首页缓存命中时检查查找期间是否重新读取过无哈希附件（%p）',
    async (readAgain) => {
      const remote = { ...image, profileHash: undefined };
      const cached = { ...image, fileUri: 'file:///cached.png', profileHash: 'old-file' };
      remoteClipboardMonitor.publish(remote);
      mockDownloadData.mockResolvedValueOnce(cached);
      await downloadRemoteClipboard(remote);

      const started = deferred<void>();
      const release = deferred<void>();
      jest.mocked(historyService.getItem).mockImplementationOnce(async () => {
        started.resolve();
        await release.promise;
        return createHistoryItem({ ...cached, timestamp: 1 });
      });
      jest.mocked(clipboardSyncState.getState).mockReturnValueOnce({
        ...clipboardSyncState.getState(),
        remoteContent: { ...cached, fileUri: undefined },
      });
      const retry = downloadRemoteClipboard();
      await started.promise;
      if (readAgain) {
        remoteClipboardMonitor.publish({ ...remote });
        mockDownloadData.mockResolvedValueOnce({ ...image, profileHash: 'new-file' });
      } else {
        jest.mocked(File).mockImplementationOnce(() => ({ exists: true }) as File);
      }
      release.resolve();
      if (readAgain) {
        await expect(retry).resolves.toMatchObject({ profileHash: 'new-file' });
        expect(mockDownloadData).toHaveBeenCalledTimes(2);
      } else {
        await expect(retry).resolves.toEqual(cached);
        expect(clipboardSyncState.setRemoteContent).toHaveBeenLastCalledWith(cached);
        expect(mockDownloadData).toHaveBeenCalledTimes(1);
      }
    }
  );

  it('快捷下载新收到的无哈希附件不会借用上一项的哈希', async () => {
    mockGetClipboard.mockResolvedValueOnce({
      type: 'Image',
      text: image.text,
      dataName: image.fileName,
      size: image.fileSize,
      hasData: true,
    });
    mockDownloadData.mockImplementationOnce(async (item) => item);
    await setLocalClipboardFromRemote();
    const [downloaded] = mockDownloadData.mock.calls[0];
    expect(downloaded.profileHash).toBeFalsy();
    await expect(downloadRemoteClipboard(image)).resolves.toBeNull();
    expect(mockDownloadData).toHaveBeenCalledTimes(1);
  });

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

  it('handler 独立运行时，A 收尾后只处理最新的 C', async () => {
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
    } finally {
      release.resolve();
      await Promise.all([first, middle, latest]);
      history.mockImplementation(add);
    }
    expect(recorded).toEqual(['A', 'C']);
    expect(localClipboard.setClipboardContent).toHaveBeenCalledTimes(1);
    expect(localClipboard.setClipboardContent).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'C' }),
      true
    );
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
    const a = receive({ ...text, text: 'A', profileHash: 'text-A' });
    await started.promise;
    const b = receive(text);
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
    remoteClipboardMonitor.publish(next);
    const b = downloadRemoteClipboard(next);
    remoteClipboardMonitor.publish(latest);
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

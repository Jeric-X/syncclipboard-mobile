import { calculateFileHash } from '../utils/hash';

jest.mock('../utils/hash', () => ({
  calculateFileHash: jest.fn().mockResolvedValue('image-bytes'),
}));

import { HistoryTransferQueue } from '../services/history/HistoryTransferQueue';
import type { TransferTask } from '../services/history/HistoryTransferQueue';
import type { IHistoryAPI } from '../api/history';
import { createHistoryItem } from '../types/clipboard';
import type { ClipboardContent } from '../types/clipboard';
import type { ProgressDetail } from '../types/progress';

jest.mock('../storage/HistoryStorage', () => ({
  HistoryStorage: { getInstance: () => mockStorage },
}));
jest.mock('../utils/fileStorage', () => ({
  getHistoryFileDir: () => ({ uri: 'file://history', exists: true }),
}));
jest.mock('../utils/clipboard/convert', () => ({
  historyItemToContent: (item: { type: string; profileHash: string }) => ({
    type: item.type,
    profileHash: item.profileHash,
  }),
  historyItemToDto: jest.fn(),
}));
let mockNextId = 0;
const mockMove = jest.fn();
jest.mock('native-util', () => ({ nativeReplaceFile: (...args: string[]) => mockMove(...args) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => String(++mockNextId) }));
jest.mock('expo-file-system', () => ({
  Paths: { document: { uri: 'file://documents' } },
  Directory: jest.fn((dir: { uri: string }, name: string) => ({
    uri: `${dir.uri}/${name}`,
    create: jest.fn(),
  })),
  File: jest.fn((dir: { uri: string } | string, name?: string) => ({
    uri: typeof dir === 'string' ? dir : `${dir.uri}/${name}`,
  })),
}));

const mockStorage = { getItem: jest.fn(), updateItem: jest.fn().mockResolvedValue(undefined) };

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

async function download(
  size: number | undefined,
  info: ProgressDetail,
  type: ClipboardContent['type'] = 'Image'
) {
  mockStorage.getItem.mockResolvedValue(
    createHistoryItem({
      type,
      profileHash: 'hash',
      text: 'download',
      hasData: true,
      dataName: 'data',
      size,
      timestamp: 0,
    })
  );
  const downloadData = jest.fn<
    ReturnType<IHistoryAPI['downloadData']>,
    Parameters<IHistoryAPI['downloadData']>
  >(async (_profileId, uri, _signal, report) => {
    report?.(info);
    return uri;
  });
  const queue = new HistoryTransferQueue();
  queue.setHistoryAPI({ downloadData } as unknown as IHistoryAPI);
  const snapshots: TransferTask[] = [];
  queue.onTaskStatusChanged((task) => snapshots.push({ ...task }));
  const report = jest.fn();
  const result = await queue.executeImmediateDownload(
    {
      type,
      profileHash: 'hash',
      text: 'download',
      hasData: true,
    },
    report
  );
  expect(result.fileUri).toBe('file://history/data');
  expect(queue.getActiveCount()).toBe(0);
  expect(snapshots.at(-1)?.status).toBe('completed');
  return {
    result,
    task: snapshots.find((task) => task.status === 'running' && task.bytesTransferred > 0)!,
    report,
  };
}

it.each(['Image', 'File'] as const)(
  '下载 %s 缺少响应长度时，用记录大小计算队列和外部回调进度',
  async (type) => {
    const { task, report } = await download(
      32768,
      {
        bytesTransferred: 8192,
        totalBytes: -1,
        progress: -1,
      },
      type
    );
    expect(task).toMatchObject({ bytesTransferred: 8192, totalBytes: 32768, progress: 25 });
    expect(report).toHaveBeenCalledWith({
      bytesTransferred: 8192,
      totalBytes: 32768,
      progress: 0.25,
    });
  }
);

it('响应提供总长度时优先使用，不使用记录大小', async () => {
  const { task, report } = await download(32768, {
    bytesTransferred: 8192,
    totalBytes: 16384,
    progress: 0.5,
  });
  expect(task).toMatchObject({ totalBytes: 16384, progress: 50 });
  expect(report).toHaveBeenCalledWith({ bytesTransferred: 8192, totalBytes: 16384, progress: 0.5 });
});

it.each([undefined, 0, -1, NaN, Infinity])(
  '记录大小为 %s 且缺少响应长度时保留未知进度',
  async (size) => {
    const { task, report } = await download(size, {
      bytesTransferred: 8192,
      totalBytes: -1,
      progress: -1,
    });
    expect(task.progress).toBe(-1);
    expect(report.mock.calls[0][0].progress).toBe(-1);
  }
);

it('记录大小小于实际传输大小时，进度不超出 100%', async () => {
  const { task, report } = await download(4096, {
    bytesTransferred: 8192,
    totalBytes: -1,
    progress: -1,
  });
  expect(task.progress).toBe(100);
  expect(report.mock.calls[0][0].progress).toBe(1);
});

it('keeps early image downloads pending until the history API is bound, then drains them', async () => {
  jest.useFakeTimers();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockStorage.getItem.mockResolvedValue(
    createHistoryItem({
      type: 'Image',
      profileHash: 'early',
      timestamp: 100,
      text: 'image',
      hasData: true,
      dataName: 'image.png',
    })
  );
  const queue = new HistoryTransferQueue();
  const states: string[] = [];
  queue.onTaskStatusChanged((task) => states.push(task.status));
  await queue.start();
  const task = await queue.addDownloadTask('Image-early');
  void task.awaiter.catch(() => {});
  try {
    await jest.advanceTimersByTimeAsync(5000);
    expect(task.status).toBe('pending');
    expect(task.failureCount).toBe(0);
    expect(states).not.toContain('failed');
    const downloadData = jest.fn().mockResolvedValue('file://history/image.png');
    queue.setHistoryAPI({ downloadData } as unknown as IHistoryAPI);
    await jest.advanceTimersByTimeAsync(0);
    await expect(task.awaiter).resolves.toMatchObject({ fileUri: 'file://history/image.png' });
    expect(downloadData).toHaveBeenCalledTimes(1);
  } finally {
    await queue.stop();
    jest.useRealTimers();
  }
});

it('downloaded images retain a byte hash in storage and returned content', async () => {
  const { result } = await download(12, { bytesTransferred: 12, totalBytes: 12, progress: 1 });
  expect(calculateFileHash).toHaveBeenCalledWith(
    expect.stringContaining('file://documents/.history-downloads/'),
    expect.any(AbortSignal)
  );
  expect(mockStorage.updateItem).toHaveBeenCalledWith(
    'hash',
    {
      fileUri: 'file://history/data',
      localClipboardHash: 'image-bytes',
    },
    expect.any(AbortSignal)
  );
  expect(result.localClipboardHash).toBe('image-bytes');
});

it('cancels queued attachments when the account changes', async () => {
  const queue = new HistoryTransferQueue();
  const api = () => ({ downloadData: jest.fn() }) as unknown as IHistoryAPI;
  queue.setHistoryAPI(api());
  const task = await queue.addDownloadTask('Image-old');
  void task.awaiter.catch(() => {});
  queue.setHistoryAPI(api());
  expect(task.abortController.signal.aborted).toBe(true);
  await expect(task.awaiter).rejects.toMatchObject({ name: 'AbortError' });
  expect(queue.getPendingCount()).toBe(0);
});

it('a late result from A cannot complete the same attachment on B or update storage', async () => {
  const content: ClipboardContent = {
    type: 'File',
    profileHash: 'hash',
    text: 'attachment',
    hasData: true,
  };
  mockStorage.getItem.mockResolvedValue(content);
  let finishOld!: (record: { version: number }) => void;
  let finishNew!: (record: { version: number }) => void;
  const oldAPI = {
    getRecord: jest.fn(
      () =>
        new Promise((resolve) => {
          finishOld = resolve;
        })
    ),
  };
  const newAPI = {
    getRecord: jest.fn(
      () =>
        new Promise((resolve) => {
          finishNew = resolve;
        })
    ),
  };
  const queue = new HistoryTransferQueue();
  queue.setHistoryAPI(oldAPI as unknown as IHistoryAPI);
  const oldUpload = queue.executeImmediateUpload(content);
  await new Promise((resolve) => setImmediate(resolve));
  expect(oldAPI.getRecord).toHaveBeenCalledTimes(1);
  queue.setHistoryAPI(newAPI as unknown as IHistoryAPI);
  await expect(oldUpload).rejects.toMatchObject({ name: 'AbortError' });
  const newUpload = queue.executeImmediateUpload(content);
  await new Promise((resolve) => setImmediate(resolve));
  finishOld({ version: 1 });
  await new Promise((resolve) => setImmediate(resolve));
  expect(mockStorage.updateItem).not.toHaveBeenCalled();
  expect(queue.getActiveCount()).toBe(1);
  finishNew({ version: 2 });
  await expect(newUpload).resolves.toMatchObject({ profileHash: 'hash' });
  expect(mockStorage.updateItem).toHaveBeenCalledWith(
    'hash',
    expect.objectContaining({ version: 2 })
  );
});

it('rejects a stale API obtained before enqueue even after switching back to the same account', async () => {
  const api = { getRecord: jest.fn() };
  const queue = new HistoryTransferQueue();
  queue.setHistoryAPI(api as unknown as IHistoryAPI);
  queue.setHistoryAPI(null);
  queue.setHistoryAPI({ getRecord: jest.fn() } as unknown as IHistoryAPI);
  await expect(
    queue.addUploadTask('File-hash', api as unknown as IHistoryAPI)
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(queue.getPendingCount()).toBe(0);
});

it('publishes a replacement while the cancelled native writer is stalled', async () => {
  const content: ClipboardContent = { type: 'File', profileHash: 'hash', text: 'd', hasData: true };
  mockStorage.getItem.mockResolvedValue(content);
  const queue = new HistoryTransferQueue();
  let finish!: () => void;
  const first = {
    downloadData: jest.fn(
      (_id: string, _uri: string) =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    ),
  };
  const second = { downloadData: jest.fn().mockResolvedValue('file://history/data') };
  queue.setHistoryAPI(first as unknown as IHistoryAPI);
  const old = queue.executeImmediateDownload(content);
  await new Promise((resolve) => setImmediate(resolve));
  expect(first.downloadData).toHaveBeenCalledTimes(1);
  queue.setHistoryAPI(second as unknown as IHistoryAPI);
  await expect(old).rejects.toMatchObject({ name: 'AbortError' });
  const current = queue.executeImmediateDownload(content);
  await new Promise((resolve) => setImmediate(resolve));
  expect(second.downloadData).toHaveBeenCalledTimes(1);
  expect(second.downloadData.mock.calls[0][1]).not.toBe(first.downloadData.mock.calls[0][1]);
  await expect(current).resolves.toMatchObject({ fileUri: 'file://history/data' });
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  expect(mockMove).toHaveBeenCalledTimes(1);
  expect(mockStorage.updateItem).toHaveBeenCalledTimes(1);
});

it('lets a joining download stop waiting without interrupting the original transfer', async () => {
  const content: ClipboardContent = { type: 'File', profileHash: 'hash', text: 'd', hasData: true };
  mockStorage.getItem.mockResolvedValue(content);
  const queue = new HistoryTransferQueue();
  let finish!: () => void;
  const downloadData = jest.fn(
    (_id: string, _uri: string, _signal: AbortSignal, _progress: (info: ProgressDetail) => void) =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  queue.setHistoryAPI({ downloadData } as unknown as IHistoryAPI);
  const first = queue.executeImmediateDownload(content);
  await new Promise((resolve) => setImmediate(resolve));
  const reads = mockStorage.getItem.mock.calls.length;
  const controller = new AbortController();
  const report = jest.fn();
  const join = queue.executeImmediateDownload(content, report, controller.signal);
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await expect(join).rejects.toMatchObject({ name: 'AbortError' });
  const [, , signal, progress] = downloadData.mock.calls[0];
  expect(signal.aborted).toBe(false);
  progress({ bytesTransferred: 1, totalBytes: 1, progress: 1 });
  expect(report).not.toHaveBeenCalled();
  expect(mockStorage.getItem).toHaveBeenCalledTimes(reads);
  finish();
  await expect(first).resolves.toMatchObject({ profileHash: 'hash' });
});

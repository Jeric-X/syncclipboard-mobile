import { RecordNotFoundError } from '@/errors';
import { calculateFileHash } from '@/utils/hash';

jest.mock('@/utils/hash', () => ({
  calculateFileHash: jest.fn().mockResolvedValue('image-bytes'),
}));

import { HistoryTransferQueue } from '@/services/history/HistoryTransferQueue';
import type { TransferTask } from '@/services/history/HistoryTransferQueue';
import type { IHistoryAPI } from '@/api/history';
import { createHistoryItem } from '@/types/clipboard';
import type { ClipboardContent } from '@/types/clipboard';
import type { ProgressDetail } from '@/types/progress';

jest.mock('@/storage/HistoryStorage', () => ({
  HistoryStorage: { getInstance: () => mockStorage },
}));
jest.mock('@/utils/fileStorage', () => ({
  getHistoryFileDir: () => ({ uri: 'file://history', exists: true }),
}));
jest.mock('@/utils/clipboard/convert', () => ({
  historyItemToContent: (item: { type: string; profileHash: string }) => ({
    type: item.type,
    profileHash: item.profileHash,
  }),
  historyItemToDto: jest.fn(),
}));
jest.mock('expo-file-system', () => ({
  File: jest.fn((dir: { uri: string }, name: string) => ({ uri: `${dir.uri}/${name}` })),
}));

const mockStorage = {
  getItem: jest.fn(),
  updateItem: jest.fn().mockResolvedValue(undefined),
  updateSyncStatus: jest.fn(),
};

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
  expect(calculateFileHash).toHaveBeenCalledWith('file://history/data', expect.any(AbortSignal));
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

const item = createHistoryItem({
  type: 'File',
  hasData: true,
  profileHash: 'same',
  text: 'file',
  fileUri: 'file://source',
  timestamp: 1,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('clearing the queue cancels an upload, a pending download and a delayed retry', async () => {
  mockStorage.getItem.mockResolvedValue(item);
  jest.useFakeTimers();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const oldUpload = deferred<void>();
  const started = deferred<AbortSignal>();
  const api = {
    getRecord: jest.fn().mockRejectedValue(new RecordNotFoundError('same')),
    uploadRecord: jest.fn((_dto, _uri, signal: AbortSignal) => {
      started.resolve(signal);
      return oldUpload.promise;
    }),
    downloadData: jest.fn().mockRejectedValue(new Error('offline')),
  };
  const queue = new HistoryTransferQueue({ maxConcurrency: 1 });
  try {
    queue.setHistoryAPI(api as unknown as IHistoryAPI);
    await queue.start();
    const retry = await queue.addDownloadTask('File-retry');
    await expect(retry.awaiter).rejects.toThrow();
    expect(retry.status).toBe('waitForRetry');
    const active = await queue.addUploadTask('File-same');
    const signal = await started.promise;
    const pending = await queue.addDownloadTask('File-pending');

    queue.setHistoryAPI(null);
    expect(signal.aborted).toBe(true);
    expect([active.status, pending.status, retry.status]).toEqual([
      'cancelled',
      'cancelled',
      'cancelled',
    ]);
    await expect(active.awaiter).rejects.toMatchObject({ name: 'AbortError' });
    await expect(pending.awaiter).rejects.toMatchObject({ name: 'AbortError' });

    const newUpload = deferred<void>();
    const newStarted = deferred<void>();
    queue.setHistoryAPI({
      ...api,
      uploadRecord: () => {
        newStarted.resolve();
        return newUpload.promise;
      },
    } as unknown as IHistoryAPI);
    const replacement = await queue.addUploadTask('File-same');
    await newStarted.promise;
    oldUpload.resolve();
    await jest.advanceTimersByTimeAsync(5000);
    expect(queue.getActiveTasks()).toEqual([replacement]);
    expect(queue.getPendingCount()).toBe(0);
    expect(mockStorage.updateSyncStatus).not.toHaveBeenCalled();
    expect(api.downloadData).toHaveBeenCalledTimes(1);
    newUpload.resolve();
    await expect(replacement.awaiter).resolves.toMatchObject({ profileHash: 'same' });
  } finally {
    await queue.stop();
    jest.useRealTimers();
    jest.restoreAllMocks();
  }
});

test('a replacement download waits for the old native writer to finish cleanup', async () => {
  mockStorage.getItem.mockResolvedValue(item);
  const queue = new HistoryTransferQueue();
  const started = deferred<void>();
  const released = deferred<string>();
  const first = jest.fn(() => {
    started.resolve();
    return released.promise;
  });
  const second = jest.fn().mockResolvedValue('file://history/file');
  queue.setHistoryAPI({ downloadData: first } as unknown as IHistoryAPI);
  const old = queue.executeImmediateDownload(item);
  await started.promise;
  queue.setHistoryAPI(null);
  await expect(old).rejects.toMatchObject({ name: 'AbortError' });
  queue.setHistoryAPI({ downloadData: second } as unknown as IHistoryAPI);
  const fresh = queue.executeImmediateDownload(item);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(second).not.toHaveBeenCalled();
  released.resolve('file://history/file');
  await expect(fresh).resolves.toMatchObject({ profileHash: 'same' });
  expect(second).toHaveBeenCalledTimes(1);
  expect(mockStorage.updateItem).toHaveBeenCalledTimes(1);
});

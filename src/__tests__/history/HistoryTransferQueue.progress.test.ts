import { RecordNotFoundError, SyncConflictError } from '@/errors';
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
jest.mock('expo-file-system', () => ({
  File: jest.fn((dir: { uri: string }, name: string) => ({ uri: `${dir.uri}/${name}` })),
}));

const capabilities = { historyTitle: true, historyTags: true };
const getHistoryCapabilities = async () => capabilities;

const mockStorage = {
  getItem: jest.fn(),
  updateItem: jest.fn().mockResolvedValue(undefined),
  mergeRemoteHistory: jest.fn(),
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
  const result = await queue.enqueue(`${type}-hash`, 'download', 'download', { progress: report })
    .task.awaiter;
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
  const task = queue.enqueue('Image-early', 'download', 'Image-early').task;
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
    getHistoryCapabilities,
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
    const retry = queue.enqueue('File-retry', 'download', 'File-retry').task;
    await expect(retry.awaiter).rejects.toThrow();
    expect(retry.status).toBe('waitForRetry');
    const active = queue.enqueue('File-same', 'upload', 'File-same').task;
    const signal = await started.promise;
    const pending = queue.enqueue('File-pending', 'download', 'File-pending').task;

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
        return newUpload.promise.then(() => ({ hash: 'same', type: 'File' }));
      },
    } as unknown as IHistoryAPI);
    const replacement = queue.enqueue('File-same', 'upload', 'File-same').task;
    await newStarted.promise;
    oldUpload.resolve();
    await jest.advanceTimersByTimeAsync(5000);
    expect(queue.getActiveTasks()).toEqual([replacement]);
    expect(queue.getPendingCount()).toBe(0);
    expect(mockStorage.mergeRemoteHistory).not.toHaveBeenCalled();
    expect(api.downloadData).toHaveBeenCalledTimes(1);
    newUpload.resolve();
    await expect(replacement.awaiter).resolves.toMatchObject({ profileHash: 'same' });
  } finally {
    await queue.stop();
    jest.useRealTimers();
    jest.restoreAllMocks();
  }
});

test('删除前只取消该记录的传输，并等待已开始的任务退出', async () => {
  mockStorage.getItem.mockResolvedValue(item);
  const started = deferred<AbortSignal>();
  const finished = deferred<void>();
  const queue = new HistoryTransferQueue();
  queue.setHistoryAPI({
    getHistoryCapabilities,
    getRecord: jest.fn().mockRejectedValue(new RecordNotFoundError('same')),
    uploadRecord: (_dto: unknown, _uri: string, signal: AbortSignal) => {
      started.resolve(signal);
      return finished.promise;
    },
  } as unknown as IHistoryAPI);
  const upload = queue.enqueue('File-same', 'upload', 'same', {}).task;
  const signal = await started.promise;
  const pending = queue.enqueue('File-same', 'download', 'same').task;
  const other = queue.enqueue('File-other', 'upload', 'other').task;
  let done = false;
  const cancelled = queue.cancelProfileTransfers('File-same').then(() => {
    done = true;
  });
  expect(signal.aborted).toBe(true);
  await expect(pending.awaiter).rejects.toMatchObject({ name: 'AbortError' });
  expect(done).toBe(false);
  expect(other.status).toBe('pending');
  finished.resolve();
  await cancelled;
  await expect(upload.awaiter).rejects.toMatchObject({ name: 'AbortError' });
  expect(mockStorage.mergeRemoteHistory).not.toHaveBeenCalled();
  queue.clearQueue();
});

test.each(['existing', 'created', 'conflict'])(
  '附件上传合并服务器标题和标签（%s）',
  async (entry) => {
    mockStorage.getItem.mockResolvedValue({ ...item, title: 'local', tags: ['local'] });
    const remote = {
      hash: 'same',
      type: 'File',
      hasData: true,
      title: 'server',
      tags: [],
      version: 2,
    } as const;
    const getRecord = jest
      .fn()
      .mockResolvedValue(entry === 'existing' ? remote : { isDeleted: true });
    const uploadRecord = jest.fn().mockResolvedValue(remote);
    if (entry === 'conflict') {
      uploadRecord.mockRejectedValueOnce(
        new SyncConflictError('conflict', { ...remote, tags: [] })
      );
    }
    const queue = new HistoryTransferQueue();
    queue.setHistoryAPI({
      getHistoryCapabilities,
      getRecord,
      uploadRecord,
    } as unknown as IHistoryAPI);
    try {
      await queue.start();
      await queue.enqueue('File-same', 'upload', 'same').task.awaiter;
      expect(uploadRecord).toHaveBeenCalledTimes(entry === 'existing' ? 0 : 1);
      if (entry !== 'existing') {
        expect(uploadRecord.mock.calls[0][0]).toMatchObject({ title: 'local', tags: ['local'] });
      }
      expect(mockStorage.mergeRemoteHistory).toHaveBeenCalledWith(
        [expect.objectContaining({ profileHash: 'SAME', title: 'server', tags: [], version: 2 })],
        expect.anything(),
        { sent: expect.objectContaining({ title: 'local' }), capabilities }
      );
    } finally {
      await queue.stop();
    }
  }
);

test.each([
  { isDeleted: true, hasData: true },
  { isDeleted: false, hasData: false },
])('附件冲突返回不可用的记录时不发布或删除本地文件 $isDeleted/$hasData', async (flags) => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockStorage.getItem.mockResolvedValue(item);
  const conflict = new SyncConflictError('conflict', { type: 'File', hash: 'same', ...flags });
  const queue = new HistoryTransferQueue({ maxConsecutiveFailures: 1 });
  queue.setHistoryAPI({
    getHistoryCapabilities,
    getRecord: jest.fn().mockRejectedValue(new RecordNotFoundError('same')),
    uploadRecord: jest.fn().mockRejectedValue(conflict),
  } as unknown as IHistoryAPI);
  try {
    await queue.start();
    await expect(queue.enqueue('File-same', 'upload', 'same').task.awaiter).rejects.toBeInstanceOf(
      SyncConflictError
    );
    expect(mockStorage.mergeRemoteHistory).not.toHaveBeenCalled();
  } finally {
    await queue.stop();
  }
});

test('短文本上传命中已有记录时合并标题，无需附件', async () => {
  mockStorage.getItem.mockResolvedValue({
    ...item,
    type: 'Text',
    fileUri: undefined,
    hasData: false,
  });
  const remote = { type: 'Text', hash: 'same', title: 'server', hasData: false };
  const queue = new HistoryTransferQueue({ maxConsecutiveFailures: 1 });
  queue.setHistoryAPI({
    getHistoryCapabilities,
    getRecord: jest.fn().mockResolvedValue(remote),
  } as unknown as IHistoryAPI);
  try {
    await queue.start();
    await queue.enqueue('Text-same', 'upload', 'same').task.awaiter;
    expect(mockStorage.mergeRemoteHistory).toHaveBeenCalledWith(
      [expect.objectContaining({ profileHash: 'SAME', title: 'server', hasData: false })],
      expect.anything(),
      expect.objectContaining({ capabilities })
    );
  } finally {
    await queue.stop();
  }
});

test.each(['File', 'Group'] as const)(
  '无版本的 %s 上传冲突不伪造同版本，文件组不能发布本地 ZIP 摘要',
  async (type) => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockStorage.getItem.mockResolvedValue({ ...item, type, version: 9 });
    const conflict = new SyncConflictError('conflict', {
      type,
      hash: 'same',
      hasData: true,
      tags: ['remote'],
    });
    const queue = new HistoryTransferQueue();
    queue.setHistoryAPI({
      getHistoryCapabilities,
      getRecord: jest.fn().mockRejectedValue(new RecordNotFoundError('same')),
      uploadRecord: jest.fn().mockRejectedValue(conflict),
    } as unknown as IHistoryAPI);
    try {
      await queue.start();
      const task = queue.enqueue(type + '-same', 'upload', 'same').task;
      const upload = task.awaiter;
      if (type === 'Group') {
        await expect(upload).rejects.toBe(conflict);
        expect(task.status).toBe('failed');
      } else {
        await expect(upload).resolves.toMatchObject({ type });
      }
      expect(mockStorage.mergeRemoteHistory.mock.calls[0][0][0]).toMatchObject({
        version: 0,
        tags: ['remote'],
      });
    } finally {
      await queue.stop();
    }
  }
);

test('远端附件可用但标签非法时不改写本地记录，也不重传文件', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockStorage.getItem.mockResolvedValue(item);
  const queue = new HistoryTransferQueue({ maxConsecutiveFailures: 1 });
  const uploadRecord = jest.fn();
  queue.setHistoryAPI({
    getHistoryCapabilities,
    getRecord: jest
      .fn()
      .mockResolvedValue({ hash: 'same', type: 'File', hasData: true, tags: [' '] }),
    uploadRecord,
  } as unknown as IHistoryAPI);
  try {
    await queue.start();
    await expect(queue.enqueue('File-same', 'upload', 'same').task.awaiter).resolves.toMatchObject({
      type: 'File',
    });
    expect(uploadRecord).not.toHaveBeenCalled();
    expect(mockStorage.mergeRemoteHistory).not.toHaveBeenCalled();
  } finally {
    await queue.stop();
  }
});

test.each(['created', 'conflict'])(
  '手动上传无附件的纯文本允许服务器返回 hasData=false (%s)',
  async (entry) => {
    const text = createHistoryItem({
      type: 'Text',
      text: 'hello',
      hasData: false,
      profileHash: 'same',
      title: 'greeting',
      timestamp: 1,
    });
    mockStorage.getItem.mockResolvedValue(text);
    const remote = {
      type: 'Text',
      text: 'hello',
      hasData: false,
      hash: 'same',
      version: 2,
    } as const;
    const uploadRecord = jest.fn().mockResolvedValue(remote);
    if (entry === 'conflict') {
      uploadRecord.mockRejectedValueOnce(new SyncConflictError('conflict', remote));
    }
    const queue = new HistoryTransferQueue({ maxConsecutiveFailures: 1 });
    queue.setHistoryAPI({
      getHistoryCapabilities,
      getRecord: jest.fn().mockRejectedValue(new RecordNotFoundError('same')),
      uploadRecord,
    } as unknown as IHistoryAPI);
    try {
      await queue.start();
      await queue.enqueue('Text-same', 'upload', 'hello').task.awaiter;
      expect(uploadRecord).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'hello', hasData: false, title: 'greeting' }),
        undefined,
        expect.anything(),
        expect.any(Function)
      );
      expect(mockStorage.mergeRemoteHistory).toHaveBeenCalledWith(
        [expect.objectContaining({ type: 'Text', version: 2 })],
        expect.anything(),
        { sent: text, capabilities }
      );
    } finally {
      await queue.stop();
    }
  }
);

test('记录详情能恢复仍在排队的传输，取消后不再返回', () => {
  const queue = new HistoryTransferQueue();
  const { task } = queue.enqueue('File-test', 'download', 'sample');
  expect(queue.getProfileTask('File-TEST')).toBe(task);
  queue.cancelTask('File-test', 'download');
  expect(queue.getProfileTask('File-test')).toBeUndefined();
});

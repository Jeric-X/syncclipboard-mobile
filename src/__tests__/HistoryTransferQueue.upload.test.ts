import { HistoryTransferQueue } from '@/services/history/HistoryTransferQueue';
import { RecordNotFoundError } from '@/errors';
import { DEFAULT_APP_CONFIG } from '@/types/storage';
import type { IHistoryAPI } from '@/api/history';
import type { ClipboardContent } from '@/types/clipboard';
import { configService } from '@/services/ConfigService';

const mockStartup: { request?: () => Promise<void> } = {};
const mockCoordinator = { isRunning: jest.fn(), refresh: jest.fn() };
jest.mock('@/longRunningTask/appTaskCoordinator', () => ({
  getAppTaskCoordinator: () => mockCoordinator,
  get appRuntimeStartup() {
    return mockStartup;
  },
}));
jest.mock('@/services/ConfigService', () => ({
  configService: { getConfig: jest.fn(), subscribe: jest.fn(() => () => {}) },
}));
jest.mock('@/storage/HistoryStorage', () => ({
  HistoryStorage: { getInstance: () => mockStorage },
}));
const mockStorage = { getItem: jest.fn(), updateSyncStatus: jest.fn() };
const server = { type: 'syncclipboard', url: 'https://a.test' } as const;
const config = {
  ...DEFAULT_APP_CONFIG,
  enableHistorySync: true,
  servers: [server],
  activeServerIndex: 0,
};
const content: ClipboardContent = {
  type: 'Image',
  profileHash: 'abc',
  text: 'image',
  hasData: true,
  fileUri: 'file:///image.png',
};
const api = {
  getRecord: jest.fn().mockRejectedValue(new RecordNotFoundError('Image-abc')),
  uploadRecord: jest.fn(),
};
const historyAPI = api as unknown as IHistoryAPI;
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
let queue: HistoryTransferQueue;

beforeEach(() => {
  jest.clearAllMocks();
  mockStartup.request = undefined;
  mockCoordinator.isRunning.mockReturnValue(false);
  jest.mocked(configService.getConfig).mockResolvedValue(config);
  mockStorage.getItem.mockResolvedValue({ ...content, timestamp: 0 });
  queue = new HistoryTransferQueue();
});
afterEach(async () => {
  await queue.stop();
});

it.each(['Text', 'Image', 'File', 'Group'] as const)(
  'waits inside the queue for an immediate %s upload',
  async (type) => {
    const upload = queue.executeImmediateUpload({ ...content, type }, undefined, undefined, server);
    const result = expect(upload).resolves.toBeDefined();
    await flush();
    expect(api.getRecord).not.toHaveBeenCalled();
    queue.setHistoryAPI(historyAPI, server);
    await result;
    expect(api.uploadRecord).toHaveBeenCalledTimes(1);
  }
);

it('accepts history-page uploads without a readiness check by the caller', async () => {
  const adding = queue.addUploadTask('Image-abc');
  await flush();
  queue.setHistoryAPI(historyAPI, server);
  await queue.start();
  const task = await adding;
  await task.awaiter;
  expect(api.uploadRecord).toHaveBeenCalledTimes(1);
});

it('cancels only the caller that aborted before binding', async () => {
  const controller = new AbortController();
  const cancelled = expect(
    queue.executeImmediateUpload(content, undefined, controller.signal, server)
  ).rejects.toMatchObject({ name: 'AbortError' });
  const successful = queue.executeImmediateUpload(content, undefined, undefined, server);
  await flush();
  controller.abort();
  await cancelled;
  queue.setHistoryAPI(historyAPI, server);
  await successful;
  expect(api.uploadRecord).toHaveBeenCalledTimes(1);
});

it('cancels an upload when the selected server changes while waiting', async () => {
  const result = expect(
    queue.executeImmediateUpload(content, undefined, undefined, server)
  ).rejects.toMatchObject({ name: 'AbortError' });
  await flush();
  const other = { ...server, url: 'https://b.test' };
  jest.mocked(configService.getConfig).mockResolvedValue({ ...config, servers: [other] });
  for (const [notify] of jest.mocked(configService.subscribe).mock.calls)
    notify({ ...config, servers: [other] });
  queue.setHistoryAPI(historyAPI, other);
  await result;
  expect(api.getRecord).not.toHaveBeenCalled();
});

it('stopping the queue releases a waiting upload', async () => {
  const result = expect(
    queue.executeImmediateUpload(content, undefined, undefined, server)
  ).rejects.toMatchObject({ name: 'AbortError' });
  await flush();
  await queue.stop();
  await result;
  expect(api.getRecord).not.toHaveBeenCalled();
});

it('does not use the previous binding while switching to the selected server', async () => {
  const stale = { getRecord: jest.fn(), uploadRecord: jest.fn() };
  queue.setHistoryAPI(stale as unknown as IHistoryAPI, { ...server, url: 'https://previous.test' });
  const upload = queue.executeImmediateUpload(content, undefined, undefined, server);
  await flush();
  expect(stale.getRecord).not.toHaveBeenCalled();
  queue.setHistoryAPI(historyAPI, server);
  await upload;
  expect(api.uploadRecord).toHaveBeenCalledTimes(1);
});

it('reports a missing binding after startup finishes and accepts a later upload', async () => {
  mockStartup.request = jest.fn().mockResolvedValue(undefined);
  await expect(queue.executeImmediateUpload(content)).rejects.toThrow(
    'History API not initialized'
  );
  queue.setHistoryAPI(historyAPI, server);
  await queue.executeImmediateUpload(content);
  expect(api.uploadRecord).toHaveBeenCalledTimes(1);
});

it('waits through a slow but healthy runtime startup', async () => {
  jest.useFakeTimers();
  try {
    let finish!: () => void;
    mockStartup.request = () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      });
    const upload = queue.executeImmediateUpload(content);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(api.getRecord).not.toHaveBeenCalled();
    queue.setHistoryAPI(historyAPI, server);
    finish();
    await upload;
    expect(api.uploadRecord).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

it('drops a submission stopped while its config is loading', async () => {
  let finish!: (value: typeof config) => void;
  jest.mocked(configService.getConfig).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const cancelled = expect(queue.executeImmediateUpload(content)).rejects.toMatchObject({
    name: 'AbortError',
  });
  await queue.stop();
  queue.setHistoryAPI(historyAPI, server);
  finish(config);
  await cancelled;
  expect(api.getRecord).not.toHaveBeenCalled();
});

it('retries a failed binding once for concurrent submissions', async () => {
  mockCoordinator.isRunning.mockReturnValue(true);
  let finish!: () => void;
  mockCoordinator.refresh.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  const first = queue.executeImmediateUpload(content);
  const second = queue.executeImmediateUpload(content);
  await flush();
  expect(mockCoordinator.refresh).toHaveBeenCalledTimes(1);
  queue.setHistoryAPI(historyAPI, server);
  finish();
  await Promise.all([first, second]);
  expect(api.uploadRecord).toHaveBeenCalledTimes(1);
});

it('does not send file bytes after the binding changes during lookup', async () => {
  queue.setHistoryAPI(historyAPI, server);
  let fail!: (error: Error) => void;
  api.getRecord.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      })
  );
  const upload = expect(queue.executeImmediateUpload(content)).rejects.toMatchObject({
    name: 'AbortError',
  });
  await flush();
  queue.setHistoryAPI({} as IHistoryAPI, { ...server, url: 'https://other.test' });
  fail(new RecordNotFoundError('Image-abc'));
  await upload;
  expect(api.uploadRecord).not.toHaveBeenCalled();
  expect(mockStorage.updateSyncStatus).not.toHaveBeenCalled();
});

it('cancels while the configuration read is still pending', async () => {
  let finish!: (value: typeof config) => void;
  jest.mocked(configService.getConfig).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const controller = new AbortController();
  const cancelled = expect(
    queue.executeImmediateUpload(content, undefined, controller.signal)
  ).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  await cancelled;
  finish(config);
  expect(api.getRecord).not.toHaveBeenCalled();
});

it('cancels if the account changes while preparing the local file before rebinding', async () => {
  queue.setHistoryAPI(historyAPI, server);
  let finish!: (item: ClipboardContent) => void;
  mockStorage.getItem.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const cancelled = expect(
    queue.executeImmediateUpload(content, undefined, undefined, server)
  ).rejects.toMatchObject({ name: 'AbortError' });
  await flush();
  jest
    .mocked(configService.getConfig)
    .mockResolvedValue({ ...config, servers: [{ ...server, username: 'other' }] });
  finish(content);
  await cancelled;
  expect(api.getRecord).not.toHaveBeenCalled();
});

it('a late cancellation cannot hide the replacement upload for the same profile', async () => {
  queue.setHistoryAPI(historyAPI, server);
  let oldLookup!: (error: Error) => void;
  api.getRecord.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        oldLookup = reject;
      })
  );
  const oldResult = expect(queue.executeImmediateUpload(content)).rejects.toMatchObject({
    name: 'AbortError',
  });
  const states: string[] = [];
  queue.onTaskStatusChanged((task) => states.push(task.status));
  await flush();
  const other = { ...server, url: 'https://other.test' };
  const configB = { ...config, servers: [other] };
  jest.mocked(configService.getConfig).mockResolvedValue(configB);
  let newLookup!: (error: Error) => void;
  const apiB = {
    getRecord: jest.fn(
      () =>
        new Promise((_, reject) => {
          newLookup = reject;
        })
    ),
    uploadRecord: jest.fn(),
  };
  queue.setHistoryAPI(apiB as unknown as IHistoryAPI, other);
  const newUpload = queue.executeImmediateUpload(content, undefined, undefined, other);
  await flush();
  oldLookup(new RecordNotFoundError('Image-abc'));
  await oldResult;
  expect(states.at(-1)).toBe('running');
  newLookup(new RecordNotFoundError('Image-abc'));
  await newUpload;
  expect(apiB.uploadRecord).toHaveBeenCalledTimes(1);
  expect(api.uploadRecord).not.toHaveBeenCalled();
});

it('drops a queued upload when another backend is selected before dispatch', async () => {
  queue.setHistoryAPI(historyAPI, server);
  const task = await queue.addUploadTask('Image-abc');
  jest
    .mocked(configService.getConfig)
    .mockResolvedValue({ ...config, servers: [{ type: 'webdav', url: 'https://dav.test' }] });
  const result = expect(task.awaiter).rejects.toMatchObject({ name: 'AbortError' });
  await queue.start();
  await result;
  expect(api.getRecord).not.toHaveBeenCalled();
  expect(api.uploadRecord).not.toHaveBeenCalled();
});

it('a replacement server gets its own attempt when the previous binding is still recovering', async () => {
  mockCoordinator.isRunning.mockReturnValue(true);
  let finishA!: () => void;
  let finishB!: () => void;
  mockCoordinator.refresh
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishA = resolve;
        })
    )
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishB = resolve;
        })
    );
  const a = expect(
    queue.executeImmediateUpload(content, undefined, undefined, server)
  ).rejects.toMatchObject({ name: 'AbortError' });
  await flush();
  const other = { ...server, url: 'https://b.test' };
  const configB = { ...config, servers: [other] };
  jest.mocked(configService.getConfig).mockResolvedValue(configB);
  for (const [notify] of jest.mocked(configService.subscribe).mock.calls) notify(configB);
  const b = queue.executeImmediateUpload(content, undefined, undefined, other);
  await a;
  await flush();
  finishA();
  await flush();
  const secondB = queue.executeImmediateUpload(content, undefined, undefined, other);
  await flush();
  expect(mockCoordinator.refresh).toHaveBeenCalledTimes(2);
  queue.setHistoryAPI(historyAPI, other);
  finishB();
  await Promise.all([b, secondB]);
  expect(api.uploadRecord).toHaveBeenCalledTimes(1);
});

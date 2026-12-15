import type { ClipboardContent } from '@/types/clipboard';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { getClientService } from '@/services/client/ClientService';
import { historySyncTask } from '@/longRunningTask/HistorySyncTask';
import { getAPIClient, subscribeActiveClientChange } from '@/services/ClientFactory';
import { resetHistorySyncService } from '@/services/history/HistorySyncService';
import { historyService } from '@/services/history/HistoryService';
import { DEFAULT_APP_CONFIG } from '@/types/storage';
import { configService } from '@/services/ConfigService';
import {
  downloadForSyncClipboard,
  uploadForSyncClipboard,
} from '@/services/client/SyncClipboardClient';
import { downloadRemoteClipboard, setRemoteClipboard } from '@/services/sync/ClipboardSyncActions';

const mockReadCursor = jest.fn();
const mockResetCursor = jest.fn();
const mockQueue = {
  start: jest.fn(),
  stop: jest.fn(),
  enqueue: jest.fn(),
  setHistoryAPI: jest.fn(),
};

jest.mock('@/services/ConfigService', () => ({
  configService: {
    getActiveServer: jest.fn(),
    getConfig: jest.fn(),
    getModule: () => ({ enableHistorySync: true }),
    subscribeModule: () => () => {},
  },
}));
jest.mock('@/api/clients/SyncClipboardClient', () => ({ SyncClipboardClient: jest.fn() }));
jest.mock('@/services/ClientFactory', () => ({
  getAPIClient: jest.fn(),
  subscribeActiveClientChange: jest.fn(() => () => {}),
}));
jest.mock('@/storage/HistoryStorage', () => ({
  HistoryStorage: {
    getInstance: () => ({
      getLastSyncTime: mockReadCursor,
      setLastSyncTime: mockResetCursor,
      getAllItemsIncludingDeleted: async () => [],
      getNeedSyncItems: async () => [],
      getLocalOnlyItems: async () => [],
      cleanupExpiredSoftDeletes: async () => 0,
    }),
  },
}));
jest.mock('@/services/history/HistoryTransferQueue', () => ({
  getHistoryTransferQueue: () => mockQueue,
}));
jest.mock('@/services/history/HistoryService', () => ({
  historyService: {
    addItem: jest.fn(),
    addLocalContent: jest.fn(),
    getItem: jest.fn(),
    addChangeCallback: jest.fn(),
    removeChangeCallback: jest.fn(),
  },
}));
jest.mock('@/services/sync/RemoteClipboardMonitor', () => ({
  remoteClipboardMonitor: { addCallback: jest.fn(), markUploaded: jest.fn() },
}));
jest.mock('@/services/clipboard/ClipboardMonitor', () => ({
  clipboardMonitor: { addCallback: jest.fn() },
}));
jest.mock('@/services/clipboard/LocalClipboard', () => ({ localClipboard: {} }));
jest.mock('@/services/client/StorageClient', () => ({
  uploadForStorage: jest.fn(),
  downloadForStorage: jest.fn(),
}));

const notifyClipboardActions = jest.mocked(subscribeActiveClientChange).mock.calls[0][0];

function replaceClient(client: SyncClipboardClient) {
  notifyClipboardActions(client);
  jest.mocked(subscribeActiveClientChange).mock.lastCall?.[0](client);
}

const server = { type: 'syncclipboard', url: 'https://sync.example.com' } as const;
const content: ClipboardContent = {
  type: 'Image',
  text: 'demo.png',
  hasData: true,
  profileHash: 'abc',
};
const downloaded = { ...content, fileUri: 'file:///tmp/demo.png' };

function makeClient(url: string) {
  return Object.assign(new SyncClipboardClient({ baseURL: url }), {
    subscribeRemoteHistoryChanged: () => () => {},
    queryRecords: async () => [],
    putClipboard: jest.fn(),
  });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let initialClient: SyncClipboardClient;

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(subscribeActiveClientChange).mockReturnValue(() => {});
  mockQueue.stop.mockResolvedValue(undefined);
  mockReadCursor.mockResolvedValue(null);
  initialClient = makeClient(server.url);
  jest.mocked(getAPIClient).mockResolvedValue(initialClient);
  jest.mocked(configService.getActiveServer).mockResolvedValue(server);
  jest
    .mocked(configService.getConfig)
    .mockResolvedValue({ ...DEFAULT_APP_CONFIG, enableHistorySync: true });
});

afterEach(async () => {
  await historySyncTask.stop();
  await resetHistorySyncService();
});

function pauseBinding() {
  const binding = deferred();
  mockReadCursor.mockReturnValueOnce(binding.promise);
  const starting = historySyncTask.start();
  return async () => {
    binding.resolve();
    await starting;
  };
}

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

it.each(['Text', 'Image', 'File', 'Group'] as const)(
  'waits before uploading an attachment of type %s',
  async (type) => {
    const finish = pauseBinding();
    const attachment = { ...content, type };
    const { signal } = new AbortController();
    const progress = jest.fn();
    mockQueue.enqueue.mockReturnValue({
      task: { awaiter: Promise.resolve(attachment) },
      reused: false,
    });
    const upload = uploadForSyncClipboard(attachment, initialClient, progress, signal);
    await nextTurn();
    expect(mockQueue.enqueue).not.toHaveBeenCalled();
    await finish();
    await expect(upload).resolves.toBe(attachment);
    expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
    expect(mockQueue.enqueue).toHaveBeenCalledWith(`${type}-abc`, 'upload', attachment.text, {
      progress,
      signal,
    });
  }
);

it('waits before submitting an immediate attachment download', async () => {
  const finish = pauseBinding();
  const progress = jest.fn();
  const { signal } = new AbortController();
  mockQueue.enqueue.mockReturnValue({
    task: { awaiter: Promise.resolve(downloaded) },
    reused: false,
  });
  const download = downloadForSyncClipboard(content, server, progress, signal);
  await nextTurn();
  expect(mockQueue.enqueue).not.toHaveBeenCalled();
  await finish();
  await expect(download).resolves.toBe(downloaded);
  expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
  expect(mockQueue.enqueue).toHaveBeenCalledWith('Image-abc', 'download', content.text, {
    progress,
    signal,
  });
});

it.each(['upload', 'download'] as const)('cancels %s while the binding continues', async (type) => {
  const finish = pauseBinding();
  const controller = new AbortController();
  const pending =
    type === 'upload'
      ? uploadForSyncClipboard(content, initialClient, undefined, controller.signal)
      : downloadForSyncClipboard(content, server, undefined, controller.signal);
  await nextTurn();
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await finish();
  expect(mockQueue.enqueue).not.toHaveBeenCalled();
});

it.each(['upload', 'download'] as const)(
  'does not send a pending clipboard %s to a different server selected during startup',
  async (type) => {
    const finish = pauseBinding();
    const pending =
      type === 'upload'
        ? setRemoteClipboard(content, new AbortController().signal)
        : downloadRemoteClipboard(content);
    const cancelled =
      type === 'upload'
        ? expect(pending).rejects.toMatchObject({ name: 'AbortError' })
        : expect(pending).resolves.toBeNull();
    await nextTurn();
    const replacement = makeClient('https://second.test');
    replaceClient(replacement);
    await finish();
    await cancelled;
    expect(mockQueue.enqueue).not.toHaveBeenCalled();
  }
);

test('a clipboard upload cannot enter a replacement history queue without a caller signal', async () => {
  const original = makeClient(server.url);
  const replacement = makeClient('https://second.test');
  jest.mocked(getAPIClient).mockResolvedValue(original);
  mockQueue.enqueue.mockReturnValue({ task: { awaiter: Promise.resolve(content) }, reused: false });
  const finish = pauseBinding();
  const pending = getClientService().setRemoteClipboard(content);
  const outcome = pending.catch((error: unknown) => error);
  await nextTurn();
  jest.mocked(getAPIClient).mockResolvedValue(replacement);
  replaceClient(replacement);
  await finish();
  expect(await outcome).toMatchObject({ name: 'AbortError' });
  expect(mockQueue.enqueue).not.toHaveBeenCalled();
  expect(original.putClipboard).not.toHaveBeenCalled();
  expect(replacement.putClipboard).not.toHaveBeenCalled();
  await getClientService().setRemoteClipboard(content);
  expect(mockQueue.setHistoryAPI).toHaveBeenLastCalledWith(replacement);
  expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
  expect(replacement.putClipboard).toHaveBeenCalledTimes(1);
});

test('a download rechecks the binding after saving its local history record', async () => {
  await historySyncTask.start();
  const saving = deferred();
  const saved = deferred();
  jest.mocked(historyService.addItem).mockImplementationOnce(async (item) => {
    saving.resolve();
    await saved.promise;
    return item;
  });
  const binding = deferred();
  mockReadCursor.mockReturnValueOnce(binding.promise);
  mockQueue.enqueue.mockReturnValue({
    task: { awaiter: Promise.resolve(downloaded) },
    reused: false,
  });
  const download = downloadForSyncClipboard(content, server);
  await saving.promise;
  const current = makeClient('https://second.test');
  replaceClient(current);
  saved.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(mockQueue.enqueue).not.toHaveBeenCalled();
  binding.resolve();
  await expect(download).resolves.toBe(downloaded);
  expect(mockQueue.setHistoryAPI).toHaveBeenLastCalledWith(current);
  expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
});

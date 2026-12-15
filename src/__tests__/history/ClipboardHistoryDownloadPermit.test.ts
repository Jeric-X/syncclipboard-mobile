import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { getAPIClient } from '@/services/ClientFactory';
import { historyService } from '@/services/history/HistoryService';
import {
  getHistorySyncService,
  resetHistorySyncService,
} from '@/services/history/HistorySyncService';
import * as queues from '@/services/history/HistoryTransferQueue';
import {
  cancelClipboardTransfer,
  downloadRemoteClipboard,
} from '@/services/sync/ClipboardSyncActions';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { remoteClipboardMonitor } from '@/services/sync/RemoteClipboardMonitor';
import { createHistoryItem, type ClipboardContent } from '@/types/clipboard';

jest.mock('@/services/ClientFactory', () => ({
  getAPIClient: jest.fn(),
  subscribeActiveClientChange: () => () => {},
}));
jest.mock('@/services/ConfigService', () => ({
  configService: {
    getConfig: async () => ({ enableHistorySync: true }),
    getModule: async () => ({ enableHistorySync: true }),
    getActiveServer: async () => ({ type: 'syncclipboard' }),
    subscribeModule: () => () => {},
  },
}));
jest.mock('@/services/history/HistoryService', () => ({
  historyService: {
    addItem: jest.fn(),
    getItem: jest.fn(),
    addChangeCallback: jest.fn(),
    removeChangeCallback: jest.fn(),
  },
}));
jest.mock('@/storage/HistoryStorage', () => ({
  HistoryStorage: { getInstance: () => mockStorage },
}));
jest.mock('@/services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: { ensureCurrentServer: async () => {} },
}));
jest.mock('@/services/sync/RemoteClipboardMonitor', () => ({
  remoteClipboardMonitor: { addCallback: jest.fn(), markUploaded: jest.fn() },
}));
jest.mock('@/services/clipboard/ClipboardMonitor', () => ({
  clipboardMonitor: { addCallback: jest.fn() },
}));
jest.mock('@/services/clipboard/LocalClipboard', () => ({ localClipboard: {} }));
jest.mock('@/utils/fileStorage', () => ({
  getHistoryFileDir: () => ({ uri: 'file:///history', exists: true }),
}));
jest.mock('expo-file-system', () => ({
  File: jest.fn((dir, name) => ({ uri: name ? dir.uri + '/' + name : dir, exists: true })),
}));
jest.mock('@/i18n', () => ({ t: (key: string) => key }));

function attachment(hash: string): ClipboardContent {
  return {
    type: 'File',
    profileHash: hash,
    text: hash,
    fileName: hash,
    fileSize: 1,
    hasData: true,
  };
}

function record(hash: string) {
  return createHistoryItem({
    ...attachment(hash),
    profileHash: hash,
    timestamp: 0,
    dataName: hash,
  });
}

const mockStorage = {
  getLastSyncTime: async () => null,
  getItem: async (hash: string) => record(hash),
  updateItem: jest.fn(),
};

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

it('手动取消仅停止同一附件同方向的共享下载，旧任务晚退出不写回', async () => {
  const queue = new queues.HistoryTransferQueue();
  jest.spyOn(queues, 'getHistoryTransferQueue').mockReturnValue(queue);
  const release = gate();
  const api = Object.create(SyncClipboardClient.prototype) as SyncClipboardClient;
  api.downloadData = async (_, uri) => {
    await release.promise;
    return uri;
  };
  queue.setHistoryAPI(api);
  mockStorage.updateItem.mockClear();
  try {
    const { task } = queue.enqueue('File-A', 'download', 'A', {});
    queue.enqueue('File-A', 'download', 'A');
    await new Promise<void>((resolve) => setImmediate(resolve));
    cancelClipboardTransfer('download', attachment('B'));
    cancelClipboardTransfer('upload', attachment('A'));
    expect(task.abortController.signal.aborted).toBe(false);
    cancelClipboardTransfer('download', attachment('A'));
    expect(task.abortController.signal.aborted).toBe(true);
    await expect(task.awaiter).rejects.toMatchObject({ name: 'AbortError' });
    release.open();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(mockStorage.updateItem).not.toHaveBeenCalled();
  } finally {
    release.open();
    await queue.stop();
    jest.restoreAllMocks();
  }
});

it.each([
  ['pending', true],
  ['pending', false],
  ['running', true],
  ['running', false],
  ['clipboardFirst', false],
] as const)('历史 A 仍为 %s 时应能处理 B（缓存命中 %s）', async (phase, cached) => {
  const queue = new queues.HistoryTransferQueue({ maxConcurrency: 1 });
  jest.spyOn(queues, 'getHistoryTransferQueue').mockReturnValue(queue);
  const release = gate();
  const busy = gate();
  const blocker = phase === 'pending' ? 'File-blocker' : 'File-A';
  const api = Object.create(SyncClipboardClient.prototype) as SyncClipboardClient;
  api.subscribeRemoteHistoryChanged = () => () => {};
  const network = jest.fn<
    ReturnType<SyncClipboardClient['downloadData']>,
    Parameters<SyncClipboardClient['downloadData']>
  >(async (id, uri) => {
    if (id === blocker) {
      busy.open();
      await release.promise;
    }
    return uri;
  });
  api.downloadData = network;
  jest.mocked(getAPIClient).mockResolvedValue(api);
  const lookup = jest.mocked(historyService.getItem);
  lookup.mockReset();
  lookup.mockImplementation(async (hash) =>
    cached && hash === 'B' ? { ...record(hash), fileUri: 'file:///cached-B' } : null
  );
  const history = getHistorySyncService();
  try {
    expect(await history.ensureInitialized()).toBe(true);
    if (phase === 'pending') {
      await history.enqueueTransfer('download', attachment('blocker'));
      await busy.promise;
    }
    const enqueue = jest.spyOn(queue, 'enqueue');
    clipboardSyncState.setRemoteContent(attachment('A'));
    const first = phase === 'clipboardFirst' ? downloadRemoteClipboard() : undefined;
    if (first) {
      await busy.promise;
    }
    expect(await history.enqueueTransfer('download', attachment('A'))).toBe(true);
    const queuedA = enqueue.mock.results[0].value.task as queues.TransferTask;
    if (phase === 'running') {
      await busy.promise;
    }
    const download = first ?? downloadRemoteClipboard();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(enqueue.mock.results[1].value.task).toBe(queuedA);
    const notify = jest.mocked(remoteClipboardMonitor.addCallback).mock.calls[0][0];
    notify(attachment('B'));
    clipboardSyncState.setRemoteContent(attachment('B'));
    const second = downloadRemoteClipboard();
    expect(await download).toBeNull();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const beforeRelease = {
      lookups: lookup.mock.calls.map(([hash]) => hash),
      downloadedB: network.mock.calls.some(([id]) => id === 'File-B'),
    };
    expect(queuedA.status).toBe(phase === 'pending' ? 'pending' : 'running');
    expect(queuedA.abortController.signal.aborted).toBe(false);

    release.open();
    await expect(queuedA.awaiter).resolves.toMatchObject({ profileHash: 'A' });
    await expect(second).resolves.toMatchObject({
      profileHash: 'B',
      fileUri: cached ? 'file:///cached-B' : 'file:///history/B',
    });
    expect(queuedA.status).toBe('completed');
    expect(network.mock.calls.filter(([id]) => id === 'File-A')).toHaveLength(1);
    expect(network.mock.calls.filter(([id]) => id === 'File-B')).toHaveLength(cached ? 0 : 1);
    expect(beforeRelease).toEqual({ lookups: ['A', 'B'], downloadedB: !cached });
  } finally {
    release.open();
    await resetHistorySyncService();
    jest.restoreAllMocks();
  }
});

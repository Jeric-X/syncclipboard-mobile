import { clipboardSyncState } from '../services/sync/SyncState';
jest.mock('signalr-client', () => ({ getSignalRClient: jest.fn() }));
import type { ClipboardContent } from '../types/clipboard';

let mockNotify: (config: unknown) => void;
const mockDownloadData = jest.fn();
const mockSetRemoteClipboard = jest.fn();

jest.mock('../services/history/HistoryService', () => ({
  historyService: {
    addLocalContent: jest.fn(),
    getItem: jest.fn(async () => null),
  },
}));

jest.mock('../services/client/ClientService', () => ({
  ClientService: jest.fn().mockImplementation(() => ({
    downloadData: mockDownloadData,
    setRemoteClipboard: mockSetRemoteClipboard,
  })),
}));

jest.mock('../services/ConfigService', () => ({
  configService: {
    getActiveServer: jest.fn(),
    subscribe: (fn: (config: unknown) => void) => {
      mockNotify = fn;
    },
    getConfig: jest.fn(),
  },
}));

jest.mock('../services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: {
    ensureCurrentServer: jest.fn(async () => undefined),
  },
}));

jest.mock('../services/sync/RemoteClipboardMonitor', () => ({
  remoteClipboardMonitor: {
    fetchLatest: jest.fn(),
    refresh: jest.fn(),
  },
}));

jest.mock('../services/sync/SyncState', () => ({
  clipboardSyncState: {
    getState: jest.fn(() => ({ remoteContent: null })),
    setState: jest.fn(),
    setDownloadingRemote: jest.fn(),
    setDownloadProgress: jest.fn(),
    clearDownloadState: jest.fn(),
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

import { downloadRemoteClipboard, setRemoteClipboard } from '../services/sync/ClipboardSyncActions';
import { configService } from '../services/ConfigService';
import { networkAutoSwitchService } from '../services/NetworkAutoSwitchService';
import { remoteClipboardMonitor } from '../services/sync/RemoteClipboardMonitor';

jest.mock('../services/ClientFactory', () => ({ createClientFromConfig: jest.fn() }));
beforeEach(() => {
  jest.mocked(configService.getConfig).mockResolvedValue({
    servers: [{ type: 'webdav', url: 'https://a' }],
    activeServerIndex: 0,
  } as never);
});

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
    await downloadRemoteClipboard(remoteContent);

    expect(remoteClipboardMonitor.fetchLatest).not.toHaveBeenCalled();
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
  return { resolve, promise };
}

it('切服时取消旧上传，即使旧客户端迟到也不会覆盖新剪贴板', async () => {
  const a = { type: 'webdav', url: 'https://a' };
  const b = { ...a, url: 'https://b' };
  const config = { servers: [a, b], activeServerIndex: 0 };
  jest.mocked(configService.getConfig).mockResolvedValue(config as never);
  const pending = deferred<void>();
  const started = deferred<AbortSignal>();
  mockSetRemoteClipboard.mockImplementationOnce((_content, _notify, signal) => {
    started.resolve(signal);
    return pending.promise;
  });
  const text = { type: 'Text' as const, text: 'old', hasData: false };
  const upload = setRemoteClipboard(text, new AbortController().signal);
  const signal = await started.promise;
  mockNotify({ ...config, activeServerIndex: 1 } as never);
  expect(signal.aborted).toBe(true);
  const next = { ...text, text: 'new' };
  const replacement = setRemoteClipboard(next, new AbortController().signal);
  await new Promise((resolve) => setImmediate(resolve));
  expect(mockSetRemoteClipboard).not.toHaveBeenCalledWith(
    next,
    expect.anything(),
    expect.anything()
  );
  pending.resolve();
  await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
  await replacement;
  expect(clipboardSyncState.setRemoteContent).toHaveBeenLastCalledWith(next);
  expect(clipboardSyncState.setRemoteContent).not.toHaveBeenCalledWith(text);
});

import '@/longRunningTask/registerTasks';
import { AppState, type AppStateStatus } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { getAPIClient } from '@/services/ClientFactory';
import { configService } from '@/services/ConfigService';
import { getClientService } from '@/services/client/ClientService';
import { clipboardMonitor } from '@/services/clipboard/ClipboardMonitor';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { refreshMonitor } from '@/services/sync/ClipboardSyncActions';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { longRunningTaskManager as manager } from '@/longRunningTask/LongRunningTaskManager';
import { DEFAULT_APP_CONFIG } from '@/types/storage';
import type { ClipboardContent } from '@/types/clipboard';

jest.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: jest.fn() },
  Platform: { OS: 'ios' },
}));
jest.mock('@/api/clients/SyncClipboardClient', () => ({ SyncClipboardClient: class {} }));
jest.mock('@/services/ClientFactory', () => ({
  getAPIClient: jest.fn(),
  subscribeActiveClientChange: () => () => {},
}));
jest.mock('@/services/ConfigService', () => ({
  configService: { getConfig: jest.fn(), getActiveServer: jest.fn(), subscribe: jest.fn() },
}));
jest.mock('@/services/client/ClientService', () => {
  const client = { setRemoteClipboard: jest.fn() };
  return { getClientService: () => client };
});
jest.mock('@/services/history/HistoryService', () => ({
  historyService: {
    addRemoteContent: jest.fn().mockResolvedValue({}),
    addLocalContent: jest.fn(),
    addChangeCallback: jest.fn(),
    removeChangeCallback: jest.fn(),
  },
}));
jest.mock('@/services/history/HistorySyncService', () => ({
  getHistorySyncService: () => ({ ensureInitialized: jest.fn(), isRunning: () => true }),
  resetHistorySyncService: jest.fn(),
}));
jest.mock('@/services/history/HistoryTransferQueue', () => ({
  getHistoryTransferQueue: () => ({
    onTaskStatusChanged: jest.fn(),
    offTaskStatusChanged: jest.fn(),
  }),
}));
jest.mock('@/services/notification/ForegroundNotification', () => ({}));
jest.mock('@/services/sync/historyChangedHandler', () => ({
  createHistoryChangedHandler: jest.fn(),
}));
jest.mock('@/services/sync/historyTransferQueueChangedHandler', () => ({
  createTransferQueueChangedHandler: jest.fn(),
}));
jest.mock('@/utils/clipboardProxy', () => ({}));
jest.mock('@/utils/index', () => ({ isTextInvalid: (text: string) => !text }));
jest.mock('@/i18n', () => ({ t: (key: string) => key }));
jest.mock('shizuku-clipboard', () => ({}));
jest.mock('native-timer', () => ({ setTimer: jest.fn(), clearTimer: jest.fn() }));
jest.mock('@/longRunningTask/ShizukuRecoveryTask', () => ({}));
jest.mock('@/longRunningTask/ForegroundServiceTask', () => ({}));
jest.mock('@/longRunningTask/SmsForwardingTask', () => ({}));

const change = jest.mocked(AppState.addEventListener).mock.calls[0][1];
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function transition(state: AppStateStatus) {
  AppState.currentState = state;
  change(state);
}
function content(text: string): ClipboardContent {
  return { type: 'Text', text, profileHash: text.toUpperCase(), hasData: false };
}

afterEach(async () => {
  await manager.stopAll();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it.each([
  { action: '复制', inGap: true, autoSync: true },
  { action: '复制', inGap: false, autoSync: true },
  { action: '复制', inGap: true, autoSync: false },
  { action: '刷新', inGap: true, autoSync: true },
  { action: '刷新', inGap: false, autoSync: true },
  { action: '刷新', inGap: true, autoSync: false },
  { action: '刷新', inGap: false, autoSync: false },
])('$action：断开等待中=$inGap，自动同步=$autoSync', async ({ action, inGap, autoSync }) => {
  const id = [action, inGap, autoSync].join('-');
  const original = 'initial-' + id;
  const updated = 'changed-' + id;
  let localText = original;
  let remoteText = original;
  const config = { ...DEFAULT_APP_CONFIG, enableBackgroundTasks: false, autoSync: false };
  jest.mocked(configService.getConfig).mockResolvedValue(config);
  jest.mocked(configService.getActiveServer).mockResolvedValue({
    id: 'server',
    type: 'syncclipboard',
    url: 'https://example.com',
  });
  const read = jest
    .spyOn(localClipboard, 'getClipboardContent')
    .mockImplementation(async () => content(localText));
  const write = jest.mocked(Clipboard.setStringAsync).mockImplementation(async (value) => {
    localText = value;
    return true;
  });
  const upload = jest
    .mocked(getClientService().setRemoteClipboard)
    .mockImplementation(async (value) => {
      remoteText = value.text;
    });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client = Object.assign(new SyncClipboardClient({ baseURL: 'https://example.com' }), {
    connectSignalR: jest.fn(),
    disconnectSignalR: jest.fn().mockReturnValueOnce(pending),
    isSignalRConnected: () => true,
    subscribeRemoteClipboardChanged: () => () => {},
    getClipboard: jest.fn(async () => ({
      type: 'Text',
      text: remoteText,
      hash: remoteText.toUpperCase(),
      hasData: false,
    })),
  });
  jest.mocked(getAPIClient).mockResolvedValue(client);
  const operate = async () => {
    if (action === '复制') {
      await localClipboard.setClipboardContent(content(updated));
      expect(clipboardMonitor.getLastContent()?.text).toBe(updated);
    } else {
      remoteText = updated;
      await refreshMonitor();
      expect(client.getClipboard).toHaveBeenCalled();
    }
    await settle();
  };
  try {
    await manager.startAll();
    await settle();
    expect(clipboardSyncState.getState().remoteContent?.text).toBe(original);
    config.autoSync = autoSync;
    transition('background');
    await settle();
    expect(client.disconnectSignalR).toHaveBeenCalledTimes(1);
    transition('active');
    await settle();
    expect(manager.isRunning('clipboardSync')).toBe(false);
    read.mockClear();
    client.getClipboard.mockClear();
    if (inGap) {
      await operate();
      expect(manager.isRunning('clipboardSync')).toBe(false);
      // 同一内容在订阅空档内可被多次读取。
      await refreshMonitor();
      await settle();
      expect(upload).not.toHaveBeenCalled();
      read.mockClear();
      client.getClipboard.mockClear();
    }
  } finally {
    release();
  }
  await manager.refresh();
  await settle();
  expect(manager.isRunning('clipboardSync')).toBe(true);
  expect(client.connectSignalR).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalled();
  expect(client.getClipboard).toHaveBeenCalled();
  if (!inGap) {
    client.getClipboard.mockClear();
    await operate();
  }
  if (action === '复制') {
    expect(localText).toBe(updated);
    expect(remoteText).toBe(autoSync ? updated : original);
    expect(upload).toHaveBeenCalledTimes(autoSync ? 1 : 0);
  } else {
    expect(remoteText).toBe(updated);
    expect(clipboardSyncState.getState().remoteContent?.text).toBe(updated);
    expect(localText).toBe(autoSync ? updated : original);
    expect(write).toHaveBeenCalledTimes(autoSync ? 1 : 0);
    expect(upload).not.toHaveBeenCalled();
  }
  const uploadCount = upload.mock.calls.length;
  const writeCount = write.mock.calls.length;
  await refreshMonitor();
  await settle();
  expect(upload).toHaveBeenCalledTimes(uploadCount);
  expect(write).toHaveBeenCalledTimes(writeCount);
});

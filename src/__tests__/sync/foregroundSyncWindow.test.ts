import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import { configService } from '@/services/ConfigService';
import { getClientService } from '@/services/client/ClientService';
import { clipboardMonitor } from '@/services/clipboard/ClipboardMonitor';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { getClipboardSyncService } from '@/services/sync/ClipboardSyncService';
import { getClipboardChangedHandler } from '@/services/sync/ClipboardChangedHandler';
import { remoteClipboardMonitor } from '@/services/sync/RemoteClipboardMonitor';
import { DEFAULT_APP_CONFIG } from '@/types/storage';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  removeItem: jest.fn(),
}));
jest.mock('@/services/history/HistoryService', () => ({
  historyService: {
    addChangeCallback: jest.fn(),
    addRemoteContent: async () => ({}),
    addLocalContent: async () => ({}),
  },
}));
jest.mock('@/services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: { ensureCurrentServer: jest.fn() },
}));
jest.mock('native-timer', () => ({ setTimer: jest.fn(() => 'timer'), clearTimer: jest.fn() }));

const values = new Map<string, string>();
const text = (value: string) => ({
  type: 'Text' as const,
  profileHash: value,
  text: value,
  hasData: false,
});
const server = { id: 'one', type: 'webdav' as const, url: 'https://one.example' };
const config = {
  ...DEFAULT_APP_CONFIG,
  autoSync: true,
  activeServerIndex: 0,
  servers: [server],
  syncToastEnabled: false,
};
const service = getClipboardSyncService();

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  values.clear();
  jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => values.get(key) ?? null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {
    values.set(key, value);
  });
  jest.mocked(AsyncStorage.removeItem).mockImplementation(async (key) => {
    values.delete(key);
  });
});

afterEach(async () => {
  await service.stop();
  await clipboardMonitor.stop();
  clipboardMonitor.reset();
  remoteClipboardMonitor.detachClient();
  getClipboardChangedHandler().resetHashes();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it.each([
  ['local', 'A', 'B', 'A', 'A'],
  ['remote', 'A', 'B', 'B', 'B'],
  ['skip', 'A', 'B', 'A', 'B'],
  ['remote', 'A', 'X', 'A', 'A'],
  ['local', 'X', 'B', 'B', 'B'],
  ['local', 'A', 'A', 'A', 'A'],
])(
  '冷启动 X/X，回前台规则 %s，%s/%s → %s/%s',
  async (rule, left, right, expectedLocal, expectedRemote) => {
    AppState.currentState = 'active';
    const events = jest
      .spyOn(AppState, 'addEventListener')
      .mockReturnValue({ remove: jest.fn() } as never);
    await configService.importConfig(JSON.stringify({ ...config, conflictResolution: rule }));
    let local = 'X';
    let remote = 'X';
    jest.spyOn(localClipboard, 'getClipboardContent').mockImplementation(async () => text(local));
    jest
      .spyOn(WebDAVClient.prototype, 'getClipboard')
      .mockImplementation(async () => ({ ...text(remote), hash: remote }));
    jest.spyOn(getClientService(), 'setRemoteClipboard').mockImplementation(async (content) => {
      remote = content.text;
    });
    jest.mocked(Clipboard.setStringAsync).mockImplementation(async (value) => {
      local = value;
      return true;
    });
    await service.start();
    const state = events.mock.calls.at(-1)![1];
    await clipboardMonitor.start();
    clipboardMonitor.handleForeground();
    await remoteClipboardMonitor.refresh();
    await jest.advanceTimersByTimeAsync(1000);
    state('background');
    local = left;
    remote = right;
    state('active');
    await clipboardMonitor.triggerCheck();
    await remoteClipboardMonitor.refresh();
    await jest.advanceTimersByTimeAsync(1000);
    expect([local, remote]).toEqual([expectedLocal, expectedRemote]);
  }
);

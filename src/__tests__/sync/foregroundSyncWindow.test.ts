import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import { configService } from '@/services/ConfigService';
import { getClientService } from '@/services/client/ClientService';
import { clipboardMonitor } from '@/services/clipboard/ClipboardMonitor';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { getClipboardSyncService } from '@/services/sync/ClipboardSyncService';
import { getClipboardChangedHandler } from '@/services/sync/ClipboardChangedHandler';
import { remoteClipboardMonitor } from '@/services/sync/RemoteClipboardMonitor';
import { getAutoSyncSignal, pauseAutoSync } from '@/services/sync/autoSyncPause';
import { ForegroundSyncWindow, foregroundSyncWindow } from '@/services/sync/foregroundSyncWindow';
import { DEFAULT_APP_CONFIG } from '@/types/storage';
import { ConflictResolution } from '@/types/sync';
import { migrateAppConfig } from '@/utils/configMigration';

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
const sync = new ForegroundSyncWindow();
const apply = jest.fn();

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
  sync.cancel();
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
    const upload = jest
      .spyOn(getClientService(), 'setRemoteClipboard')
      .mockImplementation(async (content) => {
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
    expect(upload).not.toHaveBeenCalled();
    expect(Clipboard.setStringAsync).not.toHaveBeenCalled();
    state('background');
    local = left;
    remote = right;
    state('active');
    await clipboardMonitor.triggerCheck();
    await remoteClipboardMonitor.refresh();
    await jest.advanceTimersByTimeAsync(999);
    expect([local, remote]).toEqual([left, right]);
    await jest.advanceTimersByTimeAsync(1);
    expect([local, remote]).toEqual([expectedLocal, expectedRemote]);
    expect(upload).toHaveBeenCalledTimes(Number(right !== expectedRemote));
    expect(Clipboard.setStringAsync).toHaveBeenCalledTimes(Number(left !== expectedLocal));
    local = 'C';
    await clipboardMonitor.triggerCheck();
    await jest.advanceTimersByTimeAsync(0);
    expect(remote).toBe('C');
    remote = 'D';
    await remoteClipboardMonitor.refresh();
    await jest.advanceTimersByTimeAsync(0);
    expect(local).toBe('D');
  }
);

it('统一暂停各类自动同步，快捷操作与窗口重叠时释放各自的暂停，不补写旧内容', async () => {
  const old = getAutoSyncSignal();
  sync.start(config, apply);
  expect(old.aborted).toBe(true);
  expect(getAutoSyncSignal().aborted).toBe(true);
  const release = pauseAutoSync();
  sync.beginRead('local')(text('A'));
  sync.beginRead('remote')(text('B'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(getAutoSyncSignal().aborted).toBe(true);
  release();
  expect(getAutoSyncSignal().aborted).toBe(false);
  expect(values.size).toBe(0);
});

it('手动操作在窗口内开始又取消，窗口结束时不重放暂停期间的变化', async () => {
  sync.start(config, apply);
  sync.confirmed(text('X'));
  sync.start(config, apply);
  sync.beginRead('local')(text('A'));
  sync.beginRead('remote')(text('X'));
  const release = pauseAutoSync();
  release();
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).not.toHaveBeenCalled();
  expect(getAutoSyncSignal().aborted).toBe(false);
});

it('冷启动恢复指纹，读取失败、过期和切服均不覆盖另一端', async () => {
  sync.start(config, apply);
  sync.beginRead('local')(text('A'));
  sync.beginRead('remote')(text('B'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).not.toHaveBeenCalled();
  const restart = new ForegroundSyncWindow();
  restart.start(config, apply);
  restart.beginRead('local')(text('A'));
  restart.beginRead('remote')(text('C'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).toHaveBeenCalledWith('remote', text('C'), expect.any(AbortSignal));
  const saved = [...values.values()];
  restart.start(config, apply);
  const late = restart.beginRead('remote');
  restart.beginRead('local')(null);
  await jest.advanceTimersByTimeAsync(1000);
  const item = text('D');
  late(item);
  expect(restart.isLate(item)).toBe(true);
  expect([...values.values()]).toEqual(saved);
  restart.start({ ...config, servers: [{ ...server, username: 'other' }] }, apply);
  restart.beginRead('local')(text('X'));
  restart.beginRead('remote')(text('B'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).toHaveBeenCalledTimes(1);
  restart.cancel();
});

it('0 秒不暂停，旧规则迁移为不处理', () => {
  const migrated = migrateAppConfig(
    { conflictResolution: 'newest', conflictWindowMs: -1 },
    DEFAULT_APP_CONFIG
  );
  expect(migrated).toMatchObject({
    conflictResolution: ConflictResolution.Skip,
    conflictWindowMs: 1000,
  });
  sync.start({ ...config, conflictWindowMs: 0 }, apply);
  expect(sync.enabled).toBe(false);
  expect(getAutoSyncSignal().aborted).toBe(false);
});

it.each(['local', 'remote'] as const)(
  '%s 监听在窗口后才就绪，保护首次读取，放行下一次变化',
  async (side) => {
    sync.start({ ...config, conflictWindowMs: 50 }, apply);
    await jest.advanceTimersByTimeAsync(50);
    const first = text('A');
    sync.beginRead(side)(first);
    expect(sync.isLate(first)).toBe(true);
    const next = text('B');
    sync.beginRead(side)(next);
    expect(sync.isLate(next)).toBe(false);
  }
);

it('采用远端长文本时复用历史已缓存的全文，不受网络下载上限影响', async () => {
  await configService.importConfig(JSON.stringify({ ...config, autoDownloadMaxSize: 1 }));
  const remote = { ...text('long'), hasData: true, fileName: 'text.txt', fileSize: 100 };
  const cached = { ...remote, fileUri: 'file:///cache/text.txt' };
  clipboardSyncState.setRemoteContent(cached);
  const copy = jest.spyOn(localClipboard, 'setClipboardContent').mockResolvedValue();
  await getClipboardChangedHandler().applyWindowChange(
    'remote',
    remote,
    new AbortController().signal
  );
  expect(copy).toHaveBeenCalledWith(cached, true, expect.any(AbortSignal));
});

it('窗口内手动完成同步，立刻释放暂停，后续变化可直接处理', async () => {
  sync.start(config, apply);
  sync.beginRead('local')(text('A'));
  sync.beginRead('remote')(text('B'));
  sync.confirmed(text('A'));
  expect(getAutoSyncSignal().aborted).toBe(false);
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).not.toHaveBeenCalled();
});

it('回前台与后台在途拉取重叠时重新获取快照，下一轮沿用成功同步的基准', async () => {
  AppState.currentState = 'active';
  await configService.importConfig(JSON.stringify(config));
  const read = jest
    .spyOn(WebDAVClient.prototype, 'getClipboard')
    .mockResolvedValueOnce({ ...text('OLD'), hash: 'OLD' })
    .mockResolvedValue({ ...text('X'), hash: 'X' });
  jest.spyOn(remoteClipboardMonitor, 'isConnected').mockReturnValue(true);
  const pending = remoteClipboardMonitor.fetchLatest();
  await service.start();
  await Promise.all([pending, remoteClipboardMonitor.handleForeground()]);
  expect(read).toHaveBeenCalledTimes(2);
});

it('手动分享只确认远端，保留本机尚未同步的变化', async () => {
  sync.start(config, apply);
  sync.confirmed(text('X'));
  sync.confirmed(text('B'), true, server);
  sync.start(config, apply);
  sync.beginRead('local')(text('A'));
  sync.beginRead('remote')(text('B'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).toHaveBeenCalledWith('local', text('A'), expect.any(AbortSignal));
});

it.each(['local', 'remote'] as const)('%s 文本变化时另一端仍是同一张图片', async (side) => {
  const other = side === 'local' ? 'remote' : 'local';
  const image = { ...text('image'), type: 'Image' as const, hasData: true };
  for (const value of ['A', 'B']) {
    sync.start(config, apply);
    sync.beginRead(side)(text(value));
    sync.beginRead(other)(image);
    await jest.advanceTimersByTimeAsync(1000);
  }
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith(side, text('B'), expect.any(AbortSignal));
});

it('重复轮询跨过窗口结束时沿用已完成的读取，后到的新变化立即同步', async () => {
  sync.start(config, apply);
  sync.confirmed(text('X'));
  sync.start(config, apply);
  sync.beginRead('local')(text('A'));
  sync.beginRead('remote')(text('X'));
  await jest.advanceTimersByTimeAsync(999);
  const poll = sync.beginRead('local');
  await jest.advanceTimersByTimeAsync(1);
  expect(apply).toHaveBeenCalledWith('local', text('A'), expect.any(AbortSignal));
  const next = text('B');
  poll(next);
  expect(sync.isLate(next)).toBe(false);
});

it.each(['Text', 'Image', 'File', 'Group'] as const)(
  '%s 与其他类型冲突时按同一规则选择方向',
  async (type) => {
    const item = { ...text('A'), type, hasData: type !== 'Text', fileName: 'a', fileSize: 5 };
    const other = { ...text('B'), type: 'Image' as const, hasData: true };
    for (const rule of [
      ConflictResolution.UseLocal,
      ConflictResolution.UseRemote,
      ConflictResolution.Skip,
    ]) {
      sync.start(config, apply);
      sync.confirmed(text('X'));
      sync.start({ ...config, conflictResolution: rule }, apply);
      sync.beginRead('local')(item);
      sync.beginRead('remote')(other);
      await jest.advanceTimersByTimeAsync(1000);
    }
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenNthCalledWith(1, 'local', item, expect.any(AbortSignal));
    expect(apply).toHaveBeenNthCalledWith(2, 'remote', other, expect.any(AbortSignal));
  }
);

it.each(['Image', 'File', 'Group'] as const)(
  '远端优先且 %s 只下载时，下一轮不反向上传',
  async (type) => {
    const item = { ...text('B'), type, hasData: true, fileName: 'b', fileSize: 5 };
    const cfg = {
      ...config,
      autoCopyTextOnly: true,
      conflictResolution: ConflictResolution.UseRemote,
    };
    const cached = { ...item, fileUri: 'file:///cache/b' };
    await configService.importConfig(JSON.stringify(cfg));
    const copy = jest.spyOn(localClipboard, 'setClipboardContent').mockResolvedValue();
    const window = foregroundSyncWindow;
    window.start(cfg, apply);
    window.confirmed(text('X'));
    clipboardSyncState.setRemoteContent(cached);
    window.start(cfg, (source, content, signal) =>
      getClipboardChangedHandler().applyWindowChange(source, content, signal)
    );
    window.beginRead('local')(text('A'));
    window.beginRead('remote')(item);
    await jest.advanceTimersByTimeAsync(1000);
    expect(copy).not.toHaveBeenCalled();
    expect(clipboardSyncState.getState().remoteContent).toEqual(cached);
    window.start(cfg, apply);
    window.beginRead('local')(text('A'));
    window.beginRead('remote')(item);
    await jest.advanceTimersByTimeAsync(1000);
    expect(apply).not.toHaveBeenCalled();
  }
);

it('新服务器明确返回空内容时可建立基准，下一轮本地变化可上传', async () => {
  for (const value of ['A', 'B']) {
    sync.start(config, apply);
    sync.beginRead('local')(text(value));
    sync.beginRead('remote')(text(''));
    await jest.advanceTimersByTimeAsync(1000);
  }
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith('local', text('B'), expect.any(AbortSignal));
});

it('窗口内远端请求失败，重连后的首次拉取不覆盖本地，后续推送立即放行', async () => {
  sync.start(config, apply);
  sync.beginRead('local')(text('A'));
  sync.beginRead('remote');
  await jest.advanceTimersByTimeAsync(1000);
  sync.beginRead('remote');
  const first = text('B');
  sync.beginRead('remote')(first);
  expect(sync.isLate(first)).toBe(true);
  const next = text('C');
  sync.beginRead('remote', true)(next);
  expect(sync.isLate(next)).toBe(false);
});

it('本机已完成读取但没有内容，窗口后新复制的内容立刻上传', async () => {
  sync.start(config, apply);
  sync.beginRead('local')(null);
  sync.beginRead('remote')(text('A'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).not.toHaveBeenCalled();
  const next = text('B');
  sync.beginRead('local')(next);
  expect(sync.isLate(next)).toBe(false);
});

it('仅传输哈希的大小写变化不会与本机修改冲突', async () => {
  for (const [local, hash] of [
    ['X', 'abc'],
    ['Y', 'ABC'],
  ]) {
    sync.start(config, apply);
    sync.beginRead('local')(text(local));
    sync.beginRead('remote')({ type: 'File', text: 'a', hasData: true, transferDataHash: hash });
    await jest.advanceTimersByTimeAsync(1000);
  }
  expect(apply).toHaveBeenCalledWith('local', text('Y'), expect.any(AbortSignal));
});

it('前台切服时本机读取尚未完成，完成后为新目标补读一次', async () => {
  AppState.currentState = 'active';
  await configService.importConfig(JSON.stringify(config));
  await service.start();
  let finish!: (value: ReturnType<typeof text>) => void;
  const first = new Promise<ReturnType<typeof text>>((resolve) => {
    finish = resolve;
  });
  const read = jest
    .spyOn(localClipboard, 'getClipboardContent')
    .mockReturnValueOnce(first)
    .mockResolvedValue(text('B'));
  await clipboardMonitor.start();
  clipboardMonitor.handleForeground();
  await jest.advanceTimersByTimeAsync(0);
  await configService.importConfig(
    JSON.stringify({ ...config, servers: [{ ...server, id: 'two' }] })
  );
  finish(text('A'));
  await jest.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(2);
});

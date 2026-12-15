import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import { networkAutoSwitchService } from '@/services/NetworkAutoSwitchService';
import { configService } from '@/services/ConfigService';
import { getClientService } from '@/services/client/ClientService';
import { clipboardMonitor } from '@/services/clipboard/ClipboardMonitor';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { getClipboardSyncService } from '@/services/sync/ClipboardSyncService';
import { getClipboardChangedHandler } from '@/services/sync/ClipboardChangedHandler';
import { remoteClipboardMonitor } from '@/services/sync/RemoteClipboardMonitor';
import { isSameContent, isSameDownload } from '@/services/sync/clipboardTransfer';
import { getAutoSyncSignal, pauseAutoSync } from '@/services/sync/autoSyncPause';
import { ForegroundSyncWindow, foregroundSyncWindow } from '@/services/sync/foregroundSyncWindow';
import { DEFAULT_APP_CONFIG, getConflictSettings } from '@/types/storage';
import { ConflictResolution } from '@/types/sync';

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
  expect(getAutoSyncSignal().aborted).toBe(false);
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).not.toHaveBeenCalled();
  expect(getAutoSyncSignal().aborted).toBe(false);
});

it('冷启动恢复指纹，读取失败、迟到和切服均不参与原判定', async () => {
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
  expect(late(item)).toBe(true);
  expect([...values.values()]).toEqual(saved);
  restart.start({ ...config, servers: [{ ...server, username: 'other' }] }, apply);
  restart.beginRead('local')(text('X'));
  restart.beginRead('remote')(text('B'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).toHaveBeenCalledTimes(1);
  restart.cancel();
});

it('加载配置不改写未识别的冲突选项，用户可以直接保存新选择', async () => {
  await configService.importConfig(JSON.stringify({ ...config, conflictResolution: 'unknown' }));
  const loaded = await configService.getConfig();
  expect(getConflictSettings(loaded).rule).toBe(ConflictResolution.Skip);
  expect(loaded.conflictResolution).toBe('unknown');
  await configService.updateModule('sync', { conflictResolution: ConflictResolution.UseRemote });
  expect((await configService.getConfig()).conflictResolution).toBe(ConflictResolution.UseRemote);
});

it('0 秒保留冲突偏好，立即结束已有窗口，后续启动和下拉都不暂停同步', async () => {
  AppState.currentState = 'active';
  await configService.importConfig(JSON.stringify(config));
  await service.start();
  expect(getAutoSyncSignal().aborted).toBe(true);
  const off = { ...config, conflictWindowMs: 0, conflictResolution: ConflictResolution.UseRemote };
  await configService.importConfig(JSON.stringify(off));
  expect(await configService.getConfig()).toMatchObject({
    conflictWindowMs: 0,
    conflictResolution: ConflictResolution.UseRemote,
  });
  expect(getAutoSyncSignal().aborted).toBe(false);
  await service.stop();
  await service.start();
  expect(foregroundSyncWindow.enabled).toBe(false);
  const local = jest.spyOn(clipboardMonitor, 'triggerCheck').mockResolvedValue();
  const remote = jest.spyOn(remoteClipboardMonitor, 'refresh').mockResolvedValue();
  await service.refreshMonitor();
  expect(local).toHaveBeenCalledTimes(1);
  expect(remote).toHaveBeenCalledTimes(1);
  expect(foregroundSyncWindow.readSignal).toBeUndefined();
  expect(getAutoSyncSignal().aborted).toBe(false);
});

it.each([-100, 50, 99, 101, 1250, 10001, 10100])(
  '窗口 %i 毫秒超出范围或精度时使用默认值',
  (conflictWindowMs) => {
    expect(getConflictSettings({ conflictWindowMs }).waitMs).toBe(1000);
  }
);

it.each([100, 500, 1200, 9900, 10000])(
  '窗口 %i 毫秒在 0.1 至 10 秒范围内时保留',
  (conflictWindowMs) => {
    expect(getConflictSettings({ conflictWindowMs }).waitMs).toBe(conflictWindowMs);
  }
);

it.each(['local', 'remote'] as const)('%s 监听在窗口后才就绪，放行窗口外新读取', async (side) => {
  sync.start({ ...config, conflictWindowMs: 100 }, apply);
  await jest.advanceTimersByTimeAsync(100);
  expect(sync.beginRead(side)(text('A'))).toBe(true);
});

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

it('重复轮询跨过窗口时使用已完成的结果，迟到结果交还监听器', async () => {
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
  expect(poll(next)).toBe(true);
  expect(sync.beginRead('local')(next)).toBe(true);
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

it('服务器明确为空时跳过窗口，即使本地已变化也不上传', async () => {
  for (const value of ['A', 'B']) {
    sync.start(config, apply);
    sync.beginRead('local')(text(value));
    sync.beginRead('remote')(text(''));
    await jest.advanceTimersByTimeAsync(1000);
  }
  expect(apply).not.toHaveBeenCalled();
});

it('离线时仍尝试上传，重连后的新读取交给原监听器', async () => {
  sync.start(config, apply);
  sync.confirmed(text('X'));
  sync.start(config, apply);
  sync.beginRead('local')(text('A'));
  sync.beginRead('remote');
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).toHaveBeenCalledWith('local', text('A'), expect.any(AbortSignal));
  expect(sync.beginRead('remote')(text('B'))).toBe(true);
});

it('本机已完成读取但没有内容，窗口后新复制的内容立刻上传', async () => {
  sync.start(config, apply);
  sync.beginRead('local')(null);
  sync.beginRead('remote')(text('A'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).not.toHaveBeenCalled();
  const next = text('B');
  expect(sync.beginRead('local')(next)).toBe(true);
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

it.each(['local', 'remote'] as const)(
  '仅 %s 按时返回时独立判定，另一端不更新，失败也不重放',
  async (side) => {
    const other = side === 'local' ? 'remote' : 'local';
    sync.start(config, apply);
    sync.confirmed(text('X'));
    for (let i = 0; i < 2; i++) {
      sync.start(config, apply);
      sync.beginRead(side)(text('Y'));
      const late = sync.beginRead(other);
      await jest.advanceTimersByTimeAsync(1000);
      expect(late(text('Z'))).toBe(true);
      expect(JSON.parse(values.get('@syncclipboard/foreground-sync')!)).toMatchObject({
        [side]: 'Text:Y',
        [other]: 'Text:X',
      });
    }
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(side, text('Y'), expect.any(AbortSignal));
  }
);

it('本地不可用时仍可下载；首次只有远端结果时只记录远端基准', async () => {
  for (const value of ['A', 'B']) {
    sync.start(config, apply);
    sync.beginRead('local')(null);
    sync.beginRead('remote')(text(value));
    await jest.advanceTimersByTimeAsync(1000);
  }
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith('remote', text('B'), expect.any(AbortSignal));
  expect(JSON.parse(values.get('@syncclipboard/foreground-sync')!).local).toBeUndefined();
});

it('超出下载限制的附件仍更新双方基准，不复制、不重试', async () => {
  const cfg = {
    ...config,
    conflictResolution: ConflictResolution.UseRemote,
    autoDownloadMaxSize: 1,
  };
  await configService.importConfig(JSON.stringify(cfg));
  const copy = jest.spyOn(localClipboard, 'setClipboardContent').mockResolvedValue();
  const item = {
    ...text('LARGE'),
    type: 'File' as const,
    hasData: true,
    fileName: 'large',
    fileSize: 2,
  };
  sync.start(cfg, apply);
  sync.confirmed(text('X'));
  sync.start(cfg, (side, value, signal) =>
    getClipboardChangedHandler().applyWindowChange(side, value, signal)
  );
  sync.beginRead('local')(text('Y'));
  sync.beginRead('remote')(item);
  await jest.advanceTimersByTimeAsync(1000);
  expect(copy).not.toHaveBeenCalled();
  expect(JSON.parse(values.get('@syncclipboard/foreground-sync')!)).toMatchObject({
    local: 'Text:Y',
    remote: 'File:LARGE',
  });
  sync.start(cfg, apply);
  sync.beginRead('local')(text('Y'));
  sync.beginRead('remote')(item);
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).not.toHaveBeenCalled();
});

it('远端跨过截止时间后仍能更新卡片，按窗口外变化自动复制', async () => {
  AppState.currentState = 'active';
  await configService.importConfig(JSON.stringify(config));
  let finish!: () => void;
  const response = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const read = jest.spyOn(WebDAVClient.prototype, 'getClipboard').mockImplementation(async () => {
    await response;
    return { ...text('NEW'), hash: 'NEW' };
  });
  await service.start();
  clipboardSyncState.resetRemoteCard(true);
  const pending = remoteClipboardMonitor.refresh();
  await jest.advanceTimersByTimeAsync(1000);
  expect(read.mock.calls[0][0]?.aborted).toBe(false);
  expect(getAutoSyncSignal().aborted).toBe(false);
  finish();
  await pending;
  await jest.advanceTimersByTimeAsync(0);
  expect(clipboardSyncState.getState().remoteContent?.text).toBe('NEW');
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith('NEW');
  expect(read).toHaveBeenCalledTimes(1);
});

it('Profile 与传输摘要忽略大小写，原文仍区分大小写', async () => {
  const item = { ...text('abc'), hasData: true, transferDataHash: 'def' };
  expect(isSameDownload(item, { ...item, profileHash: 'ABC', transferDataHash: 'DEF' })).toBe(true);
  expect(
    isSameContent(
      { ...text('A'), profileHash: undefined },
      { ...text('a'), profileHash: undefined }
    )
  ).toBe(false);
  sync.start(config, apply);
  sync.confirmed(text('abc'));
  sync.start(config, apply);
  sync.beginRead('local')(text('Y'));
  sync.beginRead('remote')(text('ABC'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).toHaveBeenCalledWith('local', text('Y'), expect.any(AbortSignal));
});

it('窗口内再次读取返回 null，保留本轮最后一次有效本机内容', async () => {
  sync.start(config, apply);
  sync.confirmed(text('X'));
  sync.start(config, apply);
  sync.beginRead('local')(text('A'));
  sync.beginRead('local')(text('B'));
  sync.beginRead('local')(null);
  sync.beginRead('remote')(text('X'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith('local', text('B'), expect.any(AbortSignal));
});

it('本机迟到后直接通知监听器，不重复通知相同内容', async () => {
  AppState.currentState = 'active';
  await configService.importConfig(JSON.stringify(config));
  let finish!: (item: ReturnType<typeof text>) => void;
  const first = new Promise<ReturnType<typeof text>>((resolve) => {
    finish = resolve;
  });
  const read = jest
    .spyOn(localClipboard, 'getClipboardContent')
    .mockReturnValueOnce(first)
    .mockResolvedValue(text('A'));
  const callback = jest.fn();
  clipboardMonitor.addCallback(callback);
  try {
    foregroundSyncWindow.start(config, apply);
    await clipboardMonitor.start();
    clipboardMonitor.handleForeground();
    await jest.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0][0]?.aborted).toBe(false);
    finish(text('A'));
    await jest.advanceTimersByTimeAsync(0);
    expect(callback).toHaveBeenCalledTimes(1);
    await clipboardMonitor.triggerCheck();
    expect(callback).toHaveBeenCalledTimes(1);
  } finally {
    clipboardMonitor.removeCallback(callback);
  }
});

it('手动操作进行中不开窗口，结束后不会执行旧判断', async () => {
  const release = pauseAutoSync();
  sync.start(config, apply);
  expect(sync.readSignal).toBeUndefined();
  release();
  await jest.advanceTimersByTimeAsync(1000);
  expect(getAutoSyncSignal().aborted).toBe(false);
  expect(apply).not.toHaveBeenCalled();
});

it('仅哈希大小写不同的旧基准不改写，缺失的一端不会被清空', async () => {
  sync.start(config, apply);
  sync.confirmed(text('abc'));
  await jest.advanceTimersByTimeAsync(0);
  const original = values.get('@syncclipboard/foreground-sync');
  sync.start(config, apply);
  sync.beginRead('local')(text('ABC'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).not.toHaveBeenCalled();
  expect(values.get('@syncclipboard/foreground-sync')).toBe(original);
  expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
});

it('下拉刷新复用窗口，按原截止时间和优先规则处理刷新结果', async () => {
  const cfg = { ...config, conflictResolution: ConflictResolution.UseRemote };
  await configService.importConfig(JSON.stringify(cfg));
  await clipboardMonitor.start();
  jest.spyOn(localClipboard, 'getClipboardContent').mockResolvedValue(text('A'));
  jest.spyOn(WebDAVClient.prototype, 'getClipboard').mockResolvedValue({ ...text('B'), hash: 'B' });
  foregroundSyncWindow.start(cfg, apply);
  foregroundSyncWindow.confirmed(text('X'));
  foregroundSyncWindow.start(cfg, apply);
  const signal = foregroundSyncWindow.readSignal;
  foregroundSyncWindow.beginRead('local')(text('A'));
  foregroundSyncWindow.beginRead('remote')(text('X'));
  await jest.advanceTimersByTimeAsync(500);
  await service.refreshMonitor();
  expect(foregroundSyncWindow.readSignal).toBe(signal);
  expect(getAutoSyncSignal().aborted).toBe(true);
  await jest.advanceTimersByTimeAsync(499);
  expect(apply).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith(
    'remote',
    expect.objectContaining(text('B')),
    expect.any(AbortSignal)
  );
  expect(getAutoSyncSignal().aborted).toBe(false);
});

it('下拉刷新只用按时返回的远端判定，迟到的本机读取继续完成', async () => {
  await configService.importConfig(JSON.stringify(config));
  await clipboardMonitor.start();
  let finish!: (item: ReturnType<typeof text>) => void;
  const local = jest.spyOn(localClipboard, 'getClipboardContent').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const remote = jest
    .spyOn(WebDAVClient.prototype, 'getClipboard')
    .mockResolvedValue({ ...text('B'), hash: 'B' });
  foregroundSyncWindow.start(config, apply);
  foregroundSyncWindow.confirmed(text('X'));
  foregroundSyncWindow.start(config, apply);
  await jest.advanceTimersByTimeAsync(900);
  const refresh = service.refreshMonitor();
  await jest.advanceTimersByTimeAsync(100);
  expect(apply).toHaveBeenCalledWith(
    'remote',
    expect.objectContaining(text('B')),
    expect.any(AbortSignal)
  );
  finish(text('A'));
  await refresh;
  expect(clipboardMonitor.getLastContent()).toEqual(text('A'));
  expect(apply).toHaveBeenCalledTimes(1);
  expect(local).toHaveBeenCalledTimes(1);
  expect(remote).toHaveBeenCalledTimes(1);
});

it('下拉选服超过窗口后继续刷新，不重开窗口', async () => {
  let finish!: () => void;
  const selection = new Promise<void>((resolve) => {
    finish = resolve;
  });
  jest.mocked(networkAutoSwitchService.ensureCurrentServer).mockReturnValueOnce(selection);
  const local = jest.spyOn(clipboardMonitor, 'triggerCheck').mockResolvedValue();
  const remote = jest.spyOn(remoteClipboardMonitor, 'refresh').mockResolvedValue();
  foregroundSyncWindow.start(config, apply);
  const refresh = service.refreshMonitor();
  await jest.advanceTimersByTimeAsync(1000);
  finish();
  await refresh;
  expect(local).toHaveBeenCalledTimes(1);
  expect(remote).toHaveBeenCalledTimes(1);
  expect(getAutoSyncSignal().aborted).toBe(false);
});

it('窗口外下拉同时刷新两端，按配置开启一次新判定', async () => {
  AppState.currentState = 'active';
  await configService.importConfig(
    JSON.stringify({
      ...config,
      conflictResolution: ConflictResolution.UseRemote,
      conflictWindowMs: 600,
    })
  );
  await service.start();
  foregroundSyncWindow.confirmed(text('X'));
  await clipboardMonitor.start();
  let finish!: (item: ReturnType<typeof text>) => void;
  jest.spyOn(localClipboard, 'getClipboardContent').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const remote = jest
    .spyOn(WebDAVClient.prototype, 'getClipboard')
    .mockResolvedValue({ ...text('B'), hash: 'B' });
  const upload = jest.spyOn(getClientService(), 'setRemoteClipboard').mockResolvedValue();
  const refresh = service.refreshMonitor();
  await jest.advanceTimersByTimeAsync(100);
  expect(remote).toHaveBeenCalledTimes(1);
  expect(getAutoSyncSignal().aborted).toBe(true);
  finish(text('A'));
  await refresh;
  await jest.advanceTimersByTimeAsync(499);
  expect(Clipboard.setStringAsync).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith('B');
  expect(upload).not.toHaveBeenCalled();
  expect(getAutoSyncSignal().aborted).toBe(false);
});

it('上传成功后才返回的旧拉取结果不能覆盖本机', async () => {
  AppState.currentState = 'active';
  await configService.importConfig(JSON.stringify(config));
  await service.start();
  foregroundSyncWindow.confirmed(text('X'));
  let finish!: () => void;
  const first = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const read = jest
    .spyOn(WebDAVClient.prototype, 'getClipboard')
    .mockImplementationOnce(async () => {
      await first;
      return { ...text('B'), hash: 'B' };
    })
    .mockResolvedValue({ ...text('A'), hash: 'A' });
  const upload = jest.spyOn(getClientService(), 'setRemoteClipboard').mockResolvedValue();
  jest.spyOn(localClipboard, 'getClipboardContent').mockResolvedValue(text('A'));
  await clipboardMonitor.start();
  const refresh = service.refreshMonitor();
  await jest.advanceTimersByTimeAsync(1000);
  expect(upload).toHaveBeenCalledTimes(1);
  finish();
  await refresh;
  await jest.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(2);
  expect(clipboardSyncState.getState().remoteContent?.text).toBe('A');
  expect(Clipboard.setStringAsync).not.toHaveBeenCalled();
});

it('窗口到期后下拉立即开新窗口，可打断上一轮未完成的传输', async () => {
  AppState.currentState = 'active';
  await configService.importConfig(JSON.stringify(config));
  await service.start();
  foregroundSyncWindow.confirmed(text('X'));
  let finish!: () => void;
  const transfer = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const pending = jest.fn((_side: string, _content: unknown, _signal: AbortSignal) => transfer);
  foregroundSyncWindow.start(config, pending);
  foregroundSyncWindow.beginRead('local')(text('A'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(pending).toHaveBeenCalledTimes(1);
  const local = jest.spyOn(clipboardMonitor, 'triggerCheck').mockResolvedValue();
  const remote = jest.spyOn(remoteClipboardMonitor, 'refresh').mockResolvedValue();
  const refresh = service.refreshMonitor();
  await refresh;
  expect(pending.mock.calls[0][2].aborted).toBe(true);
  finish();
  await jest.advanceTimersByTimeAsync(1);
  expect(local).toHaveBeenCalledTimes(1);
  expect(remote).toHaveBeenCalledTimes(1);
  expect(getAutoSyncSignal().aborted).toBe(true);
});

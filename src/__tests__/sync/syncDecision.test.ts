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
import { isSameContent, isSameDownload } from '@/services/sync/clipboardTransfer';
import { pauseAutoSync } from '@/services/sync/autoSyncPause';
import { SyncDecision, syncDecision } from '@/services/sync/syncDecision';
import { DEFAULT_APP_CONFIG } from '@/types/storage';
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
const sources = { local: clipboardMonitor.reads, remote: remoteClipboardMonitor.reads };
const sync = new SyncDecision();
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

it('手动操作在等待期间开始又取消，等待结束时不重放暂停期间的变化', async () => {
  sync.start(config, sources, apply);
  sync.confirmed(text('X'));
  sync.start(config, sources, apply);
  sources.local.publish(text('A'));
  sources.remote.publish(text('X'));
  const release = pauseAutoSync();
  release();
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).not.toHaveBeenCalled();
});

it('重启后沿用上次有效结果，切服后重新建立基准', async () => {
  sync.start(config, sources, apply);
  sources.local.publish(text('A'));
  sources.remote.publish(text('B'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).not.toHaveBeenCalled();
  const restart = new SyncDecision();
  restart.start(config, sources, apply);
  sources.local.publish(text('A'));
  sources.remote.publish(text('C'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).toHaveBeenCalledWith('remote', text('C'), expect.any(AbortSignal));
  restart.start({ ...config, servers: [{ ...server, username: 'other' }] }, sources, apply);
  sources.local.publish(text('X'));
  sources.remote.publish(text('B'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).toHaveBeenCalledTimes(1);
  restart.cancel();
});

it('设为 0 秒后下拉直接同步，不等待冲突判定', async () => {
  AppState.currentState = 'active';
  await configService.importConfig(JSON.stringify(config));
  await service.start();
  await configService.updateModule('sync', { syncWaitMs: 0 });
  await clipboardMonitor.start();
  jest.spyOn(localClipboard, 'getClipboardContent').mockResolvedValue(null);
  jest.spyOn(WebDAVClient.prototype, 'getClipboard').mockResolvedValue({ ...text('B'), hash: 'B' });
  await service.refreshMonitor();
  await jest.advanceTimersByTimeAsync(0);
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith('B');
});

it('采用远端长文本时复用历史已缓存的全文，不受网络下载上限影响', async () => {
  await configService.importConfig(JSON.stringify({ ...config, autoDownloadMaxSize: 1 }));
  const remote = { ...text('long'), hasData: true, fileName: 'text.txt', fileSize: 100 };
  const cached = { ...remote, fileUri: 'file:///cache/text.txt' };
  clipboardSyncState.setRemoteContent(cached);
  const copy = jest.spyOn(localClipboard, 'setClipboardContent').mockResolvedValue();
  await getClipboardChangedHandler().applySyncDecision(
    'remote',
    remote,
    new AbortController().signal
  );
  expect(copy).toHaveBeenCalledWith(cached, true, expect.any(AbortSignal));
});

it('手动分享只确认远端，保留本机尚未同步的变化', async () => {
  sync.start(config, sources, apply);
  sync.confirmed(text('X'));
  sync.confirmed(text('B'), true, server);
  sync.start(config, sources, apply);
  sources.local.publish(text('A'));
  sources.remote.publish(text('B'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).toHaveBeenCalledWith('local', text('A'), expect.any(AbortSignal));
});

it.each(['local', 'remote'] as const)('%s 文本变化时另一端仍是同一张图片', async (side) => {
  const other = side === 'local' ? 'remote' : 'local';
  const image = { ...text('image'), type: 'Image' as const, hasData: true };
  for (const value of ['A', 'B']) {
    sync.start(config, sources, apply);
    sources[side].publish(text(value));
    sources[other].publish(image);
    await jest.advanceTimersByTimeAsync(1000);
  }
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith(side, text('B'), expect.any(AbortSignal));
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
      sync.start(config, sources, apply);
      sync.confirmed(text('X'));
      sync.start({ ...config, conflictResolution: rule }, sources, apply);
      sources.local.publish(item);
      sources.remote.publish(other);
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
    syncDecision.start(cfg, sources, apply);
    syncDecision.confirmed(text('X'));
    clipboardSyncState.setRemoteContent(cached);
    syncDecision.start(cfg, sources, (source, content, signal) =>
      getClipboardChangedHandler().applySyncDecision(source, content, signal)
    );
    sources.local.publish(text('A'));
    sources.remote.publish(item);
    await jest.advanceTimersByTimeAsync(1000);
    expect(copy).not.toHaveBeenCalled();
    expect(clipboardSyncState.getState().remoteContent).toEqual(cached);
    syncDecision.start(cfg, sources, apply);
    sources.local.publish(text('A'));
    sources.remote.publish(item);
    await jest.advanceTimersByTimeAsync(1000);
    expect(apply).not.toHaveBeenCalled();
  }
);

it('服务器明确为空时跳过本轮判定，即使本地已变化也不上传', async () => {
  for (const value of ['A', 'B']) {
    sync.start(config, sources, apply);
    sources.local.publish(text(value));
    sources.remote.publish(text(''));
    await jest.advanceTimersByTimeAsync(1000);
  }
  expect(apply).not.toHaveBeenCalled();
});

it('仅传输哈希的大小写变化不会与本机修改冲突', async () => {
  for (const [local, hash] of [
    ['X', 'abc'],
    ['Y', 'ABC'],
  ]) {
    sync.start(config, sources, apply);
    sources.local.publish(text(local));
    sources.remote.publish({ type: 'File', text: 'a', hasData: true, transferDataHash: hash });
    await jest.advanceTimersByTimeAsync(1000);
  }
  expect(apply).toHaveBeenCalledWith('local', text('Y'), expect.any(AbortSignal));
});

it('前台切服时旧读取不能覆盖新目标的当前内容', async () => {
  AppState.currentState = 'active';
  await configService.importConfig(JSON.stringify(config));
  await service.start();
  let finish!: (value: ReturnType<typeof text>) => void;
  const first = new Promise<ReturnType<typeof text>>((resolve) => {
    finish = resolve;
  });
  jest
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
  expect(clipboardMonitor.getLastContent()).toEqual(text('B'));
});

it.each(['local', 'remote'] as const)(
  '仅 %s 按时返回时同步一次，相同内容不重复传输',
  async (side) => {
    sync.start(config, sources, apply);
    sync.confirmed(text('X'));
    for (let i = 0; i < 2; i++) {
      sync.start(config, sources, apply);
      sources[side].publish(text('Y'));
      await jest.advanceTimersByTimeAsync(1000);
    }
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(side, text('Y'), expect.any(AbortSignal));
  }
);

it('本地不可用时仍可下载；首次只有远端结果时只记录远端基准', async () => {
  for (const value of ['A', 'B']) {
    sync.start(config, sources, apply);
    sources.local.publish(null);
    sources.remote.publish(text(value));
    await jest.advanceTimersByTimeAsync(1000);
  }
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith('remote', text('B'), expect.any(AbortSignal));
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
  sync.start(cfg, sources, apply);
  sync.confirmed(text('X'));
  sync.start(cfg, sources, (side, value, signal) =>
    getClipboardChangedHandler().applySyncDecision(side, value, signal)
  );
  sources.local.publish(text('Y'));
  sources.remote.publish(item);
  await jest.advanceTimersByTimeAsync(1000);
  expect(copy).not.toHaveBeenCalled();
  sync.start(cfg, sources, apply);
  sources.local.publish(text('Y'));
  sources.remote.publish(item);
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).not.toHaveBeenCalled();
});

it('远端跨过截止时间后仍能更新卡片，按普通变化自动复制', async () => {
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
  sync.start(config, sources, apply);
  sync.confirmed(text('abc'));
  sync.start(config, sources, apply);
  sources.local.publish(text('Y'));
  sources.remote.publish(text('ABC'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).toHaveBeenCalledWith('local', text('Y'), expect.any(AbortSignal));
});

it('等待期间再次读取返回 null，保留本轮最后一次有效本机内容', async () => {
  sync.start(config, sources, apply);
  sync.confirmed(text('X'));
  sync.start(config, sources, apply);
  sources.local.publish(text('A'));
  sources.local.publish(text('B'));
  sources.local.publish(null);
  sources.remote.publish(text('X'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith('local', text('B'), expect.any(AbortSignal));
});

it('下拉刷新复用本轮判定，按原截止时间和优先规则处理刷新结果', async () => {
  const cfg = { ...config, conflictResolution: ConflictResolution.UseRemote };
  await configService.importConfig(JSON.stringify(cfg));
  await clipboardMonitor.start();
  jest.spyOn(localClipboard, 'getClipboardContent').mockResolvedValue(text('A'));
  jest.spyOn(WebDAVClient.prototype, 'getClipboard').mockResolvedValue({ ...text('B'), hash: 'B' });
  syncDecision.start(cfg, sources, apply);
  syncDecision.confirmed(text('X'));
  syncDecision.start(cfg, sources, apply);
  sources.local.publish(text('A'));
  sources.remote.publish(text('X'));
  await jest.advanceTimersByTimeAsync(500);
  await service.refreshMonitor();
  await jest.advanceTimersByTimeAsync(499);
  expect(apply).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith(
    'remote',
    expect.objectContaining(text('B')),
    expect.any(AbortSignal)
  );
});

it('下拉刷新只用按时返回的远端判定，迟到的本机读取继续完成', async () => {
  await configService.importConfig(JSON.stringify(config));
  await clipboardMonitor.start();
  let finish!: (item: ReturnType<typeof text>) => void;
  jest.spyOn(localClipboard, 'getClipboardContent').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  jest.spyOn(WebDAVClient.prototype, 'getClipboard').mockResolvedValue({ ...text('B'), hash: 'B' });
  syncDecision.start(config, sources, apply);
  syncDecision.confirmed(text('X'));
  syncDecision.start(config, sources, apply);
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
});

it('未在等待时下拉同时刷新两端，按配置开启一次新判定', async () => {
  AppState.currentState = 'active';
  await configService.importConfig(
    JSON.stringify({
      ...config,
      conflictResolution: ConflictResolution.UseRemote,
      syncWaitMs: 600,
    })
  );
  await service.start();
  syncDecision.confirmed(text('X'));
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
  finish(text('A'));
  await refresh;
  await jest.advanceTimersByTimeAsync(499);
  expect(Clipboard.setStringAsync).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith('B');
  expect(upload).not.toHaveBeenCalled();
});

it('上传成功后才返回的旧拉取结果不能覆盖本机', async () => {
  AppState.currentState = 'active';
  await configService.importConfig(JSON.stringify(config));
  await service.start();
  syncDecision.confirmed(text('X'));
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

it('判定结束后下拉立即开启新一轮判定，可打断上一轮未完成的传输', async () => {
  AppState.currentState = 'active';
  await configService.importConfig(JSON.stringify(config));
  await service.start();
  syncDecision.confirmed(text('X'));
  let finish!: () => void;
  const transfer = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const completed = jest.fn();
  const pending = jest.fn(async (_side, content, signal) => {
    await transfer;
    if (!signal.aborted) {
      completed(content);
    }
  });
  syncDecision.start(config, sources, pending);
  sources.local.publish(text('A'));
  await jest.advanceTimersByTimeAsync(1000);
  expect(pending).toHaveBeenCalledTimes(1);
  await clipboardMonitor.start();
  jest.spyOn(localClipboard, 'getClipboardContent').mockResolvedValue(text('A'));
  jest.spyOn(WebDAVClient.prototype, 'getClipboard').mockResolvedValue({ ...text('B'), hash: 'B' });
  await service.refreshMonitor();
  finish();
  await jest.advanceTimersByTimeAsync(1000);
  expect(completed).not.toHaveBeenCalled();
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith('B');
});

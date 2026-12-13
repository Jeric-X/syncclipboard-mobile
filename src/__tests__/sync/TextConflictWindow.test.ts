import { setJustSetLocalHash } from '@/services/sync/JustSetHash';
import { AppState } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import { configService } from '@/services/ConfigService';
import { getClipboardSyncService } from '@/services/sync/ClipboardSyncService';
import { remoteClipboardMonitor } from '@/services/sync/RemoteClipboardMonitor';
import { clipboardMonitor } from '@/services/clipboard/ClipboardMonitor';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { getClientService } from '@/services/client/ClientService';
import { networkAutoSwitchService } from '@/services/NetworkAutoSwitchService';
import { getClipboardChangedHandler } from '@/services/sync/ClipboardChangedHandler';

import AsyncStorage from '@react-native-async-storage/async-storage';
import { ClipboardSnapshots } from '@/services/clipboard/ClipboardSnapshots';
import { textSyncBaseline } from '@/services/sync/TextSyncBaseline';
import { TextConflictWindow } from '@/services/sync/TextConflictWindow';
import { ConflictResolution } from '@/types/sync';
import { DEFAULT_APP_CONFIG } from '@/types/storage';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  removeItem: jest.fn(),
}));

const text = (value: string) => ({
  type: 'Text' as const,
  text: value,
  profileHash: value,
  hasData: false,
});
const config = { ...DEFAULT_APP_CONFIG, autoSync: true };
const server = { id: 'one', type: 'webdav' as const, url: 'https://one.example' };
const local = new ClipboardSnapshots();
const remote = new ClipboardSnapshots();
const upload = jest.fn(async () => {});
const copy = jest.fn(async () => {});
const window = new TextConflictWindow(local, remote, upload, copy);
let stored: string | null;

describe('文本方向判定', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    stored = null;
    jest.mocked(AsyncStorage.getItem).mockImplementation(async () => stored);
    jest.mocked(AsyncStorage.setItem).mockImplementation(async (_, value) => {
      stored = value;
    });
    jest.mocked(AsyncStorage.removeItem).mockImplementation(async () => {
      stored = null;
    });
    textSyncBaseline.select(server);
  });

  afterEach(() => {
    window.cancel();
    jest.useRealTimers();
  });

  function observe(left: string | null, right: string | null) {
    local.beginRead()(left ? text(left) : null);
    remote.beginRead()(right ? text(right) : null);
  }

  it('首次只记录不同的两侧，窗口外立即放行', async () => {
    window.open(config);
    observe('A', 'B');
    expect(window.defer(local, text('A'))).toBe(true);
    await jest.advanceTimersByTimeAsync(1000);
    expect(await textSyncBaseline.read()).toEqual({ local: 'A', remote: 'B' });
    expect(window.defer(remote, text('C'))).toBe(false);
    expect(upload).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
  });

  it.each([
    ['A', 'B', ConflictResolution.UseLocal, 1, 0],
    ['A', 'B', ConflictResolution.UseRemote, 0, 1],
    ['A', 'B', ConflictResolution.Skip, 0, 0],
    ['A', 'X', ConflictResolution.UseRemote, 1, 0],
    ['X', 'B', ConflictResolution.UseLocal, 0, 1],
    ['X', 'X', ConflictResolution.UseLocal, 0, 0],
    ['A', 'A', ConflictResolution.UseRemote, 0, 0],
    [null, 'B', ConflictResolution.UseRemote, 0, 0],
    ['A', null, ConflictResolution.UseLocal, 0, 0],
  ] as const)('X/X → %s/%s，策略 %s', async (left, right, conflictResolution, uploads, copies) => {
    const original = { local: 'X', remote: 'X' };
    await textSyncBaseline.confirm(original);
    window.open({ ...config, conflictResolution });
    observe('earlier', 'earlier');
    await jest.advanceTimersByTimeAsync(999);
    expect(upload).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
    observe(left, right);
    await jest.advanceTimersByTimeAsync(1);
    expect(upload).toHaveBeenCalledTimes(uploads);
    expect(copy).toHaveBeenCalledTimes(copies);
    if (uploads) {
      expect(upload).toHaveBeenCalledWith(text('A'), expect.any(AbortSignal));
    }
    if (copies) {
      expect(copy).toHaveBeenCalledWith(text('B'), expect.any(AbortSignal));
    }
    const confirmed = left && right && !uploads && !copies;
    expect(await textSyncBaseline.read()).toEqual(
      confirmed ? { local: left, remote: right } : original
    );
  });

  it('冷启动恢复上次基准，首次读取超时后不把迟到的旧文本当作新变化', async () => {
    await textSyncBaseline.confirm({ local: 'X', remote: 'X' });
    window.open(config);
    local.beginRead()(text('A'));
    const slow = remote.beginRead();
    await jest.advanceTimersByTimeAsync(1000);
    const b = text('B');
    slow(b);
    expect(window.defer(remote, b)).toBe(true);
    expect(window.defer(remote, text('C'))).toBe(false);
    expect(await textSyncBaseline.read()).toEqual({ local: 'X', remote: 'X' });
    expect(upload).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
  });

  it('远端连接耗时超过窗口时，首次拉取不覆盖本地，后续变化立即复制', async () => {
    window.open(config);
    local.beginRead()(text('A'));
    await jest.advanceTimersByTimeAsync(1000);
    const first = text('B');
    remote.beginRead()(first);
    expect(window.defer(remote, first)).toBe(true);
    const next = text('C');
    remote.beginRead()(next);
    expect(window.defer(remote, next)).toBe(false);
  });

  it('选服慢时先暂缓写入，监听器就绪后计时，手动同步使旧窗口失效', async () => {
    window.open(config, true);
    await jest.advanceTimersByTimeAsync(3000);
    expect(window.defer(local, text('A'))).toBe(true);
    window.monitorsReady();
    observe('A', 'B');
    await textSyncBaseline.write(
      async () => text('C'),
      (item) => item
    );
    expect(window.defer(local, text('D'))).toBe(true);
    await jest.advanceTimersByTimeAsync(1000);
    expect(window.defer(local, text('E'))).toBe(false);
    expect(await textSyncBaseline.read()).toEqual({ local: 'C', remote: 'C' });
  });

  it('窗口内更新规则保留观察结果，关闭窗口立即放行', async () => {
    await textSyncBaseline.confirm({ local: 'X', remote: 'X' });
    window.open({ ...config, conflictResolution: ConflictResolution.UseLocal });
    observe('A', 'B');
    window.update({
      ...config,
      conflictWindowMs: 2000,
      conflictResolution: ConflictResolution.UseRemote,
    });
    await jest.advanceTimersByTimeAsync(1000);
    expect(upload).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1000);
    expect(copy).toHaveBeenCalledTimes(1);
    window.open(config);
    window.update({ ...config, conflictWindowMs: 0 });
    expect(window.defer(local, text('C'))).toBe(false);
  });

  it.each(['local', 'remote'])(
    '另一端保持图片时，只同步窗口内实际观察到的新文本 %s',
    async (source) => {
      const from = source === 'local' ? local : remote;
      const other = source === 'local' ? remote : local;
      const image = { ...text('I'), type: 'Image' as const, hasData: true };
      window.open(config);
      from.beginRead()(text('A'));
      other.beginRead()(image);
      await jest.advanceTimersByTimeAsync(1000);
      expect(upload).not.toHaveBeenCalled();
      expect(copy).not.toHaveBeenCalled();
      window.open(config);
      from.beginRead()(text('A'));
      other.beginRead()(image);
      from.beginRead()(text('B'));
      await jest.advanceTimersByTimeAsync(1000);
      expect(source === 'local' ? upload : copy).toHaveBeenCalledWith(
        text('B'),
        expect.any(AbortSignal)
      );
      expect(source === 'local' ? copy : upload).not.toHaveBeenCalled();
    }
  );

  it('已观察到图片变为文本，即使远端仍为图片也能上传新文本', async () => {
    const image = { ...text('I'), type: 'Image' as const, hasData: true };
    window.open(config);
    local.beginRead()(image);
    remote.beginRead()(image);
    local.beginRead()(text('B'));
    await jest.advanceTimersByTimeAsync(1000);
    expect(upload).toHaveBeenCalledWith(text('B'), expect.any(AbortSignal));
  });

  it('零秒关闭，退后台取消旧窗口，回前台使用自定义时长', async () => {
    await textSyncBaseline.confirm({ local: 'X', remote: 'X' });
    window.open({ ...config, conflictWindowMs: 0 });
    expect(window.defer(local, text('A'))).toBe(false);
    window.open(config);
    observe('A', 'X');
    window.cancel();
    window.open({ ...config, conflictWindowMs: 3000 });
    observe('X', 'B');
    await jest.advanceTimersByTimeAsync(2999);
    expect(upload).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(copy).toHaveBeenCalledTimes(1);
  });
});
jest.mock('@/services/history/HistoryService', () => ({
  historyService: {
    addChangeCallback: jest.fn(),
    addRemoteContent: jest.fn(async () => ({})),
    addLocalContent: jest.fn(),
  },
}));
jest.mock('@/services/notification/ForegroundNotification', () => ({
  updateForegroundNotification: jest.fn(),
}));
jest.mock('@/utils/clipboardProxy', () => ({}));
jest.mock('native-timer', () => ({ setTimer: jest.fn(() => 'timer'), clearTimer: jest.fn() }));

describe('同步服务前台窗口', () => {
  const service = getClipboardSyncService();
  const values = new Map<string, string>();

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
    ['local', 'A', 'A'],
    ['remote', 'B', 'B'],
    ['skip', 'A', 'B'],
  ])(
    '冷启动建立 X/X，回前台 %s 处理 A/B，窗口后立即上传',
    async (conflictResolution, expectedLocal, expectedRemote) => {
      jest.useFakeTimers();
      jest.mocked(Clipboard.setStringAsync).mockClear();
      values.clear();
      jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => values.get(key) ?? null);
      jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {
        values.set(key, value);
      });
      jest.mocked(AsyncStorage.removeItem).mockImplementation(async (key) => {
        values.delete(key);
      });
      await configService.importConfig(
        JSON.stringify({
          servers: [{ type: 'webdav', id: 'one', url: 'https://test.example' }],
          activeServerIndex: 0,
          autoSync: true,
          conflictResolution,
          enableBackgroundTasks: true,
          enableBackgroundUpload: true,
          syncToastEnabled: false,
        })
      );
      AppState.currentState = 'inactive';
      const listen = jest
        .spyOn(AppState, 'addEventListener')
        .mockReturnValue({ remove: jest.fn() } as never);
      let left = 'X';
      let right = 'X';
      jest.spyOn(localClipboard, 'getClipboardContent').mockImplementation(async () => text(left));
      jest
        .spyOn(WebDAVClient.prototype, 'getClipboard')
        .mockImplementation(async () => ({ ...text(right), hash: right }));
      jest.spyOn(networkAutoSwitchService, 'ensureCurrentServer').mockResolvedValue(undefined);
      const upload = jest
        .spyOn(getClientService(), 'setRemoteClipboard')
        .mockImplementation(async (content) => {
          right = content.text;
        });
      jest.mocked(Clipboard.setStringAsync).mockImplementation(async (value) => {
        left = value;
        return true;
      });
      await service.start(true);
      const state = listen.mock.calls[0][1];
      // 远端监听器在前台策略分发之前就可能收到首份内容。
      await remoteClipboardMonitor.refresh();
      await jest.advanceTimersByTimeAsync(0);
      expect(Clipboard.setStringAsync).not.toHaveBeenCalled();
      service.monitorsReady();
      AppState.currentState = 'active';
      state('active');
      await clipboardMonitor.start();
      clipboardMonitor.handleForeground();
      await remoteClipboardMonitor.refresh();
      await jest.advanceTimersByTimeAsync(1000);
      expect(await textSyncBaseline.read()).toEqual({ local: 'X', remote: 'X' });
      state('background');
      setJustSetLocalHash('C');
      left = 'A';
      right = 'B';
      state('active');
      service.monitorsReady();
      await clipboardMonitor.triggerCheck();
      await remoteClipboardMonitor.refresh();
      await jest.advanceTimersByTimeAsync(999);
      expect([left, right]).toEqual(['A', 'B']);
      await jest.advanceTimersByTimeAsync(1);
      expect([left, right]).toEqual([expectedLocal, expectedRemote]);
      expect(await textSyncBaseline.read()).toEqual({
        local: expectedLocal,
        remote: expectedRemote,
      });
      upload.mockClear();
      left = 'C';
      await clipboardMonitor.triggerCheck();
      await jest.advanceTimersByTimeAsync(0);
      expect(right).toBe('C');
      expect(upload).toHaveBeenCalledTimes(1);

      right = 'D';
      await remoteClipboardMonitor.refresh();
      await jest.advanceTimersByTimeAsync(0);
      expect(left).toBe('D');

      // 模拟保留后台监听时已成功同步的文本，恢复后两侧都能读到同一值。
      AppState.currentState = 'background';
      state('background');
      left = 'E';
      await clipboardMonitor.triggerCheck();
      await jest.advanceTimersByTimeAsync(0);
      expect(right).toBe('E');
      expect(await textSyncBaseline.read()).toEqual({ local: 'E', remote: 'E' });
      upload.mockClear();
      jest.mocked(Clipboard.setStringAsync).mockClear();
      AppState.currentState = 'active';
      state('active');
      service.monitorsReady();
      await clipboardMonitor.triggerCheck();
      await remoteClipboardMonitor.refresh();
      await jest.advanceTimersByTimeAsync(1000);
      expect(upload).not.toHaveBeenCalled();
      expect(Clipboard.setStringAsync).not.toHaveBeenCalled();

      right = 'F';
      await configService.updateServer(0, { url: 'https://other.example' });
      await remoteClipboardMonitor.refresh();
      await jest.advanceTimersByTimeAsync(1000);
      expect(await textSyncBaseline.read()).toEqual({ local: 'E', remote: 'F' });
      expect([left, right]).toEqual(['E', 'F']);
    }
  );
});

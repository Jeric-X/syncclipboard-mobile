import { AppState } from 'react-native';
import { configService } from '@/services/ConfigService';
import { clipboardMonitor } from '@/services/clipboard/ClipboardMonitor';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { uploadLocalClipboard } from '@/services/sync/ClipboardSyncActions';
import { pauseAutoSync } from '@/services/sync/autoSyncPause';
import { getClipboardSyncService } from '@/services/sync/ClipboardSyncService';
import type { ClipboardContent } from '@/types/clipboard';
import { DEFAULT_APP_CONFIG } from '@/types/storage';

jest.mock('expo-application', () => ({ nativeApplicationVersion: '1.0.0' }));
jest.mock('@/utils/clipboardProxy', () => ({}));
jest.mock('@/utils/index', () => ({ isTextInvalid: (text: string) => !text }));
jest.mock('@/i18n', () => ({ t: (key: string) => key }));
jest.mock('@/services/sync/ClipboardSyncActions', () => ({ uploadLocalClipboard: jest.fn() }));
jest.mock('@/services/StartupTiming', () => ({
  ...jest.requireActual('@/services/StartupTiming'),
  getStartupElapsedMs: () => 3000,
}));

const service = getClipboardSyncService();
const drain = () => new Promise<void>((resolve) => setImmediate(resolve));

afterEach(async () => {
  AppState.currentState = 'active';
  await service.stop();
  await clipboardMonitor.stop();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it.each(['退后台前', '后台退订后', '已回前台但尚未恢复订阅'])(
  '远端复制在%s完成，恢复后仅上传新的本地修改',
  async (timing) => {
    const remote: ClipboardContent = {
      type: 'Text',
      text: 'A',
      profileHash: timing + '-A',
      hasData: false,
    };
    const edited: ClipboardContent = { ...remote, text: 'C', profileHash: timing + '-C' };
    const read = jest.spyOn(localClipboard, 'getClipboardContent').mockResolvedValue(remote);
    jest
      .spyOn(configService, 'getConfig')
      .mockResolvedValue({ ...DEFAULT_APP_CONFIG, autoSync: true });
    jest
      .spyOn(configService, 'getActiveServer')
      .mockResolvedValue({ id: 'server', type: 'webdav', url: 'https://example.com' });
    AppState.currentState = 'active';
    await clipboardMonitor.start();
    await service.start();
    if (timing === '退后台前') {
      await localClipboard.setClipboardContent(remote, true);
    }
    AppState.currentState = 'background';
    await service.stop();
    await clipboardMonitor.handleBackground();
    if (timing === '后台退订后') {
      await localClipboard.setClipboardContent(remote, true);
    }
    AppState.currentState = 'active';
    if (timing === '已回前台但尚未恢复订阅') {
      await localClipboard.setClipboardContent(remote, true);
    }
    await service.start();
    clipboardMonitor.handleForeground();
    await drain();
    expect(uploadLocalClipboard).not.toHaveBeenCalled();

    read.mockResolvedValue(edited);
    await clipboardMonitor.triggerCheck();
    await drain();
    expect(uploadLocalClipboard).toHaveBeenCalledTimes(1);
    expect(uploadLocalClipboard).toHaveBeenCalledWith(edited, expect.any(AbortSignal));
  }
);

it('悬浮层中开始的本地读取在关闭后返回，只更新卡片，下一次修改正常上传', async () => {
  const old: ClipboardContent = {
    type: 'Text',
    text: 'old',
    profileHash: 'before-close',
    hasData: false,
  };
  const next = { ...old, text: 'next', profileHash: 'after-close' };
  jest
    .spyOn(configService, 'getConfig')
    .mockResolvedValue({ ...DEFAULT_APP_CONFIG, autoSync: true });
  jest
    .spyOn(configService, 'getActiveServer')
    .mockResolvedValue({ id: 'server', type: 'webdav', url: 'https://example.com' });
  const read = jest.spyOn(localClipboard, 'getClipboardContent').mockResolvedValue(null);
  AppState.currentState = 'active';
  await service.start();
  await clipboardMonitor.start();
  await drain();
  const close = pauseAutoSync();
  read.mockImplementationOnce(async () => {
    close();
    return old;
  });
  try {
    await clipboardMonitor.triggerCheck();
    await drain();
    expect(clipboardMonitor.getLastContent()).toBe(old);
    expect(uploadLocalClipboard).not.toHaveBeenCalled();
    read.mockResolvedValue(next);
    await clipboardMonitor.triggerCheck();
    await drain();
    expect(uploadLocalClipboard).toHaveBeenCalledWith(next, expect.any(AbortSignal));
  } finally {
    close();
  }
});

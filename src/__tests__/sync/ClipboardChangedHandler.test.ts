import type { ClipboardContent } from '@/types/clipboard';
import { AppState } from 'react-native';
import { DEFAULT_APP_CONFIG } from '../../types/storage';

jest.mock('react-native', () => ({
  AppState: { currentState: 'active' },
  Platform: { OS: 'android' },
  ToastAndroid: { SHORT: 0, show: jest.fn() },
}));

jest.mock('../../services/ConfigService', () => ({
  configService: {
    getConfig: jest.fn(),
    getActiveServer: jest.fn(),
  },
}));

jest.mock('../../services/sync/ClipboardSyncActions', () => ({
  uploadLocalClipboard: jest.fn(),
  downloadRemoteClipboard: jest.fn(),
}));

jest.mock('../../services/sync/JustSetHash', () => ({
  getJustUploadedHash: jest.fn(() => null),
  clearJustUploadedHash: jest.fn(),
  getJustSetLocalHash: jest.fn(() => null),
  clearJustSetLocalHash: jest.fn(),
}));

jest.mock('../../services/notification/ForegroundNotification', () => ({
  updateForegroundNotification: jest.fn(),
}));

jest.mock('../../services/history/HistoryService', () => ({
  historyService: {
    addRemoteContent: jest.fn(),
  },
}));

jest.mock('../../services/sync/SyncState', () => ({
  clipboardSyncState: {
    getState: jest.fn(() => ({ remoteContent: null })),
    setRemoteContent: jest.fn(),
  },
}));

jest.mock('../../services/sync/RemoteClipboardMonitor', () => ({
  remoteClipboardMonitor: {
    refresh: jest.fn(() => Promise.resolve()),
  },
}));

jest.mock('../../services/clipboard/LocalClipboard', () => ({
  localClipboard: {
    setClipboardContent: jest.fn(),
  },
}));

jest.mock('@/i18n', () => ({
  __esModule: true,
  default: { t: (key: string) => key },
}));

import { configService } from '../../services/ConfigService';
import { historyService } from '../../services/history/HistoryService';
import { clipboardSyncState } from '../../services/sync/SyncState';
import {
  uploadLocalClipboard,
  downloadRemoteClipboard,
} from '../../services/sync/ClipboardSyncActions';
import { localClipboard } from '../../services/clipboard/LocalClipboard';
import { textSyncBaseline } from '../../services/sync/TextSyncBaseline';
import { ClipboardChangedHandler } from '../../services/sync/ClipboardChangedHandler';
import * as startupClock from '../../services/StartupTiming';

const SYSTEM_START_TIME_MS = 2_728_733_964;

const content: ClipboardContent = {
  type: 'Text',
  text: 'changed text',
  profileHash: 'changed-hash',
  hasData: false,
};

describe('ClipboardChangedHandler 文本实时同步与窗口暂缓', () => {
  let handler: ClipboardChangedHandler;
  let copyToLocalClipboard: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(performance, 'now').mockReturnValue(SYSTEM_START_TIME_MS);
    jest
      .spyOn(startupClock, 'getStartupElapsedMs')
      .mockImplementation(startupClock.createStartupClock(() => performance.now()));
    handler = new ClipboardChangedHandler();
    copyToLocalClipboard = jest
      .spyOn(
        handler as unknown as {
          copyToLocalClipboard(value: ClipboardContent, signal: AbortSignal): Promise<void>;
        },
        'copyToLocalClipboard'
      )
      .mockResolvedValue();
    (configService.getConfig as jest.Mock).mockResolvedValue({
      autoSync: true,
      enableBackgroundTasks: false,
      enableBackgroundUpload: false,
    });
    (configService.getActiveServer as jest.Mock).mockResolvedValue({
      id: 'server',
      type: 'syncclipboard',
      url: 'https://example.com',
    });
    (historyService.addRemoteContent as jest.Mock).mockResolvedValue({});
    (uploadLocalClipboard as jest.Mock).mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([{ fileName: 'text.txt' }, { fileSize: 1 }])(
    '窗口不下载元数据不完整的长文本 %j',
    async (metadata) => {
      await handler.copyWindowText(
        { ...content, hasData: true, ...metadata },
        new AbortController().signal
      );
      expect(downloadRemoteClipboard).not.toHaveBeenCalled();
      expect(copyToLocalClipboard).not.toHaveBeenCalled();
    }
  );

  it.each([true, false])('上传完成后重新确认并发推送是否仍为当前远端文本 %s', async (current) => {
    const previous = textSyncBaseline.verifyRemote;
    textSyncBaseline.verifyRemote = jest.fn(async () => current);
    try {
      const pending = handler.processRemoteClipboardContent(content);
      textSyncBaseline.remoteReplaced();
      await pending;
      expect(textSyncBaseline.verifyRemote).toHaveBeenCalledTimes(1);
      expect(copyToLocalClipboard).toHaveBeenCalledTimes(current ? 1 : 0);
    } finally {
      textSyncBaseline.verifyRemote = previous;
    }
  });

  it('只开后台上传时保留原有的启动保护', async () => {
    jest.mocked(configService.getConfig).mockResolvedValue({
      ...DEFAULT_APP_CONFIG,
      autoSync: false,
      enableBackgroundTasks: true,
      enableBackgroundUpload: true,
    });
    await handler.handleAutoUpload(content);
    expect(uploadLocalClipboard).not.toHaveBeenCalled();
  });

  it('前台窗口过期的远端文本在后台返回也不复制', async () => {
    AppState.currentState = 'background';
    jest.spyOn(performance, 'now').mockReturnValue(SYSTEM_START_TIME_MS + 3000);
    try {
      await handler.processRemoteClipboardContent(content, true);
      expect(copyToLocalClipboard).not.toHaveBeenCalled();
    } finally {
      AppState.currentState = 'active';
    }
  });

  it('后台冷启动没有前台窗口，首次观察仍只建基准', async () => {
    AppState.currentState = 'background';
    try {
      await handler.handleAutoUpload(content);
      await handler.processRemoteClipboardContent({
        ...content,
        text: 'remote',
        profileHash: 'remote',
      });
      expect(uploadLocalClipboard).not.toHaveBeenCalled();
      expect(copyToLocalClipboard).not.toHaveBeenCalled();
    } finally {
      AppState.currentState = 'active';
    }
  });

  it('文本实时上传不再受旧的两秒基线限制', async () => {
    jest.spyOn(performance, 'now').mockReturnValue(SYSTEM_START_TIME_MS + 1_999);

    await handler.handleAutoUpload(content);

    expect(uploadLocalClipboard).toHaveBeenCalledWith(content);
  });

  it('两秒后首次本地内容正常上传', async () => {
    jest.spyOn(performance, 'now').mockReturnValue(SYSTEM_START_TIME_MS + 2_000);

    await handler.handleAutoUpload(content);

    expect(uploadLocalClipboard).toHaveBeenCalledWith(content);
  });

  it('自动上传等待被取消时跳过失败日志', async () => {
    jest.spyOn(performance, 'now').mockReturnValue(SYSTEM_START_TIME_MS + 2_000);
    const logError = jest.spyOn(console, 'error').mockImplementation(() => {});
    jest
      .mocked(uploadLocalClipboard)
      .mockRejectedValueOnce(Object.assign(new Error('Aborted'), { name: 'AbortError' }));

    await handler.handleAutoUpload(content);

    expect(uploadLocalClipboard).toHaveBeenCalledWith(content);
    expect(logError).not.toHaveBeenCalled();
  });

  it('窗口内远端文本只更新卡片', async () => {
    jest.spyOn(performance, 'now').mockReturnValue(SYSTEM_START_TIME_MS + 1_999);

    await handler.processRemoteClipboardContent({ ...content }, true);
    expect(clipboardSyncState.setRemoteContent).toHaveBeenCalledWith(content);

    expect(copyToLocalClipboard).not.toHaveBeenCalled();
  });

  it('两秒后首次远程内容正常复制到本地', async () => {
    jest.spyOn(performance, 'now').mockReturnValue(SYSTEM_START_TIME_MS + 2_000);

    await handler.processRemoteClipboardContent({ ...content });

    expect(copyToLocalClipboard).toHaveBeenCalledWith(content, expect.any(AbortSignal));
    expect(clipboardSyncState.setRemoteContent).toHaveBeenCalledWith(content);
  });

  it('窗口内已记录本地内容后，新变化仍正常上传', async () => {
    jest.spyOn(performance, 'now').mockReturnValue(SYSTEM_START_TIME_MS + 500);
    handler.setLastLocalProfileHash(content.profileHash!);
    const next = { ...content, text: 'new text', profileHash: 'new-hash' };
    jest.spyOn(performance, 'now').mockReturnValue(SYSTEM_START_TIME_MS + 1_000);

    await handler.handleAutoUpload(next);

    expect(uploadLocalClipboard).toHaveBeenCalledTimes(1);
    expect(uploadLocalClipboard).toHaveBeenCalledWith(next);
  });

  it('远端暂缓结束后，新变化仍正常复制', async () => {
    jest.spyOn(performance, 'now').mockReturnValue(SYSTEM_START_TIME_MS + 500);
    await handler.processRemoteClipboardContent({ ...content }, true);
    const next = { ...content, text: 'new text', profileHash: 'new-hash' };
    jest.spyOn(performance, 'now').mockReturnValue(SYSTEM_START_TIME_MS + 1_000);

    await handler.processRemoteClipboardContent(next);

    expect(copyToLocalClipboard).toHaveBeenCalledTimes(1);
    expect(copyToLocalClipboard).toHaveBeenCalledWith(next, expect.any(AbortSignal));
  });
  it('切服重置远端去重，暂缓的内容未写入', async () => {
    const fromA = { ...content, text: 'A', profileHash: 'hash-a' };
    const fromB = { ...content, text: 'B', profileHash: 'hash-b' };
    await handler.processRemoteClipboardContent(fromB, true);
    await handler.processRemoteClipboardContent(fromA);
    handler.resetLastRemoteProfileHash();
    await handler.processRemoteClipboardContent(fromB);

    expect(copyToLocalClipboard.mock.calls.map(([item]) => item)).toEqual([fromA, fromB]);
  });

  it('清除本地去重哈希后仍上传下一条内容', async () => {
    handler.setLastLocalProfileHash(content.profileHash!);
    handler.resetLastLocalProfileHash();
    const next = { ...content, text: 'next', profileHash: 'next-hash' };
    await handler.handleAutoUpload(next);

    expect(jest.mocked(uploadLocalClipboard).mock.calls).toEqual([[next]]);
  });
});

describe('远程图片自动复制', () => {
  let handler: ClipboardChangedHandler;
  const image: ClipboardContent = {
    type: 'Image',
    text: '',
    profileHash: 'image-hash',
    hasData: true,
    fileName: 'image.png',
    fileSize: 1024,
  };
  const downloadedImage = { ...image, fileUri: 'file:///image.png' };

  beforeEach(() => {
    jest.clearAllMocks();
    handler = new ClipboardChangedHandler();
    AppState.currentState = 'active';
    jest.spyOn(startupClock, 'getStartupElapsedMs').mockReturnValue(3_000);
    (configService.getConfig as jest.Mock).mockResolvedValue({
      ...DEFAULT_APP_CONFIG,
      autoSync: true,
    });
    (configService.getActiveServer as jest.Mock).mockResolvedValue({ id: 'server' });
    (historyService.addRemoteContent as jest.Mock).mockResolvedValue({});
    (downloadRemoteClipboard as jest.Mock).mockResolvedValue(downloadedImage);
  });

  afterEach(() => {
    AppState.currentState = 'active';
    jest.restoreAllMocks();
  });

  it('默认下载并自动复制图片，重复通知不会再次复制', async () => {
    await handler.processRemoteClipboardContent({ ...image });
    await handler.processRemoteClipboardContent({ ...image });

    expect(downloadRemoteClipboard).toHaveBeenCalledTimes(1);
    expect(localClipboard.setClipboardContent).toHaveBeenCalledTimes(1);
    expect(localClipboard.setClipboardContent).toHaveBeenCalledWith(
      downloadedImage,
      true,
      expect.any(AbortSignal)
    );
  });

  it('开启仅自动复制文字后仍下载图片，但不复制图片，文字仍正常复制', async () => {
    (configService.getConfig as jest.Mock).mockResolvedValue({
      ...DEFAULT_APP_CONFIG,
      autoSync: true,
      autoCopyTextOnly: true,
    });

    await handler.processRemoteClipboardContent({ ...image });

    expect(downloadRemoteClipboard).toHaveBeenCalledWith(image, undefined, expect.any(AbortSignal));
    expect(clipboardSyncState.setRemoteContent).toHaveBeenCalledWith(downloadedImage);
    expect(localClipboard.setClipboardContent).not.toHaveBeenCalled();

    await handler.processRemoteClipboardContent({ ...content });
    expect(localClipboard.setClipboardContent).toHaveBeenCalledWith(
      content,
      true,
      expect.any(AbortSignal),
      true
    );
  });

  it.each([false, true])('后台下载遵守仅自动复制文字开关：%s', async (textOnly) => {
    AppState.currentState = 'background';
    (configService.getConfig as jest.Mock).mockResolvedValue({
      ...DEFAULT_APP_CONFIG,
      autoSync: false,
      enableBackgroundTasks: true,
      enableBackgroundDownload: true,
      autoCopyTextOnly: textOnly,
    });

    await handler.processRemoteClipboardContent({ ...image });

    expect(localClipboard.setClipboardContent).toHaveBeenCalledTimes(textOnly ? 0 : 1);
  });

  it('自动同步和后台下载均关闭时不自动复制图片', async () => {
    (configService.getConfig as jest.Mock).mockResolvedValue({
      ...DEFAULT_APP_CONFIG,
      autoSync: false,
      enableBackgroundDownload: false,
    });

    await handler.processRemoteClipboardContent({ ...image });

    expect(localClipboard.setClipboardContent).not.toHaveBeenCalled();
  });

  it('复用历史中已下载的图片并复制', async () => {
    (historyService.addRemoteContent as jest.Mock).mockResolvedValue({
      fileUri: downloadedImage.fileUri,
    });

    await handler.processRemoteClipboardContent({ ...image });

    expect(downloadRemoteClipboard).not.toHaveBeenCalled();
    expect(localClipboard.setClipboardContent).toHaveBeenCalledWith(
      downloadedImage,
      true,
      expect.any(AbortSignal)
    );
  });

  it('超过大小限制的图片不下载也不复制', async () => {
    await handler.processRemoteClipboardContent({ ...image, fileSize: 6 * 1024 * 1024 });

    expect(downloadRemoteClipboard).not.toHaveBeenCalled();
    expect(localClipboard.setClipboardContent).not.toHaveBeenCalled();
  });

  it('下载失败时不复制图片', async () => {
    (downloadRemoteClipboard as jest.Mock).mockRejectedValueOnce(
      Object.assign(new Error('cancelled'), { name: 'AbortError' })
    );

    await handler.processRemoteClipboardContent({ ...image });

    expect(localClipboard.setClipboardContent).not.toHaveBeenCalled();
  });

  it('缺少本地图片文件时不复制，即使包含描述文字', async () => {
    await handler.processRemoteClipboardContent({
      ...image,
      text: 'image description',
      fileSize: undefined,
    });

    expect(localClipboard.setClipboardContent).not.toHaveBeenCalled();
  });

  it('启动基线只下载图片，不覆盖剪贴板', async () => {
    jest.spyOn(startupClock, 'getStartupElapsedMs').mockReturnValue(1_000);

    await handler.processRemoteClipboardContent({ ...image });

    expect(downloadRemoteClipboard).toHaveBeenCalled();
    expect(localClipboard.setClipboardContent).not.toHaveBeenCalled();
  });

  it.each(['File', 'Group'] as const)('不自动复制 %s 类型', async (type) => {
    (historyService.addRemoteContent as jest.Mock).mockResolvedValue({
      fileUri: downloadedImage.fileUri,
    });

    await handler.processRemoteClipboardContent({ ...image, type });

    expect(localClipboard.setClipboardContent).not.toHaveBeenCalled();
  });
});

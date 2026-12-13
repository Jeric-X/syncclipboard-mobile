import * as Clipboard from 'expo-clipboard';
import { File } from 'expo-file-system';
import { configService } from '@/services/ConfigService';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { getClipboardChangedHandler } from '@/services/sync/ClipboardChangedHandler';
import { getClipboardSyncService } from '@/services/sync/ClipboardSyncService';
import { getStartupElapsedMs } from '@/services/StartupTiming';
import type { ClipboardContent } from '@/types/clipboard';

jest.mock('expo-application', () => ({ nativeApplicationVersion: '1.0.0' }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
}));
jest.mock('@/utils/index', () => ({ isTextInvalid: (text: string) => !text }));
jest.mock('@/i18n', () => ({ t: (key: string) => key }));
jest.mock('@/services/notification/ForegroundNotification', () => ({}));
jest.mock('@/utils/clipboardProxy', () => ({}));
jest.mock('@/services/history/HistoryService', () => ({
  historyService: {
    addChangeCallback: jest.fn(),
    addRemoteContent: jest.fn(async () => ({})),
  },
}));
jest.mock('@/services/StartupTiming', () => ({
  ...jest.requireActual('@/services/StartupTiming'),
  getStartupElapsedMs: jest.fn(),
}));

test('读取长文本期间切服，跳过旧写入并允许新服务器复制同一附件', async () => {
  await configService.importConfig(
    JSON.stringify({
      servers: [
        { id: 'a', type: 'webdav', url: 'https://a.example' },
        { id: 'b', type: 'webdav', url: 'https://b.example' },
      ],
      activeServerIndex: 0,
      autoSync: true,
    })
  );
  getClipboardSyncService();
  jest.mocked(getStartupElapsedMs).mockReturnValue(3000);
  const handler = getClipboardChangedHandler();
  const copied = jest.fn();
  localClipboard.registerRemoteCopiedCallback(copied);
  const fullText = '来自附件的全文'.repeat(200);
  const content: ClipboardContent = {
    type: 'Text',
    text: fullText.slice(0, 200),
    hasData: true,
    profileHash: 'attachment',
    fileUri: 'file:///attachment.txt',
  };
  let startRead!: () => void;
  const reading = new Promise<void>((resolve) => {
    startRead = resolve;
  });
  let finishRead!: (value: string) => void;
  const pending = new Promise<string>((resolve) => {
    finishRead = resolve;
  });
  const readText = jest
    .fn()
    .mockResolvedValue(fullText)
    .mockImplementationOnce(() => {
      startRead();
      return pending;
    });
  (File as unknown as jest.Mock).mockImplementation(() => ({ text: readText }));
  try {
    const fromA = handler.processRemoteClipboardContent(content);
    await reading;
    await configService.setActiveServerById('b');
    finishRead(fullText);
    await fromA;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(Clipboard.setStringAsync).not.toHaveBeenCalled();
    expect(copied).not.toHaveBeenCalled();

    await handler.processRemoteClipboardContent(content);
    expect(Clipboard.setStringAsync).toHaveBeenCalledTimes(1);
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(fullText);
    expect(copied).toHaveBeenCalledTimes(1);
  } finally {
    finishRead(fullText);
    localClipboard.registerRemoteCopiedCallback(null);
  }
});

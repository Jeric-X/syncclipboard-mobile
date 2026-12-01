import { createHash } from 'node:crypto';
import * as Clipboard from 'expo-clipboard';
import { File } from 'expo-file-system';
import { LocalClipboard } from '@/services/clipboard/LocalClipboard';
import { uploadForSyncClipboard } from '@/services/client/SyncClipboardClient';
import type { HistorySyncService } from '@/services/history/HistorySyncService';
import { getHistoryTransferQueue } from '@/services/history/HistoryTransferQueue';
import { getReadyHistorySyncService } from '@/services/history/historySyncReadiness';
import { historyStorage } from '@/storage/HistoryStorage';
import { createHistoryItem } from '@/types/clipboard';
import { createContentFromText } from '@/utils/clipboard/clipboardContentUtils';
import { contentToProfileDto, profileDtoToContent } from '@/utils/clipboard/convert';
import * as clipboardProxy from '@/utils/clipboardProxy';
import { getHistoryFileUri } from '@/utils/fileStorage';

jest.mock('@/utils/clipboardProxy', () => ({
  hasStringAsync: jest.fn().mockResolvedValue(true),
  getStringAsync: jest.fn(),
}));
jest.mock('@/services/history/HistoryService', () => ({ historyService: {} }));
jest.mock('@/services/history/HistoryTransferQueue', () => {
  const queue = { executeImmediateUpload: jest.fn() };
  return { getHistoryTransferQueue: () => queue };
});
jest.mock('@/services/history/historySyncReadiness', () => ({
  getReadyHistorySyncService: jest.fn(),
}));
jest.mock('@/storage/HistoryStorage', () => ({
  historyStorage: { getItem: jest.fn() },
}));
jest.mock('@/utils/fileStorage', () => ({
  prepareTempFilePath: (name: string) => 'file:///temp/' + name,
  getHistoryFileUri: jest.fn(),
}));
jest.mock('@/utils/fileActions', () => ({}));
jest.mock('@/utils/index', () => ({ isTextInvalid: (text: unknown) => text == null }));

const clipboard = new LocalClipboard();
const short = '中\n😀'.repeat(250);
const long = short + '文';
const files = new Map<string, Uint8Array>();

beforeEach(() => {
  jest.clearAllMocks();
  files.clear();
  jest.mocked(historyStorage.getItem).mockResolvedValue(null);
  jest.mocked(File).mockImplementation((base, name) => {
    const uri = typeof base === 'string' ? base : base.uri + '/' + name;
    return {
      uri,
      exists: files.has(uri),
      size: files.get(uri)?.length || 0,
      write: (bytes: Uint8Array) => {
        files.set(uri, bytes);
      },
      text: async () => new TextDecoder().decode(files.get(uri)),
    } as unknown as File;
  });
});

describe.each([
  { name: 'share', read: createContentFromText },
  {
    name: 'system clipboard',
    read: async (text: string) => {
      jest.mocked(clipboardProxy.getStringAsync).mockResolvedValue(text);
      return (await clipboard.getClipboardContent())!;
    },
  },
])('$name', ({ read }) => {
  it('keeps 1000 UTF-16 units inline', async () => {
    const profile = await contentToProfileDto(await read(short));
    expect(profile).toMatchObject({ type: 'Text', text: short, hasData: false });
    expect(files.size).toBe(0);
  });

  it('round trips 1001 UTF-16 units through the profile and UTF-8 attachment', async () => {
    const content = await read(long);
    const hash = createHash('sha256').update(long).digest('hex').toUpperCase();
    const profile = await contentToProfileDto(content);
    expect(profile).toEqual({
      type: 'Text',
      text: short.slice(0, 200) + '...',
      hash,
      hasData: true,
      dataName: hash + '.txt',
      size: 1001,
    });
    const bytes = files.get(content.fileUri!)!;
    expect(Buffer.from(bytes)).toEqual(Buffer.from(long, 'utf8'));
    const fileUri = 'file:///downloaded/text.txt';
    files.set(fileUri, bytes);
    await clipboard.setClipboardContent({ ...profileDtoToContent(profile), fileUri });
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(long);
  });

  it('reuses older inline long text directly', async () => {
    const hash = createHash('sha256').update(long).digest('hex').toUpperCase();
    jest.mocked(historyStorage.getItem).mockResolvedValue(
      createHistoryItem({
        type: 'Text',
        text: long,
        hasData: false,
        profileHash: hash,
        timestamp: 1,
      })
    );
    expect(await read(long)).toMatchObject({ hasData: false, text: long, profileHash: hash });
    expect(files.size).toBe(0);
  });

  it('builds the attachment from the full text when the old download is incomplete', async () => {
    const hash = createHash('sha256').update(long).digest('hex').toUpperCase();
    const partial = 'file:///history/partial.txt';
    files.set(partial, new TextEncoder().encode('incomplete'));
    jest.mocked(getHistoryFileUri).mockResolvedValue(partial);
    jest.mocked(historyStorage.getItem).mockResolvedValue(
      createHistoryItem({
        type: 'Text',
        text: 'preview',
        hasData: true,
        dataName: 'partial.txt',
        profileHash: hash,
        timestamp: 1,
      })
    );
    const content = await read(long);
    expect(Buffer.from(files.get(content.fileUri!)!)).toEqual(Buffer.from(long, 'utf8'));
  });

  it('reuses a stored text attachment with its original name', async () => {
    const hash = createHash('sha256').update(long).digest('hex').toUpperCase();
    const fileUri = 'file:///history/original.txt';
    files.set(fileUri, new TextEncoder().encode(long));
    jest.mocked(historyStorage.getItem).mockResolvedValue(
      createHistoryItem({
        type: 'Text',
        text: short.slice(0, 200) + '...',
        hasData: true,
        dataName: 'original.txt',
        fileUri,
        profileHash: hash,
        timestamp: 1,
      })
    );
    jest.mocked(getHistoryFileUri).mockResolvedValue(fileUri);
    expect(await read(long)).toMatchObject({
      hasData: true,
      fileUri,
      fileName: 'original.txt',
      profileHash: hash,
    });
    expect(files.size).toBe(1);
  });
});

it('waits for history startup and honors cancellation before enqueuing a text attachment', async () => {
  const content = await createContentFromText(long);
  const controller = new AbortController();
  let markReady!: (service: HistorySyncService) => void;
  jest.mocked(getReadyHistorySyncService).mockReturnValueOnce(
    new Promise((resolve) => {
      markReady = resolve;
    })
  );
  const upload = uploadForSyncClipboard(content, undefined, controller.signal);
  expect(getHistoryTransferQueue().executeImmediateUpload).not.toHaveBeenCalled();
  controller.abort();
  await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
  markReady({} as HistorySyncService);
  expect(getHistoryTransferQueue().executeImmediateUpload).not.toHaveBeenCalled();
});

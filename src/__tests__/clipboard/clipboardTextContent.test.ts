import { createHash } from 'node:crypto';
import * as Clipboard from 'expo-clipboard';
import { nativeCalculateFileHash } from 'native-util';
import { File } from 'expo-file-system';
import { LocalClipboard } from '@/services/clipboard/LocalClipboard';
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
jest.mock('@/storage/HistoryStorage', () => ({
  historyStorage: { getItem: jest.fn() },
}));
jest.mock('@/utils/fileStorage', () => ({
  getLongTextCacheDirectory: () => ({ uri: 'file:///long_text' }),
  prepareTempFilePath: (name: string) => 'file:///temp/' + name,
  getHistoryFileUri: jest.fn(),
}));
jest.mock('@/utils/index', () => ({ isTextInvalid: (text: unknown) => text == null }));

const clipboard = new LocalClipboard();
const short = '中\n😀'.repeat(250);
const long = short + '文';
const files = new Map<string, Uint8Array>();

beforeEach(() => {
  jest.clearAllMocks();
  files.clear();
  jest
    .mocked(nativeCalculateFileHash)
    .mockImplementation(async (uri) =>
      createHash('sha256').update(files.get(uri)!).digest('hex').toUpperCase()
    );
  jest.mocked(historyStorage.getItem).mockResolvedValue(null);
  jest.mocked(File).mockImplementation((base, name) => {
    const uri = typeof base === 'string' ? base : base.uri + '/' + name;
    return {
      uri,
      exists: files.has(uri),
      get size() {
        return files.get(uri)?.length || 0;
      },
      write: async (bytes: Uint8Array) => {
        await Promise.resolve();
        files.set(uri, bytes);
      },
      text: async () => new TextDecoder().decode(files.get(uri)),
    } as unknown as File;
  });
});

describe('long text cache', () => {
  const text = 'aé中😀'.repeat(250);
  const bytes = new TextEncoder().encode(text);
  const name = createHash('sha256').update(text).digest('hex').toUpperCase() + '.txt';
  const uri = 'file:///long_text/' + name;

  it('isolates the attachment from a same-name ordinary file of the same size', async () => {
    const ordinary = 'file:///temp/' + name;
    const other = new Uint8Array(bytes.length);
    files.set(ordinary, other);
    const content = await createContentFromText(text);
    expect(content).toMatchObject({ fileUri: uri, fileName: name, fileSize: text.length });
    expect(files.get(uri)).toEqual(bytes);
    expect(files.get(ordinary)).toBe(other);
  });

  it('reuses a matching UTF-8 size without encoding the text or rewriting the file', async () => {
    files.set(uri, bytes);
    const encode = jest.spyOn(TextEncoder.prototype, 'encode');
    try {
      const content = await createContentFromText(text);
      expect(content.fileUri).toBe(uri);
      expect(encode).not.toHaveBeenCalled();
      expect(files.get(uri)).toBe(bytes);
    } finally {
      encode.mockRestore();
    }
  });

  it('keeps the full text when the cache write rejects', async () => {
    const write = jest.fn().mockRejectedValue(new Error('disk full'));
    jest.mocked(File).mockReturnValueOnce({ uri, exists: false, write } as unknown as File);
    expect(await createContentFromText(text)).toMatchObject({ text, hasData: false });
  });

  it('falls back to inline text on a short write and repairs it on retry', async () => {
    jest.mocked(File).mockImplementationOnce(
      () =>
        ({
          uri,
          exists: false,
          size: 1,
          write: () => files.set(uri, bytes.slice(0, 1)),
        }) as unknown as File
    );
    expect(await createContentFromText(text)).toMatchObject({ text, hasData: false });
    expect(await createContentFromText(text)).toMatchObject({ fileUri: uri, hasData: true });
    expect(files.get(uri)).toEqual(bytes);
  });

  it.each([0, text.length, bytes.length - 1, bytes.length + 1])(
    'rewrites stale or interrupted cache entries of size %i',
    async (size) => {
      const first = await createContentFromText(text);
      files.set(first.fileUri!, new Uint8Array(size));
      const content = await createContentFromText(text);
      expect(content.fileUri).toBe(first.fileUri);
      expect(files.get(first.fileUri!)).toEqual(bytes);
    }
  );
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
    expect(profile).not.toHaveProperty('transferDataHash');
    expect(nativeCalculateFileHash).not.toHaveBeenCalled();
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
      transferDataHash: hash,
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

describe.each(['😀', '👍🏽', '❤️', '🇨🇳', '👩‍👩‍👧‍👦'])('preview boundary with %s', (emoji) => {
  it('omits the entire emoji if it straddles the limit', async () => {
    const prefix = '中'.repeat(201 - emoji.length);
    const text = prefix + emoji + long;
    const content = await clipboard.getTextContentFromString(text);
    expect(content.text).toBe(prefix + '...');
    expect(Buffer.from(files.get(content.fileUri!)!)).toEqual(Buffer.from(text));
  });

  it('keeps an emoji ending exactly at the limit', async () => {
    const prefix = '中'.repeat(200 - emoji.length) + emoji;
    const content = await clipboard.getTextContentFromString(prefix + long);
    expect(content.text).toBe(prefix + '...');
  });
});

it('does not split emoji when reconstructing a missing history preview', async () => {
  const prefix = 'A'.repeat(199);
  const text = prefix + '😀' + long;
  const fileUri = 'file:///history/original.txt';
  files.set(fileUri, new TextEncoder().encode(text));
  jest.mocked(historyStorage.getItem).mockResolvedValue(
    createHistoryItem({
      type: 'Text',
      text: '',
      hasData: true,
      dataName: 'original.txt',
      fileUri,
      profileHash: createHash('sha256').update(text).digest('hex').toUpperCase(),
      timestamp: 1,
    })
  );
  expect(await clipboard.getTextContentFromString(text)).toMatchObject({
    text: prefix + '...',
    fileUri,
  });
});

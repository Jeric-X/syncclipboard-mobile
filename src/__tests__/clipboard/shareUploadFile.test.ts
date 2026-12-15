import { downloadRemoteClipboard, setRemoteClipboard } from '@/services/sync/ClipboardSyncActions';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { historyService } from '@/services/history/HistoryService';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { nativeCalculateFileHash, nativeCopyFile } from 'native-util';
import { contentFromCopiedFile } from '@/utils/clipboard/clipboardContentUtils';
import { createTempFileBatch } from '@/utils/file/createTempFileBatch';
import {
  calculateDirectorySize,
  clearDirectory,
  CLIPBOARD_TEMP_DIR,
  prepareTempFilePath,
  getLongTextCacheDirectory,
  calculateClipboardCacheSize,
  clearClipboardCache,
} from '@/utils/fileStorage';

jest.mock('@/services/sync/RemoteClipboardMonitor', () => ({
  remoteClipboardMonitor: { addCallback: jest.fn(), markUploaded: jest.fn() },
}));
jest.mock('@/services/ClientFactory', () => ({ subscribeActiveClientChange: jest.fn() }));
jest.mock('@/services/clipboard/ClipboardMonitor', () => ({
  clipboardMonitor: { addCallback: jest.fn() },
}));
jest.mock('@/services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: { ensureCurrentServer: async () => {} },
}));
jest.mock('@/services/ConfigService', () => ({
  configService: { getActiveServer: async () => ({ id: 'test' }) },
}));
jest.mock('@/services/history/HistoryService', () => ({
  historyService: { addLocalContent: jest.fn(), getItem: jest.fn() },
}));
jest.mock('@/services/client/ClientService', () => ({
  getClientService: () => ({ setRemoteClipboard: mockUpload, downloadData: mockDownload }),
}));
jest.mock('@/i18n', () => ({}));
const mockUpload = jest.fn();
const mockDownload = jest.fn();

jest.mock('@/services/clipboard/LocalClipboard', () => ({}));
jest.mock('@/utils/fileActions', () => ({}));
jest.mock('expo-crypto', () => ({ randomUUID: jest.requireActual('node:crypto').randomUUID }));
jest.mock('expo-file-system', () => {
  const { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } =
    jest.requireActual<typeof import('node:fs')>('node:fs');
  const { join, dirname } = jest.requireActual<typeof import('node:path')>('node:path');
  const { tmpdir } = jest.requireActual<typeof import('node:os')>('node:os');
  class Entry {
    uri: string;
    constructor(base: Entry | string, ...parts: string[]) {
      this.uri = join(typeof base === 'string' ? base : base.uri, ...parts);
    }
    get exists() {
      return existsSync(this.uri);
    }
    delete() {
      rmSync(this.uri, { recursive: true });
    }
  }
  class File extends Entry {
    get exists() {
      return super.exists && statSync(this.uri).isFile();
    }

    get parentDirectory() {
      return new Directory(dirname(this.uri));
    }
    get size() {
      return statSync(this.uri).size;
    }
    info() {
      return { size: this.size };
    }
  }
  class Directory extends Entry {
    get exists() {
      return super.exists && statSync(this.uri).isDirectory();
    }
    create() {
      mkdirSync(this.uri, { recursive: true });
    }
    list() {
      return readdirSync(this.uri, { withFileTypes: true }).map((e) =>
        e.isDirectory() ? new Directory(this, e.name) : new File(this, e.name)
      );
    }
  }
  const root = mkdtempSync(join(tmpdir(), 'share-upload-test-'));
  return { File, Directory, Paths: { cache: new Directory(root), document: root } };
});

const source = join(CLIPBOARD_TEMP_DIR.uri, '..', 'source.png');
const makeShare = () =>
  createTempFileBatch({ uri: source, fileName: 'photo.png' }, 'copy', CLIPBOARD_TEMP_DIR);
const read = (share: ReturnType<typeof makeShare>) =>
  share.use(new AbortController().signal, async ([file]) =>
    contentFromCopiedFile(file.uri, file.fileName)
  );
beforeEach(() => {
  jest.clearAllMocks();
  clearDirectory(CLIPBOARD_TEMP_DIR);
  jest.mocked(nativeCopyFile).mockImplementation(async (src, dest) => {
    copyFileSync(src, dest);
  });
  jest.mocked(nativeCalculateFileHash).mockImplementation(async (uri) => readFileSync(uri, 'hex'));
});
afterAll(() => rmSync(join(CLIPBOARD_TEMP_DIR.uri, '..'), { recursive: true, force: true }));

it('provides only staged files and returns the callback result without hashing', async () => {
  writeFileSync(source, 'abc');
  const upload = makeShare();
  const result = await upload.use(new AbortController().signal, async (files) => {
    expect(files).toEqual([{ uri: expect.any(String), fileName: 'photo.png' }]);
    expect(files[0].uri).not.toBe(source);
    return readFileSync(files[0].uri, 'utf8');
  });
  expect(result).toBe('abc');
  expect(nativeCalculateFileHash).not.toHaveBeenCalled();
  await upload.dispose();
});

it('defers copying picker files, reports progress and removes a cancelled copy', async () => {
  writeFileSync(source, 'abc');
  const upload = makeShare();
  expect(nativeCopyFile).not.toHaveBeenCalled();
  const abort = new AbortController();
  const onCopyProgress = jest.fn();
  const progress = { progress: 0.5, bytesTransferred: 1, totalBytes: 2 };
  jest.mocked(nativeCopyFile).mockImplementationOnce(async (src, dest, _signal, report) => {
    copyFileSync(src, dest);
    report?.(progress);
    abort.abort();
    report?.(progress);
  });
  const send = jest.fn();
  await expect(upload.use(abort.signal, send, onCopyProgress)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(onCopyProgress.mock.calls).toEqual([[null], [progress]]);
  expect(send).not.toHaveBeenCalled();
  expect(readdirSync(CLIPBOARD_TEMP_DIR.uri)).toEqual([]);
  expect(readFileSync(source, 'utf8')).toBe('abc');
});

it('rejects a provider URI in move mode without touching the original', () => {
  expect(() =>
    createTempFileBatch(
      { uri: 'content://provider/original', fileName: 'a' },
      'move',
      CLIPBOARD_TEMP_DIR
    )
  ).toThrow('staged file');
  expect(nativeCopyFile).not.toHaveBeenCalled();
  expect(readdirSync(CLIPBOARD_TEMP_DIR.uri)).toEqual([]);
});

it('reuses only the completed copy, rehashes its current bytes, and keeps a new share isolated', async () => {
  writeFileSync(source, 'AAA');
  const first = makeShare();
  const a = await read(first);
  writeFileSync(source, 'BBBBB');
  const b = await read(makeShare());
  expect(a.fileUri).not.toBe(b.fileUri);
  expect(dirname(dirname(a.fileUri!))).toBe(CLIPBOARD_TEMP_DIR.uri);
  expect(basename(a.fileUri!)).toBe('photo.png');
  expect(calculateDirectorySize(CLIPBOARD_TEMP_DIR)).toBe(8);
  const retry = await read(first);
  expect(retry).toMatchObject({ fileUri: a.fileUri, profileHash: a.profileHash });
  writeFileSync(a.fileUri!, 'ccc');
  const rehashed = await read(first);
  expect(rehashed.profileHash).not.toBe(a.profileHash);
  expect(nativeCopyFile).toHaveBeenCalledTimes(2);
  expect(nativeCalculateFileHash).toHaveBeenCalledTimes(4);
  clearDirectory(CLIPBOARD_TEMP_DIR);
  expect(calculateDirectorySize(CLIPBOARD_TEMP_DIR)).toBe(0);
  expect(readdirSync(CLIPBOARD_TEMP_DIR.uri)).toEqual([]);
  const restored = await read(first);
  expect(restored.profileHash).toBe(b.profileHash);
  expect(nativeCopyFile).toHaveBeenCalledTimes(3);
});
it('retries a failed copy but reuses a successful copy after hashing fails', async () => {
  writeFileSync(source, 'a');
  const attempt = makeShare();
  jest.mocked(nativeCopyFile).mockRejectedValueOnce(new Error('copy failed'));
  await expect(read(attempt)).rejects.toThrow('copy failed');
  expect(nativeCalculateFileHash).not.toHaveBeenCalled();
  jest.mocked(nativeCalculateFileHash).mockRejectedValueOnce(new Error('read failed'));
  await expect(read(attempt)).rejects.toThrow();
  await read(attempt);
  expect(nativeCopyFile).toHaveBeenCalledTimes(2);
  expect(nativeCalculateFileHash).toHaveBeenCalledTimes(2);
});

it('waits for an active upload before disposing only its own subdirectory', async () => {
  writeFileSync(source, 'abc');
  const share = makeShare();
  const other = await read(makeShare());
  const staged = await read(share);
  let finish!: () => void;
  const network = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const upload = share.use(new AbortController().signal, async () => network);
  const cleanup = share.dispose();
  expect(readFileSync(staged.fileUri!, 'utf8')).toBe('abc');
  finish();
  await Promise.all([upload, cleanup]);
  expect(calculateDirectorySize(CLIPBOARD_TEMP_DIR)).toBe(3);
  expect(readFileSync(other.fileUri!, 'utf8')).toBe('abc');
});

it.each(['complete', 'deleted', 'truncated', 'source-cleared'])(
  'publishes only a complete saved history file (%s)',
  async (state) => {
    writeFileSync(source, 'abc');
    const savedUri = join(dirname(source), 'history-photo.png');
    writeFileSync(savedUri, state === 'truncated' ? 'a' : 'abc');
    jest
      .mocked(historyService.addLocalContent)
      .mockResolvedValueOnce({ fileUri: savedUri } as Awaited<
        ReturnType<typeof historyService.addLocalContent>
      >);
    mockUpload.mockImplementationOnce(async (content) => {
      if (state === 'deleted') {
        rmSync(savedUri);
      }
      expect(content.fileUri).not.toBe(savedUri);
      expect(readFileSync(content.fileUri, 'utf8')).toBe('abc');
      if (state === 'source-cleared') {
        rmSync(content.fileUri);
      }
    });
    const signal = new AbortController().signal;
    await makeShare().use(signal, async ([file]) => {
      const content = await contentFromCopiedFile(file.uri, file.fileName, signal);
      return setRemoteClipboard(content, signal);
    });
    const remote = clipboardSyncState.getState().remoteContent;
    expect(remote?.fileName).toBe('photo.png');
    const historyReady = state === 'complete' || state === 'source-cleared';
    expect(remote?.fileUri).toBe(historyReady ? savedUri : undefined);
    if (!historyReady) {
      jest
        .mocked(historyService.getItem)
        .mockResolvedValueOnce({ fileUri: savedUri } as Awaited<
          ReturnType<typeof historyService.addLocalContent>
        >);
      mockDownload.mockResolvedValueOnce({ ...remote, fileUri: source });
      await expect(downloadRemoteClipboard()).resolves.toMatchObject({ fileUri: source });
      expect(mockDownload).toHaveBeenCalledTimes(1);
    }
  }
);

it('counts and clears only the three managed cache directories', () => {
  const root = dirname(CLIPBOARD_TEMP_DIR.uri);
  const shared = join(root, 'shared_files');
  mkdirSync(shared, { recursive: true });
  const unrelated = ['long_text_1', 'shared_files_2', 'long_text_backup'];
  for (const name of unrelated) {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, 'keep'), 'unrelated');
  }
  const name = 'hash.txt';
  const ordinary = prepareTempFilePath(name);
  const textDir = getLongTextCacheDirectory().uri;
  expect(textDir).toBe(join(root, 'long_text'));
  writeFileSync(ordinary, 'abc');
  writeFileSync(join(textDir, name), '中😀');
  writeFileSync(join(shared, name), '1234');
  writeFileSync(source, 'unmanaged');
  expect(calculateClipboardCacheSize()).toBe(14);
  clearClipboardCache();
  expect(calculateClipboardCacheSize()).toBe(0);
  for (const dir of [CLIPBOARD_TEMP_DIR.uri, shared, textDir]) {
    expect(readdirSync(dir)).toEqual([]);
  }
  expect(readFileSync(source, 'utf8')).toBe('unmanaged');
  for (const name of unrelated) {
    expect(readFileSync(join(root, name, 'keep'), 'utf8')).toBe('unrelated');
  }
});

import { createElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { nativeCopyFile, nativeZipFiles } from 'native-util';
import { QuickLoadingPage, type QuickLoadingPageProps } from '@/components/QuickLoadingPage';
import { DirectShareReceiveScreen } from '@/screens/DirectShareReceiveScreen';
import { cancelClipboardTransfer, setRemoteClipboard } from '@/services/sync/ClipboardSyncActions';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Alert } from 'react-native';
import { clearSharedPayloads, getSharedPayloads } from 'expo-sharing';
import { createIosShareReader } from '@/utils/iosSharing';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/components/QuickLoadingPage', () => ({ QuickLoadingPage: 'LoadingPage' }));
jest.mock('@/services/sync/ClipboardSyncActions', () => ({
  setRemoteClipboard: jest.fn(),
  cancelClipboardTransfer: jest.fn(),
}));
jest.mock('@/services/clipboard/LocalClipboard', () => ({}));
jest.mock('@/utils/fileActions', () => ({}));
jest.mock('@/utils/fileStorage', () => ({
  get CLIPBOARD_TEMP_DIR() {
    return mockRoot;
  },
  prepareTempFilePath: (name: string) => 'file://' + mockRoot + '/' + name,
}));
jest.mock('native-util', () => ({
  nativeCalculateFileHash: jest.fn().mockResolvedValue('file-hash'),
  nativeZipFiles: jest.fn(),
  nativeCopyFile: jest.fn(),
  nativeCalculateTextHash: jest.fn().mockResolvedValue({ hash: 'text-hash' }),
}));

jest.mock('expo-sharing', () => ({ getSharedPayloads: jest.fn(), clearSharedPayloads: jest.fn() }));
jest.mock('@/i18n', () => ({ t: (key: string) => key }));
jest.mock('expo-crypto', () => ({ randomUUID: jest.requireActual('node:crypto').randomUUID }));
jest.mock('expo-file-system', () => {
  const { existsSync, mkdirSync, renameSync, rmSync } =
    jest.requireActual<typeof import('node:fs')>('node:fs');
  const { join, basename, dirname } = jest.requireActual<typeof import('node:path')>('node:path');
  const { fileURLToPath, pathToFileURL } =
    jest.requireActual<typeof import('node:url')>('node:url');
  class Directory {
    path: string;
    constructor(base: Directory | string, ...parts: string[]) {
      this.path = join(typeof base === 'string' ? base : base.path, ...parts);
    }
    create() {
      mkdirSync(this.path, { recursive: true });
    }
    get exists() {
      return existsSync(this.path);
    }
    delete() {
      rmSync(this.path, { recursive: true });
    }
  }
  class File {
    uri: string;
    constructor(uri: string | Directory, name: string) {
      this.uri = typeof uri === 'string' ? uri : pathToFileURL(join(uri.path, name)).href;
    }
    get parentDirectory() {
      return new Directory(dirname(fileURLToPath(this.uri)));
    }
    info() {
      return { size: 1 };
    }
    moveSync(directory: Directory) {
      const source = fileURLToPath(this.uri);
      const target = join(directory.path, basename(source));
      renameSync(source, target);
      this.uri = pathToFileURL(target).href;
    }
  }
  return {
    Directory,
    File,
    Paths: {
      get cache() {
        return mockRoot;
      },
    },
  };
});

let readIosShareData: ReturnType<typeof createIosShareReader>;
let mockRoot: string;
beforeEach(() => {
  readIosShareData = createIosShareReader();
  jest.clearAllMocks();
  jest.mocked(setRemoteClipboard).mockReset();
  jest.mocked(getSharedPayloads).mockReset();
  jest.mocked(clearSharedPayloads).mockReset();
  mockRoot = mkdtempSync(join(tmpdir(), 'ios-share-'));
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  rmSync(mockRoot, { recursive: true, force: true });
});

function deliver(batch: string, payloads: ReturnType<typeof getSharedPayloads>) {
  jest.mocked(getSharedPayloads).mockReturnValueOnce(payloads);
  jest.mocked(clearSharedPayloads).mockImplementationOnce(() => {
    rmSync(join(mockRoot, 'expo', batch), { recursive: true, force: true });
  });
}

function attachment(batch: string, name: string, bytes: string) {
  const directory = join(mockRoot, 'expo', batch, bytes);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, name);
  writeFileSync(path, bytes);
  return pathToFileURL(path).href;
}

const read = (uri: string) => readFileSync(fileURLToPath(uri), 'utf8');

it('启动时回收上一个进程留下的接收目录，不清除其他缓存', () => {
  const abandoned = join(mockRoot, 'shared_files', 'ios-incoming', 'old');
  const other = join(mockRoot, 'shared_files', 'other');
  mkdirSync(abandoned, { recursive: true });
  mkdirSync(other);
  jest.mocked(getSharedPayloads).mockReturnValueOnce([]);
  expect(readIosShareData()).toBeUndefined();
  expect(existsSync(abandoned)).toBe(false);
  expect(existsSync(other)).toBe(true);
  expect(clearSharedPayloads).not.toHaveBeenCalled();
});

it('清理会删除扩展源文件，多文件仍保留最后一个 NFC 同名附件及原始顺序', async () => {
  const first = attachment('A', 'café.txt', 'first');
  const last = attachment('A', 'cafe\u0301.txt', 'last');
  const image = attachment('A', '图.png', 'image');
  deliver('A', [
    { shareType: 'file', value: first },
    { shareType: 'image', value: image },
    { shareType: 'file', value: last },
  ]);
  const share = readIosShareData()!;
  expect(clearSharedPayloads).toHaveBeenCalledTimes(1);
  expect(existsSync(fileURLToPath(first))).toBe(false);
  expect(share.type).toBe('multiple');
  expect(share.fileNames).toEqual(['cafe\u0301.txt', '图.png']);
  expect(share.uris!.map(read)).toEqual(['last', 'image']);
  await share.dispose?.();
  expect(share.uris!.some((uri) => existsSync(fileURLToPath(uri)))).toBe(false);
});

it('A 被 B 替换和取消均只回收本批，B 同名图片仍可读', async () => {
  const a = attachment('A', '图 #1.png', 'A');
  const b = attachment('B', '图 #1.png', 'B');
  deliver('A', [{ shareType: 'image', value: a }]);
  deliver('B', [{ shareType: 'image', value: b }]);
  const first = readIosShareData()!;
  expect(read(first.uri!)).toBe('A');
  const next = readIosShareData()!;
  expect(read(first.uri!)).toBe('A');
  expect(next).toMatchObject({ type: 'file', fileName: '图 #1.png', mimeType: 'image/*' });
  await first.dispose?.();
  expect(existsSync(fileURLToPath(first.uri!))).toBe(false);
  expect(read(next.uri!)).toBe('B');
  await next.dispose?.();
  expect(existsSync(fileURLToPath(next.uri!))).toBe(false);
});

it.each(['text', 'url'] as const)('%s 清理不影响下一批附件', (shareType) => {
  const file = attachment('B', '1.txt', 'B');
  deliver('A', [{ shareType, value: 'https://example.test/#link' }]);
  expect(readIosShareData()).toEqual({ type: 'text', text: 'https://example.test/#link' });
  expect(read(file)).toBe('B');
  expect(clearSharedPayloads).toHaveBeenCalledTimes(1);
});

it('第二份附件接管失败时清理部分结果并报告失败，下一批仍能接收', () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const first = attachment('A', 'one.txt', 'one');
  const next = attachment('B', 'one.txt', 'two');
  deliver('A', [
    { shareType: 'file', value: first },
    { shareType: 'file', value: first + '.missing' },
  ]);
  deliver('B', [{ shareType: 'file', value: next }]);
  expect(readIosShareData()).toBeUndefined();
  expect(Alert.alert).toHaveBeenCalledTimes(1);
  expect(readdirSync(join(mockRoot, 'shared_files', 'ios-incoming'))).toEqual([]);
  expect(read(readIosShareData()!.uri!)).toBe('two');
});

it('扩展清理失败不丢弃已接管的文件', async () => {
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const value = attachment('A', 'a.txt', 'ready');
  jest.mocked(getSharedPayloads).mockReturnValueOnce([{ shareType: 'file', value }]);
  jest.mocked(clearSharedPayloads).mockImplementationOnce(() => {
    throw new Error('cleanup failed');
  });
  const share = readIosShareData()!;
  expect(read(share.uri!)).toBe('ready');
  expect(warning).toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
  await share.dispose?.();
  expect(existsSync(fileURLToPath(share.uri!))).toBe(false);
});

it.each([
  ['b.txt', ['a', 'b']],
  ['a.txt', ['b']],
] as const)(
  '多附件第二项为 %s 时重试仍打包同一批，取消只针对重试的上传',
  async (name, expected) => {
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = true;
    deliver('A', [
      { shareType: 'file', value: attachment('A', 'a.txt', 'a') },
      { shareType: 'file', value: attachment('A', name, 'b') },
    ]);
    const shareData = readIosShareData()!;
    const packed: string[][] = [];
    const archives: string[] = [];
    jest.mocked(nativeZipFiles).mockImplementation(async (sources, zip) => {
      archives.push(fileURLToPath(zip));
      writeFileSync(fileURLToPath(zip), 'zip');
      packed.push(sources.map(read));
    });
    let root!: TestRenderer.ReactTestRenderer;
    jest
      .mocked(setRemoteClipboard)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(true);
    try {
      await act(async () => {
        root = TestRenderer.create(
          createElement(DirectShareReceiveScreen, { shareData, onComplete: jest.fn() })
        );
      });
      const page = () => root.root.findByType(QuickLoadingPage).props as QuickLoadingPageProps;
      const retryCancel = jest.fn();
      await act(async () => {
        await expect(page().task(new AbortController().signal, jest.fn())).rejects.toThrow(
          'offline'
        );
      });
      expect(existsSync(archives[0])).toBe(false);
      await act(async () => {
        await page().task(new AbortController().signal, retryCancel);
      });
      expect(packed).toEqual([expected, expected]);
      expect(jest.mocked(setRemoteClipboard).mock.calls[1][0].type).toBe('Group');
      expect(existsSync(archives[1])).toBe(false);
      expect(setRemoteClipboard).toHaveBeenCalledTimes(2);
      retryCancel.mock.calls[0][0]();
      expect(cancelClipboardTransfer).toHaveBeenCalledWith(
        'upload',
        jest.mocked(setRemoteClipboard).mock.calls[1][0]
      );
    } finally {
      await act(async () => root?.unmount());
      await shareData.dispose?.();
      env.IS_REACT_ACT_ENVIRONMENT = previous;
    }
    expect(archives.some((path) => existsSync(path))).toBe(false);
  }
);

it.each(['ios', 'android'])(
  '%s 单图接管后重试复用移动的附件，退出时等待上传结束',
  async (platform) => {
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = true;
    const uri = attachment('A', 'a #1.png', 'photo');
    const input = { type: 'file' as const, uri, fileName: 'a #1.png', mimeType: 'image/png' };
    deliver('A', [{ shareType: 'image', value: uri }]);
    const ios = platform === 'ios' ? readIosShareData() : undefined;
    const shareData = ios ?? input;
    let root!: TestRenderer.ReactTestRenderer;
    let finish!: (ok: boolean) => void;
    const pending = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    jest
      .mocked(setRemoteClipboard)
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(pending);
    try {
      await act(async () => {
        root = TestRenderer.create(
          createElement(DirectShareReceiveScreen, { shareData, onComplete: jest.fn() })
        );
      });
      const page = () => root.root.findByType(QuickLoadingPage).props as QuickLoadingPageProps;
      await act(async () => {
        await expect(page().task(new AbortController().signal, jest.fn())).rejects.toThrow(
          'offline'
        );
      });
      const moved = jest.mocked(setRemoteClipboard).mock.calls[0][0].fileUri!;
      expect(existsSync(fileURLToPath(uri))).toBe(false);
      expect(read(moved)).toBe('photo');
      expect(page().previewImage).toBe(moved);
      if (ios) {
        expect(moved).toBe(ios.uri);
      }
      let task!: Promise<void>;
      await act(async () => {
        task = page().task(new AbortController().signal, jest.fn());
      });
      expect(jest.mocked(setRemoteClipboard).mock.calls[1][0].fileUri).toBe(moved);
      expect(nativeCopyFile).not.toHaveBeenCalled();
      await act(async () => root.unmount());
      const cleanup = ios?.dispose?.();
      await Promise.resolve();
      expect(read(moved)).toBe('photo');
      finish(true);
      await Promise.all([task, cleanup]);
      expect(existsSync(fileURLToPath(moved))).toBe(false);
    } finally {
      finish(true);
      await act(async () => root?.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = previous;
    }
  }
);

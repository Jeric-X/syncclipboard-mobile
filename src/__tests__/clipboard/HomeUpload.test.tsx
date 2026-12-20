import { act, render, type RenderResult } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { hostNode, hostNodes } from '../helpers/renderer';
import type { ClipboardSyncState } from '@/serviceState/ClipboardSyncState';
import { nativeCalculateFileHash, nativeCopyFile } from 'native-util';
import type { QuickLoadingPageProps } from '@/components/QuickLoadingPage';
import { createHistoryItem } from '@/types/clipboard';
import { clipboardMonitor } from '@/services/clipboard/ClipboardMonitor';
import { useLocalClipboardStore } from '@/stores/localClipboardStore';
import { useErrorStore } from '@/stores/errorStore';
import { HomeScreen } from '@/screens/HomeScreen';
import { setRemoteClipboard } from '@/services/sync/ClipboardSyncActions';
import { historyService } from '@/services/history/HistoryService';
import { withAttachmentWrite } from '@/storage/historyAttachmentWrite';
import { contentFromCopiedFile } from '@/utils/clipboard/clipboardContentUtils';
import { getProfileId } from '@/utils/clipboard/profileId';
import { HistoryStorage, historyStorage } from '@/storage/HistoryStorage';
import { HistoryDatabase } from '@/storage/HistoryDatabase';
import { createHistorySqlite } from '../helpers/historySqlite';
import { networkAutoSwitchService } from '@/services/NetworkAutoSwitchService';

const mockUpload = jest.fn();
const mockActiveServer = jest.fn();
const mockCancel = jest.fn();
let mockSyncState: Partial<ClipboardSyncState> = {};
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('@/hooks/useUpdateDialog', () => ({ useUpdateDialog: () => ({}) }));
jest.mock('@/services/update', () => ({}));
jest.mock('@/stores/settingsStore', () => ({
  useSettingsStore: () => ({ getActiveServer: mockActiveServer }),
}));
jest.mock('@/serviceState/ClipboardSyncState', () => ({
  useClipboardSyncServiceStore: (select: (state: Partial<ClipboardSyncState>) => unknown) =>
    select(mockSyncState),
}));
jest.mock('@/components/CurrentClipboardCard', () => ({
  CurrentClipboardCard: 'Card',
  clipboardActionHeight: 43,
}));
jest.mock('@/components/HistoryImageViewer', () => ({}));
jest.mock('@/components/MetadataEditor', () => ({ MetadataEditor: 'MetadataEditor' }));
jest.mock('@/components/historyImagePreviewSource', () => ({}));
jest.mock('@/components/MessageToast', () => ({ MessageToast: 'Toast' }));
jest.mock('@/components/TopRightMenu', () => ({ TopRightMenu: 'Menu' }));
jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('expo-glass-effect', () => ({
  GlassView: 'GlassView',
  isLiquidGlassAvailable: () => false,
}));
jest.mock('@/screens/WordPickerScreen', () => ({}));
jest.mock('@/components/QuickLoadingPage', () => ({ QuickLoadingPage: 'LoadingPage' }));
jest.mock('@/components/BottomSheetOverlay', () => ({
  BottomSheetOverlay: 'Sheet',
  BottomSheetScrollView: 'SheetScroll',
}));
jest.mock('@/components/NavigationOverlay', () => ({
  NavigationCoveredContext: jest.requireActual('react').createContext(false),
  NavigationOverlay: 'Overlay',
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'temp' }));
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: async () => ({ assets: [{ uri: 'file:///a.bin', name: 'a.bin' }] }),
}));
jest.mock('@/screens/pickClipboardImage', () => ({
  pickClipboardImage: async () => ({
    asset: { uri: 'file:///a.png', fileName: 'a.png', mimeType: 'image/png' },
  }),
}));
jest.mock('@/services/clipboard/LocalClipboard', () => ({
  localClipboard: { registerCopyLifecycleCallbacks: jest.fn() },
}));
jest.mock('@/utils/fileActions', () => ({ getExistingFile: (uri?: string) => uri && { uri } }));
jest.mock('@/utils/fileStorage', () => ({
  CLIPBOARD_TEMP_DIR: 'file:///cache',
  HISTORY_BASE_DIR: { uri: 'file:///history', exists: false },
  initFileStorage: jest.fn(),
  getHistoryFileDir: () => '/history',
  prepareHistoryFileUri: async (_type: string, _hash: string, name: string) => '/history/' + name,
}));
jest.mock('@/services/sync/RemoteClipboardMonitor', () => ({
  remoteClipboardMonitor: { addCallback: jest.fn(), markUploaded: jest.fn() },
}));
jest.mock('@/services/ClientFactory', () => ({ subscribeActiveClientChange: jest.fn() }));
jest.mock('@/services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: { ensureCurrentServer: async () => {} },
}));
jest.mock('@/services/ConfigService', () => ({
  configService: { getConfig: async () => ({}), getActiveServer: async () => ({ id: 'test' }) },
}));
jest.mock('@/services/client/ClientService', () => ({
  getClientService: () => ({ setRemoteClipboard: mockUpload }),
}));
jest.mock('@/services/history/HistoryTransferQueue', () => ({
  getHistoryTransferQueue: () => ({ cancelTask: mockCancel }),
}));
jest.mock('@/storage', () => jest.requireActual('@/storage/HistoryStorage'));
jest.mock('@/i18n', () => ({}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const addLocalContent = historyService.addLocalContent.bind(historyService);
let database: HistoryDatabase;
let sqlite: Awaited<ReturnType<typeof createHistorySqlite>>;
let root: RenderResult;
const remoteCard = () => hostNodes(root, 'Card').find((card) => card.props.isRemote)!.props;
const page = () => hostNode(root, 'LoadingPage').props as QuickLoadingPageProps;
const copy = jest.mocked(nativeCopyFile);
const hash = jest.mocked(nativeCalculateFileHash);
const bytes = { progress: 0.5, bytesTransferred: 50, totalBytes: 100 };

beforeEach(async () => {
  jest.clearAllMocks();
  mockSyncState = {};
  mockActiveServer.mockReturnValue(null);
  mockUpload.mockReset();
  hash.mockReset().mockResolvedValue('digest');
  copy.mockReset().mockResolvedValue(undefined);
  jest.spyOn(historyService, 'addLocalContent');
  sqlite = await createHistorySqlite();
  const { connection } = sqlite;
  database = new HistoryDatabase(
    async () => connection,
    async () => []
  );
  const storage = new HistoryStorage(database);
  await storage.initialize();
  jest
    .spyOn(historyStorage, 'addItemWithAttachment')
    .mockImplementation(storage.addItemWithAttachment.bind(storage));
  root = await render(<HomeScreen />);
});
afterEach(async () => {
  await root.unmount();
  jest.restoreAllMocks();
  sqlite.raw.close();
});

it.each([false, true])(
  '本地操作栏换行和恢复单行时提示条跟随避让（已配置服务器 %s）',
  async (configured) => {
    mockActiveServer.mockReturnValue(configured ? { id: 'test' } : null);
    const content = { type: 'Text' as const, text: '示例', hasData: false };
    const bottom = () => StyleSheet.flatten(hostNode(root, 'Toast').parent!.props.style).bottom;
    const layout = (height: number) =>
      act(async () => {
        const local = hostNodes(root, 'Card').find((card) => !card.props.isRemote)!;
        local.props.onActionsLayout({ nativeEvent: { layout: { height } } });
      });
    try {
      await act(async () => useLocalClipboardStore.getState().setCurrentContentDisplay(content));
      await layout(43);
      const single = bottom();
      await layout(92);
      expect(bottom()).toBe(single + 49);
      await layout(43);
      expect(bottom()).toBe(single);
    } finally {
      await act(async () => useLocalClipboardStore.setState({ currentContent: null }));
    }
  }
);

it('上传失败时提示条避开底部错误详情，关闭详情后恢复到底部', async () => {
  mockActiveServer.mockReturnValue({ id: 'test' });
  const toast = () => StyleSheet.flatten(hostNode(root, 'Toast').parent!.props.style);
  try {
    await act(async () =>
      useErrorStore.getState().setError({ title: '上传失败', message: '超时' })
    );
    expect(root.getByText('超时')).toBeOnTheScreen();
    expect(toast().top).toBeDefined();
    expect(toast().bottom).toBeUndefined();
  } finally {
    await act(async () => useErrorStore.getState().clearError());
  }
  expect(toast().bottom).toBeDefined();
  expect(toast().top).toBeUndefined();
});

it('首页取同一批通知中最后一个匹配的记录，忽略其他剪贴板内容', async () => {
  const content = {
    type: 'Text' as const,
    text: 'body',
    profileHash: 'test',
    timestamp: 1,
    hasData: false,
  };
  const first = createHistoryItem({ ...content, title: 'work' });
  const latest = { ...first, tags: ['important'] };
  const listen = jest.spyOn(historyService, 'addChangeCallback');
  jest.spyOn(historyService, 'getItem').mockResolvedValue(null);
  try {
    await act(async () => useLocalClipboardStore.getState().setCurrentContentDisplay(content));
    const notify = listen.mock.lastCall![0];
    await act(async () => notify([first, latest, { ...first, profileHash: 'other' }], 'update'));
    expect(hostNode(root, 'Card').props.record).toEqual(latest);
  } finally {
    await act(async () => useLocalClipboardStore.setState({ currentContent: null }));
  }
});

it('上传期间内容一致时保留取消并隐藏远程复制，缺少附件摘要时恢复复制和上传', async () => {
  mockActiveServer.mockReturnValue({ id: 'test' });
  jest.spyOn(historyService, 'getItem').mockResolvedValue(null);
  const local = {
    type: 'Image' as const,
    text: '',
    fileName: 'photo.png',
    fileSize: 256,
    hasData: true,
    profileHash: 'abc',
  };
  const remote = { ...local, profileHash: 'ABC', fileUri: 'file:///photo.png' };
  const localCard = () => hostNodes(root, 'Card').find((card) => !card.props.isRemote)!.props;
  try {
    mockSyncState = { remoteContent: remote, uploadingClipboard: true };
    await act(async () => useLocalClipboardStore.getState().setCurrentContentDisplay(local));
    expect(localCard()).toMatchObject({
      acting: true,
      onAction: expect.any(Function),
      onCancelAction: expect.any(Function),
    });
    expect(remoteCard().hideCopy).toBe(true);
    mockSyncState.uploadingClipboard = false;
    await root.rerender(<HomeScreen />);
    expect(localCard().onAction).toBeUndefined();
    expect(remoteCard().hideCopy).toBe(true);
    expect(hostNode(root, 'Menu')).toBeDefined();
    mockSyncState.syncError = { title: '服务器连接断开' };
    await root.rerender(<HomeScreen />);
    expect(localCard().onAction).toEqual(expect.any(Function));
    expect(remoteCard().hideCopy).toBe(true);
    mockSyncState.syncError = null;
    mockSyncState.remoteContent = { ...remote, profileHash: undefined };
    await root.rerender(<HomeScreen />);
    expect(localCard().onAction).toEqual(expect.any(Function));
    expect(remoteCard().hideCopy).toBe(false);
  } finally {
    await act(async () => useLocalClipboardStore.setState({ currentContent: null }));
  }
});

it('无摘要的短文本在本地变化后恢复远程复制，内容再次一致时收起', async () => {
  mockActiveServer.mockReturnValue({ id: 'test' });
  const remote = { type: 'Text' as const, text: 'hello', hasData: false };
  mockSyncState = { remoteContent: remote };
  const setLocal = (text: string) =>
    act(async () =>
      useLocalClipboardStore.getState().setCurrentContentDisplay({ ...remote, text })
    );
  try {
    await setLocal('hello');
    expect(remoteCard().hideCopy).toBe(true);
    // 清空和重新复制相同文本都不会触发监听器的内容变化回调。
    await act(async () => clipboardMonitor.reads.publish(null));
    expect(remoteCard().hideCopy).toBe(false);
    await act(async () => clipboardMonitor.reads.publish(remote));
    expect(remoteCard().hideCopy).toBe(true);
    await setLocal('other');
    expect(remoteCard().hideCopy).toBe(false);
    await setLocal('hello');
    expect(remoteCard().hideCopy).toBe(true);
  } finally {
    await act(async () => useLocalClipboardStore.setState({ currentContent: null }));
  }
});

async function pick(index = 1) {
  mockActiveServer.mockReturnValue({ id: 'test' });
  await root.rerender(<HomeScreen />);
  await act(async () => {
    const menu = hostNode(root, 'Menu');
    await menu.props.items[index].onPress();
  });
}

async function start(controller = new AbortController()) {
  const onCancel = jest.fn();
  let task!: Promise<void>;
  await act(async () => {
    task = page().task(controller.signal, onCancel);
    void task.catch(() => {});
  });
  return {
    task,
    cancel: () => {
      onCancel.mock.calls.at(-1)?.[0]?.();
      controller.abort();
    },
  };
}

it.each([0, 1])(
  '首页菜单 %i 分阶段显示字节，切换阶段清除旧进度，共享调用只收网络进度',
  async (index) => {
    await pick(index);
    const temp = deferred<void>();
    const digest = deferred<string>();
    const save = deferred<void>();
    const network = deferred<void>();
    copy.mockReturnValueOnce(temp.promise).mockReturnValueOnce(save.promise);
    hash.mockReturnValueOnce(digest.promise);
    mockUpload.mockReturnValueOnce(network.promise);
    const { task } = await start();
    expect(page().loadingText).toBe('home.copyingFile');
    const unknown = { progress: 0, bytesTransferred: 42, totalBytes: 0 };
    const reportCopy = copy.mock.calls[0][3];
    await act(async () => reportCopy?.(unknown));
    expect(page().progress).toEqual(unknown);
    await act(async () => temp.resolve());
    expect(page()).toMatchObject({ loadingText: 'history.hashingFile', progress: null });
    const reportHash = hash.mock.calls[0][2];
    await act(async () => {
      reportHash?.(0.5, 50, 100);
      reportCopy?.(unknown);
    });
    expect(page().progress).toEqual(bytes);
    await act(async () => digest.resolve('digest'));
    expect(page()).toMatchObject({ loadingText: 'home.savingToHistory', progress: null });
    const [content, shared] = jest.mocked(historyService.addLocalContent).mock.calls[0];
    expect(content.type).toBe(index === 0 ? 'Image' : 'File');
    expect(copy.mock.calls[1][2]).toBe(shared);
    const legacy = jest.fn();
    const joined = setRemoteClipboard(content, new AbortController().signal, legacy);
    const reportSave = copy.mock.calls[1][3];
    await act(async () => {
      reportSave?.(bytes);
      reportHash?.(1, 100, 100);
    });
    expect(page().progress).toEqual(bytes);
    expect(legacy).not.toHaveBeenCalled();
    await act(async () => save.resolve());
    expect(page()).toMatchObject({ loadingText: 'home.uploadingFile', progress: null });
    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(mockUpload.mock.calls[0][2]).toBe(shared);
    await act(async () => {
      mockUpload.mock.calls[0][1](bytes);
      reportSave?.(unknown);
    });
    expect(page().progress).toEqual(bytes);
    expect(legacy.mock.calls).toEqual([[bytes]]);
    network.resolve();
    await Promise.all([task, joined]);
  }
);

it('提前取消不复制，刚取得锁就取消也不启动原生复制', async () => {
  await pick();
  const before = new AbortController();
  before.abort();
  await expect((await start(before)).task).rejects.toMatchObject({ name: 'AbortError' });
  const controller = new AbortController();
  await act(async () => {
    const task = page().task(controller.signal, jest.fn());
    controller.abort();
    await expect(task).rejects.toMatchObject({ name: 'AbortError' });
  });
  expect(copy).not.toHaveBeenCalled();
});

it.each(['copy', 'hash', 'history'])('%s 取消后立即重试，忽略迟到结果和进度', async (stage) => {
  await pick();
  const pending = deferred<void>();
  if (stage === 'hash') {
    hash.mockReturnValueOnce(pending.promise.then(() => 'old'));
  } else {
    if (stage === 'history') {
      copy.mockResolvedValueOnce(undefined);
    }
    copy.mockReturnValueOnce(pending.promise);
  }
  const first = await start();
  const oldCopy = copy.mock.calls.at(-1)!;
  const oldHash = hash.mock.calls[0];
  first.cancel();
  expect(oldCopy[2]?.aborted).toBe(true);
  if (oldHash) {
    expect(oldHash[1]?.aborted).toBe(true);
  }
  const retryHash = deferred<string>();
  hash.mockReturnValueOnce(retryHash.promise);
  const retry = await start();
  await act(async () => {
    pending.resolve();
    await expect(first.task).rejects.toMatchObject({ name: 'AbortError' });
  });
  expect(mockUpload).not.toHaveBeenCalled();
  expect(await database.load()).toEqual([]);
  if (stage === 'copy') {
    expect(copy).toHaveBeenCalledTimes(2);
  }
  await act(async () => {
    oldCopy[3]?.(bytes);
    oldHash?.[2]?.(1, 100, 100);
  });
  expect(page()).toMatchObject({ loadingText: 'history.hashingFile', progress: null });
  await act(async () => {
    retryHash.resolve('digest');
    await retry.task;
  });
  expect(mockUpload).toHaveBeenCalledTimes(1);
});

it('等待历史写锁时手动取消，不必等锁释放，也不取消下一次上传', async () => {
  await pick();
  const held = deferred<void>();
  const save = jest.mocked(historyService.addLocalContent);
  let writing!: Promise<void>;
  save.mockImplementationOnce((content, signal, report) => {
    writing = withAttachmentWrite(
      getProfileId(content.type, content.profileHash!),
      () => held.promise
    );
    return addLocalContent(content, signal, report);
  });
  const first = await start();
  first.cancel();
  try {
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][1]?.aborted).toBe(true);
    await expect(first.task).rejects.toMatchObject({ name: 'AbortError' });
    expect(copy).toHaveBeenCalledTimes(1);
    expect(mockUpload).not.toHaveBeenCalled();
  } finally {
    held.resolve();
    await writing;
  }
  await act(async () => {
    await page().task(new AbortController().signal, jest.fn());
  });
  expect(mockUpload).toHaveBeenCalledTimes(1);
});

it('网络失败后复用副本重算哈希，重试期间旧的历史与网络进度无效', async () => {
  await pick();
  mockUpload.mockImplementationOnce(async (_, report) => {
    report(bytes);
    throw new Error('offline');
  });
  await expect((await start()).task).rejects.toThrow('offline');
  const digest = deferred<string>();
  hash.mockReturnValueOnce(digest.promise);
  const retry = await start();
  await act(async () => {
    copy.mock.calls[1][3]?.(bytes);
    mockUpload.mock.calls[0][1](bytes);
  });
  expect(page()).toMatchObject({ loadingText: 'history.hashingFile', progress: null });
  expect(copy).toHaveBeenCalledTimes(2);
  await act(async () => {
    digest.resolve('digest');
    await retry.task;
  });
  expect(mockUpload).toHaveBeenCalledTimes(2);
});

it('哈希结束后等待选服，清掉哈希进度，取消不写入历史', async () => {
  await pick();
  const server = deferred<void>();
  jest.spyOn(networkAutoSwitchService, 'ensureCurrentServer').mockReturnValueOnce(server.promise);
  hash.mockImplementationOnce(async (_, __, report) => {
    report?.(1, 100, 100);
    return 'digest';
  });
  const first = await start();
  const waiting = page();
  first.cancel();
  server.resolve();
  await expect(first.task).rejects.toMatchObject({ name: 'AbortError' });
  expect(waiting).toMatchObject({ loadingText: 'home.preparingUpload', progress: null });
  expect(historyService.addLocalContent).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});

it.each([false, true])('在 SQLite 提交边界取消只保留已提交记录，提交完成=%s', async (committed) => {
  await pick();
  const controller = new AbortController();
  const { connection } = sqlite;
  const transaction = connection.withTransactionAsync.bind(connection);
  jest.spyOn(connection, 'withTransactionAsync').mockImplementationOnce(async (write) => {
    if (committed) {
      await transaction(write);
      controller.abort();
      return;
    }
    const insert = connection.runAsync.bind(connection);
    jest.spyOn(connection, 'runAsync').mockImplementationOnce(async (...args) => {
      await insert(...args);
      controller.abort();
    });
    await transaction(write);
  });
  await expect((await start(controller)).task).rejects.toMatchObject({ name: 'AbortError' });
  const expected = committed ? [{ type: 'File', fileUri: 'file:///history/a.bin' }] : [];
  expect(await database.load()).toMatchObject(expected);
  expect(mockUpload).not.toHaveBeenCalled();
});

it('首页加入等待服务器确认的同一上传时立即显示最后一次网络进度', async () => {
  await pick();
  const network = deferred<void>();
  const sent = { progress: 1, bytesTransferred: 100, totalBytes: 100 };
  mockUpload.mockImplementationOnce((_, report) => {
    report(sent);
    return network.promise;
  });
  const existing = setRemoteClipboard(
    await contentFromCopiedFile('file:///a.bin', 'a.bin'),
    new AbortController().signal
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(mockUpload).toHaveBeenCalledTimes(1);
  const joined = await start();
  const current = page();
  network.resolve();
  await Promise.all([existing, joined.task]);
  expect(current).toMatchObject({ loadingText: 'home.uploadingFile', progress: sent });
  expect(mockUpload).toHaveBeenCalledTimes(1);
});

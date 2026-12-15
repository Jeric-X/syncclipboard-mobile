import React, { act, useEffect } from 'react';
import TestRenderer from 'react-test-renderer';
import { mockHost } from '../helpers/renderer';
import {
  Alert,
  AppState,
  BackHandler,
  Platform,
  Text,
  TextInput,
  TouchableOpacity,
} from 'react-native';
import { HistoryCategoryPager } from '@/components/HistoryCategoryPager';
import { HistoryImageViewer } from '@/components/HistoryImageViewer';
import { WordPickerScreen } from '@/screens/WordPickerScreen';
import { SafeAreaView } from 'react-native-screens/experimental';
import { NavigationOverlay, NavigationOverlayHost } from '@/components/NavigationOverlay';
import * as DocumentPicker from 'expo-document-picker';
import { pickClipboardImage } from '@/screens/pickClipboardImage';
import { QuickLoadingPage } from '@/components/QuickLoadingPage';
import { useMessageStore } from '@/stores/messageStore';
import { HistoryScreen } from '@/screens/HistoryScreen';
import { historyService } from '@/services/history/HistoryService';
import { pickSaveDirectory } from '@/utils/fileActions';
import {
  contentFromCopiedFile,
  saveContentDataToDirectory,
} from '@/utils/clipboard/clipboardContentUtils';
import { createHistoryItem } from '@/types/clipboard';
import type { ProgressInfo } from '@/types/progress';
import type { AppConfig } from '@/types/storage';
import type { HistoryChangeCallback } from '@/storage/HistoryStorage';

const mockNavigation = { addListener: jest.fn(), setOptions: jest.fn(), isFocused: () => true };
const mockEnsureCurrentServer = jest.fn(async () => {});
jest.mock('@/services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: { selectServerForCurrentNetworkOnce: () => mockEnsureCurrentServer() },
}));
const mockTranslate = (key: string) => key;
const mockSubscribeQueue = jest.fn(() => () => {});
const mockHistory = {
  items: [] as { type: string; profileHash: string }[],
  selectedIds: new Set<string>(),
  clearSelection: () => mockHistory.selectedIds.clear(),
  toggleSelection: (id: string) => {
    if (!mockHistory.selectedIds.delete(id)) {
      mockHistory.selectedIds.add(id);
    }
  },
  lastAddedTimestamp: 0,
  handleStorageChange: jest.fn(),
  refresh: jest.fn(),
  searchItems: jest.fn(),
  setSort: jest.fn(),
};
const mockSettings = {
  config: { needsHistoryReorganize: true } as Partial<AppConfig>,
};
const mockCommittedConfig = jest.fn(async () => mockSettings.config);
const mockCompleteReorganization = jest.fn();
jest.mock('@/services/ConfigService', () => ({
  configService: {
    getConfig: () => mockCommittedConfig(),
    completeHistoryReorganization: (signal?: AbortSignal) => mockCompleteReorganization(signal),
  },
}));
const mockSync = {
  waitUntilReady: jest.fn(async () => true),
  syncIncremental: jest.fn(async () => {}),
  getReorganizeAbortController: () => mockController,
  setReorganizeAbortController: (controller: AbortController | null) => {
    mockController = controller;
  },
};
let mockController: AbortController | null;
let mockNotify: HistoryChangeCallback;
const mockConvert = jest.fn();

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useIsFocused: () => mockFocused,
  useFocusEffect: (callback: () => void) => mockFocusEffect(callback),
}));
let mockFocused = true;
function mockFocusEffect(callback: () => void) {
  useEffect(() => (mockFocused ? callback() : undefined), [callback, mockFocused]);
}
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: mockTranslate }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('@/hooks/useHistoryDisplaySettings', () => ({ useHistoryDisplaySettings: () => ({}) }));
jest.mock('@/stores/historyStore', () => ({
  useHistoryStore: Object.assign(() => mockHistory, { getState: () => mockHistory }),
}));
jest.mock('@/stores', () => ({
  useSettingsStore: Object.assign(() => mockSettings, { getState: () => mockSettings }),
}));
jest.mock('@/stores/transferQueueStore', () => ({
  useTransferQueueStore: () => ({ subscribe: mockSubscribeQueue }),
}));
jest.mock('@/storage', () => ({
  historyStorage: {
    setOnChangeCallback: (callback: HistoryChangeCallback) => {
      mockNotify = callback;
    },
    convertToLocalRecords: (signal: AbortSignal) => mockConvert(signal),
  },
}));
jest.mock('@/services/history/HistorySyncService', () => ({
  getHistorySyncService: () => mockSync,
}));
jest.mock('@/services/history/HistoryTransferQueue', () => ({}));
jest.mock('@/utils/index', () => ({ formatFileSize: (bytes: number) => bytes + ' B' }));
jest.mock('@/services/clipboard/LocalClipboard', () => ({}));
jest.mock('@/components/ClipboardTypeIcon', () => ({ ClipboardTypeIcon: 'Icon' }));
jest.mock('@/utils/fileActions', () => ({ pickSaveDirectory: jest.fn() }));
jest.mock('@/utils/fileStorage', () => ({}));
jest.mock('@/utils/clipboard/clipboardContentUtils', () => ({
  saveContentDataToDirectory: jest.fn(),
  contentFromCopiedFile: jest.fn(),
}));
jest.mock('@/utils/clipboard/convert', () => ({ historyItemToContent: (item: unknown) => item }));
jest.mock('@/components/HistoryCategoryPager', () => ({ HistoryCategoryPager: 'CategoryPager' }));
const mockTiming = jest.fn((value: number, _config: { duration: number }) => value);
const mockDelay = jest.fn((_ms: number, value: number) => value);
function mockSharedValue(value: number) {
  return React.useRef({ value }).current;
}
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { View: 'AnimatedHistoryCell' },
  useReducedMotion: () => false,
  ReduceMotion: { Never: 'never' },
  useSharedValue: (v: number) => mockSharedValue(v),
  useAnimatedStyle: (read: () => unknown) => read(),
  useAnimatedProps: (read: () => unknown) => read(),
  withTiming: (v: number, config: { duration: number }) => mockTiming(v, config),
  withDelay: (ms: number, v: number) => mockDelay(ms, v),
}));
type MockListProps = {
  data: ({ profileHash: string } | null)[];
  CellRendererComponent: React.ComponentType<{ index: number; style: { top: number } }>;
};
function MockList(props: MockListProps) {
  const Cell = props.CellRendererComponent;
  const cells = props.data.map((row, index) => (
    <Cell key={row?.profileHash ?? 'padding'} index={index} style={{ top: index * 80 }} />
  ));
  return React.createElement('NativeHistoryList', props, cells);
}
jest.mock('@shopify/flash-list', () => ({ FlashList: (props: MockListProps) => MockList(props) }));
jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('@/screens/pickClipboardImage', () => ({ pickClipboardImage: jest.fn() }));
jest.mock('expo-image-picker', () => ({}));
jest.mock('expo-file-system/legacy', () => ({}));
jest.mock('@/components/HistoryImageTile', () => ({ HistoryImageTile: 'TransitionTile' }));
jest.mock('@/components/HistoryImageViewer', () => ({ HistoryImageViewer: 'ImagePreview' }));
jest.mock('react-native-screens/experimental', () => ({ SafeAreaView: 'NativeSafeArea' }));
jest.mock('@/components/HistoryImageGrid', () => ({}));
jest.mock('@/components/HistoryListItem', () => ({ HistoryListItem: 'HistoryRow' }));
jest.mock('@/components/TransferQueueModal', () => ({ TransferQueueModal: () => null }));
jest.mock('@/components/MessageToast', () => ({ MessageToast: () => null }));
jest.mock('@/screens/WordPickerScreen', () => ({ WordPickerScreen: 'WordPicker' }));

beforeEach(() => {
  AppState.currentState = 'active';
  mockSettings.config = { needsHistoryReorganize: true };
  jest.clearAllMocks();
  mockConvert.mockReset();
  jest.mocked(AppState.addEventListener).mockReturnValue({ remove: jest.fn() });
});

function page(covered = false, closeOverlay?: () => void) {
  return (
    <NavigationOverlayHost covered={covered}>
      <HistoryScreen />
      {closeOverlay && (
        <NavigationOverlay onRequestClose={closeOverlay}>
          <Text>传输队列</Text>
        </NavigationOverlay>
      )}
    </NavigationOverlayHost>
  );
}

it.each(['addFile', 'addImage'] as const)(
  '历史导入 %s 复用上传卡片，取消后忽略迟到结果，失败可重试',
  async (action) => {
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = true;
    mockSettings.config.needsHistoryReorganize = false;
    const platform = jest.replaceProperty(Platform, 'OS', 'android');
    const handlers = new Set<Parameters<typeof BackHandler.addEventListener>[1]>();
    const back = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, handler) => {
      handlers.add(handler);
      return { remove: () => handlers.delete(handler) };
    });
    const uri = 'file:///picked/cache.png';
    const fileName = action === 'addImage' ? 'photo.png' : 'report.pdf';
    const asset = { uri, fileName, width: 1, height: 1, fileSize: 10 };
    jest.mocked(pickClipboardImage).mockResolvedValue({ canceled: false, asset });
    jest.mocked(DocumentPicker.getDocumentAsync).mockResolvedValue({
      canceled: false,
      assets: [{ uri, name: fileName, size: 10, lastModified: 0 }],
    });
    const content = {
      type: action === 'addImage' ? ('Image' as const) : ('File' as const),
      text: fileName,
      fileUri: uri,
      fileName,
      timestamp: 1,
      hasData: true,
    };
    let resolveOld!: (value: typeof content) => void;
    const prepare = jest
      .mocked(contentFromCopiedFile)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveOld = resolve;
        })
      )
      .mockRejectedValueOnce(new Error('read failed'))
      .mockResolvedValueOnce(content);
    let finish!: () => void;
    const save = jest.spyOn(historyService, 'addLocalContent').mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve(createHistoryItem({ ...content, profileHash: 'abc' }));
      })
    );
    let screen!: TestRenderer.ReactTestRenderer;
    const card = () => screen.root.findByType(QuickLoadingPage).props;
    const press = async (label: string) => {
      const button = screen.root.find(
        (node) => node.type === TouchableOpacity && node.props.children?.props?.children === label
      );
      await act(async () => {
        button.props.onPress();
      });
    };
    try {
      await act(async () => {
        screen = TestRenderer.create(page());
      });
      const header = mockNavigation.setOptions.mock.calls.at(-1)![0].headerRight();
      const items = header.props.children.at(-1).props.items;
      const pick = items.find(
        (entry: { label: string }) => entry.label === 'history.' + action
      ).onPress;
      await act(async () => {
        await Promise.all([pick(), pick()]);
      });
      const picker = action === 'addImage' ? pickClipboardImage : DocumentPicker.getDocumentAsync;
      expect(picker).toHaveBeenCalledTimes(1);
      expect(card().previewText).toBe(fileName);
      expect(card().loadingText).toBe('history.hashingFile');
      expect(card().previewImage).toBe(action === 'addImage' ? uri : undefined);
      const [source, name, signal, , report] = prepare.mock.calls[0];
      expect([source, name]).toEqual([uri, fileName]);
      const info = { progress: 0.5, bytesTransferred: 5, totalBytes: 10 };
      await act(async () => report?.(info));
      expect(card().progress).toEqual(info);
      await press('common.cancel');
      expect(signal?.aborted).toBe(true);
      expect(screen.root.findAllByType(QuickLoadingPage)).toHaveLength(0);
      await act(async () => {
        await pick();
      });
      await act(async () => {
        resolveOld(content);
      });
      expect(save).not.toHaveBeenCalled();
      await act(async () => screen.update(page(true)));
      expect(handlers.size).toBe(0);
      await act(async () => screen.update(page()));
      await press('common.retry');
      expect(save).toHaveBeenCalledTimes(1);
      expect(card().loadingText).toBe('quickTile.savingFile');
      expect(card().progress).toBeNull();
      const [, saveSignal, copyProgress] = save.mock.calls[0];
      expect(saveSignal).toBe(prepare.mock.calls[2][2]);
      await act(async () => copyProgress?.(info));
      expect(card().progress).toEqual(info);
      if (action === 'addImage') {
        await act(async () => screen.update(page(false, jest.fn())));
        expect(saveSignal?.aborted).toBe(true);
        expect(screen.root.findAllByType(NavigationOverlay)).toHaveLength(1);
      }
      await act(async () => finish());
      expect(screen.root.findAllByType(QuickLoadingPage)).toHaveLength(0);
    } finally {
      await act(async () => screen?.unmount());
      save.mockRestore();
      prepare.mockReset();
      back.mockRestore();
      platform.restore();
      env.IS_REACT_ACT_ENVIRONMENT = previous;
    }
  }
);

it.each([
  { scenario: '切到其他页面', focused: false, covered: false, overlay: null },
  { scenario: '被快捷卡片覆盖', focused: true, covered: true, overlay: null },
  { scenario: '传输队列被快捷卡片覆盖', focused: true, covered: true, overlay: 'queue' },
  { scenario: '打开分词后切页', focused: false, covered: false, overlay: 'picker' },
])(
  'Android 历史多选在$scenario时让出返回键，恢复后按返回退出多选',
  async ({ focused, covered, overlay }) => {
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = true;
    const platform = jest.replaceProperty(Platform, 'OS', 'android');
    const handlers = new Set<Parameters<typeof BackHandler.addEventListener>[1]>();
    const back = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, handler) => {
      handlers.add(handler);
      return { remove: () => handlers.delete(handler) };
    });
    const item = { type: 'Text', profileHash: 'A' };
    mockHistory.items = [item];
    mockSettings.config.needsHistoryReorganize = false;
    let screen!: TestRenderer.ReactTestRenderer;
    function row() {
      const tab = screen.root.findByType(HistoryCategoryPager);
      const route = tab.props.navigationState.routes[0];
      const scene = tab.props.renderScene({ route, active: true });
      return scene.props.children.props.renderItem({ item }).props;
    }
    try {
      await act(async () => {
        screen = TestRenderer.create(page());
      });
      expect(handlers.size).toBe(0);
      await act(async () => row().onLongPress(item));
      expect(handlers.size).toBe(1);

      if (overlay === 'picker') {
        await act(async () => row().onWordPick('分词'));
      }
      const closeOverlay = overlay === 'queue' ? jest.fn() : undefined;
      if (closeOverlay) {
        await act(async () => screen.update(page(false, closeOverlay)));
      }
      mockFocused = focused;
      await act(async () => screen.update(page(covered, closeOverlay)));
      expect(handlers.size).toBe(0);

      mockFocused = true;
      await act(async () => screen.update(page(false, closeOverlay)));
      if (overlay === 'picker') {
        expect(handlers.size).toBe(0);
        // 分词面板按 onComplete 的变化重新注册返回监听，不能抢在新浮层前面。
        const closePicker = screen.root.findByType(WordPickerScreen).props.onComplete;
        await act(async () => screen.update(page(false, jest.fn())));
        expect(screen.root.findByType(WordPickerScreen).props.onComplete).toBe(closePicker);
        await act(async () => screen.update(page()));
        await act(async () => closePicker());
      }
      if (closeOverlay) {
        await act(async () => {
          [...handlers]
            .reverse()
            .some((handler) => handler({ type: 'hardwareBackPress', timeStamp: 0 }));
        });
        expect(closeOverlay).toHaveBeenCalledTimes(1);
        await act(async () => screen.update(page()));
      }
      expect(row()).toMatchObject({ isMultiSelectMode: true, isSelected: true });
      expect(handlers.size).toBe(1);
      const [pressBack] = handlers;
      await act(async () => {
        expect(pressBack({ type: 'hardwareBackPress', timeStamp: 0 })).toBe(true);
      });
      expect(row()).toMatchObject({ isMultiSelectMode: false, isSelected: false });
      expect(handlers.size).toBe(0);
    } finally {
      await act(async () => screen?.unmount());
      mockFocused = true;
      mockHistory.items = [];
      mockHistory.clearSelection();
      back.mockRestore();
      platform.restore();
      env.IS_REACT_ACT_ENVIRONMENT = previous;
    }
  }
);

it('历史页预渲染时不查询或同步，首次进入后按焦点和切服同步', async () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  const appEvents = jest.mocked(AppState.addEventListener);
  const servers = ['a', 'b'].map((id) => ({
    id,
    type: 'syncclipboard' as const,
    url: 'https://' + id,
  }));
  mockSettings.config = { servers, activeServerIndex: 0, enableHistorySync: true };
  let finish!: () => void;
  mockSync.syncIncremental.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  jest.useFakeTimers();
  mockFocused = false;
  let screen!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      screen = TestRenderer.create(page());
    });
    await act(async () => jest.advanceTimersByTime(500));
    mockNotify([], 'delete');
    expect(mockHistory.handleStorageChange).not.toHaveBeenCalled();
    expect(mockSubscribeQueue).not.toHaveBeenCalled();
    expect(mockHistory.searchItems).not.toHaveBeenCalled();
    expect(mockEnsureCurrentServer).not.toHaveBeenCalled();
    expect(mockSync.syncIncremental).not.toHaveBeenCalled();

    mockFocused = true;
    await act(async () => screen.update(page()));
    await act(async () => jest.advanceTimersByTime(500));
    expect(mockSubscribeQueue).toHaveBeenCalledTimes(1);
    expect(mockHistory.searchItems).toHaveBeenCalledTimes(1);
    expect(mockEnsureCurrentServer).toHaveBeenCalledTimes(1);
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(1);
    mockSettings.config = { ...mockSettings.config, activeServerIndex: 1 };
    await act(async () => screen.update(page()));
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(2);
    await act(async () => finish());
    mockFocused = false;
    mockSettings.config = { ...mockSettings.config, activeServerIndex: 0 };
    await act(async () => screen.update(page()));
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(2);
    mockNotify([], 'delete');
    expect(mockHistory.handleStorageChange).toHaveBeenCalledTimes(1);
    mockFocused = true;
    await act(async () => screen.update(page()));
    await act(async () => jest.advanceTimersByTime(500));
    expect(mockHistory.searchItems).toHaveBeenCalledTimes(1);
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(3);
    expect(appEvents.mock.calls.some(([event]) => event === 'change')).toBe(false);
    AppState.currentState = 'background';
    mockSettings.config = { ...mockSettings.config, activeServerIndex: 1 };
    await act(async () => screen.update(page()));
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(3);
    AppState.currentState = 'active';
    await act(async () => screen.update(page()));
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(3);

    mockFocused = false;
    await act(async () => screen.update(page()));
    let selected!: () => void;
    mockEnsureCurrentServer.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          selected = resolve;
        })
    );
    mockFocused = true;
    await act(async () => screen.update(page()));
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(3);
    await act(async () => selected());
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(4);
    await act(async () => screen.update(page(true)));
    mockSettings.config = { ...mockSettings.config, activeServerIndex: 0 };
    await act(async () => screen.update(page(true)));
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(4);
    await act(async () => screen.update(page()));
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(5);
  } finally {
    finish?.();
    mockFocused = true;
    await act(async () => screen?.unmount());
    jest.useRealTimers();
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

it('原服务器不支持历史同步时，等待当前网络选服后再判断是否整理', async () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  mockSettings.config = {
    servers: [
      { type: 'webdav', url: 'https://a' },
      { type: 'syncclipboard', url: 'https://b' },
    ],
    activeServerIndex: 0,
    enableHistorySync: true,
    needsHistoryReorganize: true,
  };
  mockEnsureCurrentServer.mockImplementationOnce(async () => {
    mockSettings.config = { ...mockSettings.config, activeServerIndex: 1 };
  });
  let screen!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      screen = TestRenderer.create(<HistoryScreen />);
    });
    expect(mockEnsureCurrentServer).toHaveBeenCalledTimes(1);
    expect(mockConvert).not.toHaveBeenCalled();
    expect(mockCompleteReorganization).toHaveBeenCalledWith(undefined);
  } finally {
    await act(async () => screen?.unmount());
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

it('重新开启同步尚在保存时，历史页等待提交后跳过整理', async () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  mockCommittedConfig.mockImplementationOnce(async () => {
    await pending;
    return {
      servers: [{ type: 'syncclipboard', url: 'https://a' }],
      activeServerIndex: 0,
      enableHistorySync: true,
      needsHistoryReorganize: true,
    };
  });
  let screen!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      screen = TestRenderer.create(<HistoryScreen />);
    });
    expect(mockConvert).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(mockConvert).not.toHaveBeenCalled();
    expect(mockCompleteReorganization).toHaveBeenCalledTimes(1);
  } finally {
    finish();
    await act(async () => screen?.unmount());
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

it.each(['success', 'failure', 'cancel', 'unmount'])(
  '整理期间只有页面暂停订阅，并按 %s 结果恢复或清理列表',
  async (outcome) => {
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = true;
    mockController = null;
    let finish!: () => void;
    const pending = new Promise<void>((resolve, reject) => {
      finish = outcome === 'failure' ? () => reject(new Error(outcome)) : resolve;
    });
    mockConvert.mockReturnValue(pending);

    const listener = jest.fn();
    historyService.addChangeCallback(listener);
    let screen!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        screen = TestRenderer.create(<HistoryScreen />);
      });
      expect(
        screen.root
          .findAllByType(Text)
          .some((node) => node.props.children === 'history.reorganizing')
      ).toBe(true);
      expect(mockEnsureCurrentServer).not.toHaveBeenCalled();
      mockNotify([], 'delete');
      expect(listener).toHaveBeenCalledWith([], 'delete');
      expect(mockHistory.handleStorageChange).not.toHaveBeenCalled();
      expect(screen.root.findAllByType(TextInput)).toHaveLength(0);
      expect(mockConvert).toHaveBeenCalledWith(mockSync.getReorganizeAbortController()?.signal);
      if (outcome === 'unmount') {
        const controller = mockSync.getReorganizeAbortController();
        await act(async () => screen.unmount());
        expect(controller?.signal.aborted).toBe(true);
        await act(async () => {
          finish();
        });
        mockNotify([], 'delete');
        expect(listener).toHaveBeenCalledTimes(2);
        expect(mockHistory.handleStorageChange).not.toHaveBeenCalled();
        expect(mockHistory.refresh).not.toHaveBeenCalled();
        expect(mockCompleteReorganization).not.toHaveBeenCalled();
        return;
      }
      if (outcome === 'cancel') {
        mockSync.getReorganizeAbortController()?.abort();
      }
      await act(async () => {
        finish();
      });
      expect(mockCompleteReorganization).toHaveBeenCalledTimes(outcome === 'success' ? 1 : 0);
      if (outcome === 'success') {
        expect(mockCompleteReorganization).toHaveBeenCalledWith(mockConvert.mock.calls[0][0]);
      }
      expect(mockHistory.refresh).toHaveBeenCalledTimes(1);
      expect(screen.root.findAllByType(TextInput)).toHaveLength(1);
      mockNotify([], 'delete');
      expect(mockHistory.handleStorageChange).toHaveBeenCalledTimes(1);
      expect(mockSync.getReorganizeAbortController()).toBeNull();
    } finally {
      finish();
      await act(async () => screen?.unmount());
      historyService.removeChangeCallback(listener);
      env.IS_REACT_ACT_ENVIRONMENT = previous;
    }
  }
);

it.each([true, false])(
  '取消后再次聚焦，收尾时按最新配置决定是否重试（需要整理：%s）',
  async (stillNeeded) => {
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = true;
    let finish!: () => void;
    mockConvert
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finish = resolve;
        })
      )
      .mockResolvedValueOnce(undefined);
    let screen!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        screen = TestRenderer.create(<HistoryScreen />);
      });
      mockFocused = false;
      await act(async () => screen.update(<HistoryScreen />));
      mockSync.getReorganizeAbortController()?.abort();
      mockFocused = true;
      await act(async () => screen.update(<HistoryScreen />));
      expect(mockConvert).toHaveBeenCalledTimes(1);
      mockSettings.config = { needsHistoryReorganize: stillNeeded };
      await act(async () => {
        finish();
      });
      expect(mockConvert).toHaveBeenCalledTimes(stillNeeded ? 2 : 1);
      expect(mockCompleteReorganization).toHaveBeenCalledTimes(stillNeeded ? 1 : 0);
    } finally {
      finish();
      mockSettings.config = { needsHistoryReorganize: true };
      mockFocused = true;
      await act(async () => screen?.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = previous;
    }
  }
);

it('确认删除后继续预览剩余图片，删除最后一张才关闭', async () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  const d = { type: 'Image', profileHash: 'D' };
  const e = { type: 'Image', profileHash: 'E' };
  mockHistory.items = [d, e];
  mockSettings.config.needsHistoryReorganize = false;
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const remove = jest.spyOn(historyService, 'deleteItemWithTransfers').mockResolvedValue();
  let screen!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      screen = TestRenderer.create(<HistoryScreen />);
    });
    const tab = screen.root.findByType(HistoryCategoryPager);
    const route = tab.props.navigationState.routes[0];
    const neighbor = tab.props.renderScene({ route, active: false });
    expect(neighbor.props.children.props.renderItem({ item: e }).props.allowAutoDownload).toBe(
      false
    );
    expect(neighbor.props.children.props.onEndReached).toBeUndefined();
    const scene = tab.props.renderScene({ route, active: true });
    expect(scene.props.children.props.renderItem({ item: e }).props.allowAutoDownload).toBe(true);
    await act(async () =>
      scene.props.children.props.renderItem({ item: e }).props.onPreviewImage(e)
    );

    for (const item of [e, d]) {
      screen.root.findByType(HistoryImageViewer).props.onDelete(item);
      const confirm = alert.mock.lastCall?.[2]?.find((button) => button.style === 'destructive');
      expect(confirm).toBeDefined();
      await act(async () => confirm?.onPress?.());
      expect(remove).toHaveBeenLastCalledWith(item);
      mockHistory.items = mockHistory.items.filter((entry) => entry !== item);
      await act(async () => screen.update(<HistoryScreen />));
      if (item === e) {
        expect(screen.root.findByType(HistoryImageViewer).props.images).toEqual([d]);
      } else {
        expect(screen.root.findAllByType(HistoryImageViewer)).toHaveLength(0);
      }
    }
  } finally {
    await act(async () => screen?.unmount());
    alert.mockRestore();
    remove.mockRestore();
    mockHistory.items = [];
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

it('新增记录由列表保持浏览位置，只有再次点击历史标签才主动回顶', async () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  jest.useFakeTimers();
  mockSettings.config.needsHistoryReorganize = false;
  mockHistory.items = [{ type: 'Text', profileHash: 'old' }];
  const scrollToOffset = jest.fn();
  const prepare = jest.fn();
  let offset = 0;
  let screen!: TestRenderer.ReactTestRenderer;
  let list: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      screen = TestRenderer.create(<HistoryScreen />);
    });
    const currentList = () => {
      const pager = screen.root.findByType(HistoryCategoryPager).props;
      const route = pager.navigationState.routes[0];
      return pager.renderScene({ route, active: true }).props.children;
    };
    await act(async () => {
      list = TestRenderer.create(currentList(), {
        createNodeMock: () => ({
          scrollToOffset,
          getAbsoluteLastScrollOffset: () => offset,
          prepareForLayoutAnimationRender: prepare,
        }),
      });
    });
    const nativeList = () => list.root.findByType(mockHost('NativeHistoryList')).props;
    const firstKey = () => nativeList().keyExtractor(nativeList().data[0], 0);
    const topAnchor = firstKey();
    const oldKey = nativeList().keyExtractor(nativeList().data[1], 1);
    expect(oldKey).toBe('old');
    for (const hash of ['first', 'second']) {
      offset = hash === 'first' ? 0 : 150;
      mockHistory.items = [{ type: 'Text', profileHash: hash }, ...mockHistory.items];
      mockHistory.lastAddedTimestamp++;
      await act(async () => screen.update(<HistoryScreen />));
      await act(async () => list.update(currentList()));
      await act(async () => jest.advanceTimersByTime(200));
      expect(scrollToOffset).not.toHaveBeenCalled();
      if (offset === 0) {
        expect(mockTiming).toHaveBeenCalledWith(160, { duration: 210, reduceMotion: 'never' });
        expect(mockDelay).toHaveBeenCalledWith(110, 1);
      } else {
        expect(mockTiming).not.toHaveBeenCalled();
      }
      mockTiming.mockClear();
      expect(firstKey()).toBe(topAnchor);
      expect(nativeList().data[1].profileHash).toBe(hash);
      expect(nativeList().data.at(-1).profileHash).toBe(oldKey);
    }
    offset = 0;
    for (const hash of ['burst-1', 'burst-2', 'burst-3']) {
      mockHistory.items = [{ type: 'Text', profileHash: hash }, ...mockHistory.items];
      await act(async () => screen.update(<HistoryScreen />));
      await act(async () => list.update(currentList()));
      await act(async () => jest.advanceTimersByTime(15));
    }
    expect(nativeList().data[1].profileHash).toBe('second');
    await act(async () => jest.advanceTimersByTime(65));
    expect(nativeList().data[1].profileHash).toBe('burst-3');
    mockHistory.items = [{ type: 'Text', profileHash: 'during-drag' }, ...mockHistory.items];
    await act(async () => screen.update(<HistoryScreen />));
    await act(async () => list.update(currentList()));
    offset = 80;
    await act(async () => jest.advanceTimersByTime(100));
    expect(nativeList().data[1].profileHash).toBe('during-drag');
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(nativeList().maintainVisibleContentPosition).toEqual({ autoscrollToTopThreshold: 0 });
    const tabPress = mockNavigation.addListener.mock.calls.find(([event]) => event === 'tabPress');
    tabPress![1]();
    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: true });
  } finally {
    await act(async () => list?.unmount());
    await act(async () => screen?.unmount());
    mockHistory.items = [];
    mockHistory.lastAddedTimestamp = 0;
    jest.useRealTimers();
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

it.each(['ios', 'android'] as const)(
  '%s 历史列表和图片网格可滚到底栏下，多选操作留在栏上方',
  async (os) => {
    const platform = jest.replaceProperty(Platform, 'OS', os);
    const { clearMessage, showMessage } = useMessageStore.getState();
    clearMessage();
    const item = { type: 'Text', profileHash: 'sample' };
    mockHistory.items = [item];
    mockSettings.config.needsHistoryReorganize = false;
    let screen!: TestRenderer.ReactTestRenderer;
    const list = (key: string) => {
      const pager = screen.root.findByType(HistoryCategoryPager).props;
      return pager.renderScene({ route: { key }, active: true }).props.children.props;
    };
    const bottomInsets = () =>
      screen.root.findAllByType(SafeAreaView).filter((view) => view.props.edges.bottom);
    try {
      await act(async () => {
        screen = TestRenderer.create(page());
      });
      expect(bottomInsets()).toHaveLength(0);
      for (const key of ['all', 'Image']) {
        expect(list(key).contentInsetAdjustmentBehavior).toBe(
          os === 'ios' ? 'automatic' : undefined
        );
      }
      const expected = os === 'ios' ? 1 : 0;
      await act(async () => showMessage('测试提示'));
      expect(bottomInsets()).toHaveLength(expected);
      await act(async () => clearMessage());
      expect(bottomInsets()).toHaveLength(0);
      await act(async () => list('all').renderItem({ item }).props.onLongPress(item));
      expect(bottomInsets()).toHaveLength(expected);
      expect(list('Image').contentInsetAdjustmentBehavior).toBeUndefined();
      await act(async () => list('all').renderItem({ item }).props.onWordPick('分词'));
      expect(bottomInsets()).toHaveLength(expected);
    } finally {
      await act(async () => screen?.unmount());
      mockHistory.items = [];
      mockHistory.clearSelection();
      clearMessage();
      platform.restore();
    }
  }
);

it('仅当前历史图片分类播放动图，离开页面、被遮挡或打开预览时暂停，返回后恢复', async () => {
  const image = { type: 'Image', profileHash: 'animated' };
  mockHistory.items = [image];
  mockSettings.config.needsHistoryReorganize = false;
  let screen!: TestRenderer.ReactTestRenderer;
  const grid = (active = true) => {
    const pager = screen.root.findByType(HistoryCategoryPager).props;
    return pager.renderScene({ route: { key: 'Image' }, active }).props.children.props;
  };
  try {
    await act(async () => {
      screen = TestRenderer.create(page());
    });
    expect(grid(false).playAnimations).toBe(false);
    expect(grid().playAnimations).toBe(true);
    mockFocused = false;
    await act(async () => screen.update(page()));
    expect(grid().playAnimations).toBe(false);
    mockFocused = true;
    await act(async () => screen.update(page(true)));
    expect(grid().playAnimations).toBe(false);
    await act(async () => screen.update(page()));
    expect(grid().playAnimations).toBe(true);
    await act(async () => grid().onPressItem(image, false));
    expect(grid().playAnimations).toBe(false);
    await act(async () => screen.root.findByType(HistoryImageViewer).props.onClose());
    expect(grid().playAnimations).toBe(true);
  } finally {
    await act(async () => screen?.unmount());
    mockFocused = true;
    mockHistory.items = [];
  }
});

it('图片分类立即显示新增图片并保留滚动位置', async () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  jest.useFakeTimers();
  const older = { type: 'Image', profileHash: 'old' };
  const newer = { type: 'Image', profileHash: 'new' };
  mockSettings.config.needsHistoryReorganize = false;
  mockHistory.items = [older];
  let screen!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      screen = TestRenderer.create(<HistoryScreen />);
    });
    const currentGrid = () => {
      const pager = screen.root.findByType(HistoryCategoryPager).props;
      const route = pager.navigationState.routes.find((r: { key: string }) => r.key === 'Image');
      return pager.renderScene({ route, active: true }).props.children.props;
    };
    const scrollToOffset = jest.fn();
    currentGrid().activeListRef.current = { scrollToOffset };
    mockHistory.items = [newer, older];
    mockHistory.lastAddedTimestamp++;
    await act(async () => screen.update(<HistoryScreen />));
    await act(async () => jest.advanceTimersByTime(200));
    expect(currentGrid().data).toEqual([newer, older]);
    expect(scrollToOffset).not.toHaveBeenCalled();
  } finally {
    await act(async () => screen?.unmount());
    mockHistory.items = [];
    mockHistory.lastAddedTimestamp = 0;
    jest.useRealTimers();
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

describe('文件组保存进度', () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  const a = { type: 'Group', profileHash: 'A', fileUri: 'file:///A.zip' };
  const b = { type: 'Group', profileHash: 'B', fileUri: 'file:///B.zip' };
  let screen!: TestRenderer.ReactTestRenderer;

  beforeEach(async () => {
    env.IS_REACT_ACT_ENVIRONMENT = true;
    mockSettings.config.needsHistoryReorganize = false;
    mockHistory.items = [a, b];
    jest.mocked(pickSaveDirectory).mockResolvedValue('file:///dest');
    await act(async () => {
      screen = TestRenderer.create(<HistoryScreen />);
    });
  });

  afterEach(async () => {
    await act(async () => screen.unmount());
    mockHistory.items = [];
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  });

  function row(item: typeof a) {
    const tab = screen.root.findByType(HistoryCategoryPager);
    const route = tab.props.navigationState.routes[0];
    const scene = tab.props.renderScene({ route, active: true });
    return scene.props.children.props.renderItem({ item }).props;
  }

  async function start(item: typeof a) {
    let finish!: () => void;
    let signal!: AbortSignal;
    let report!: (info: ProgressInfo) => void;
    jest.mocked(saveContentDataToDirectory).mockImplementationOnce(
      (_content, _uri, abortSignal, onProgress) =>
        new Promise<void>((resolve, reject) => {
          signal = abortSignal!;
          report = onProgress!;
          finish = resolve;
          signal.addEventListener('abort', () =>
            reject(Object.assign(new Error(), { name: 'AbortError' }))
          );
        })
    );
    await act(async () => {
      void row(item).onSave(item);
    });
    const progress = (bytes: number) =>
      report({ progress: bytes / 100, bytesTransferred: bytes, totalBytes: 100 });
    return { signal, progress, finish };
  }

  it('两项进度交错时各自显示，取消第一项不影响第二项', async () => {
    const first = await start(a);
    const second = await start(b);
    await act(async () => {
      second.progress(25);
      first.progress(80);
    });
    expect(row(b).saveProgress.progress).toBe(0.25);
    expect(row(a).saveProgress.progress).toBe(0.8);
    await act(async () => row(a).onCancelSave());
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    expect(row(a).saveProgress).toBeUndefined();
    expect(row(b).saveProgress.progress).toBe(0.25);
    await act(async () => second.finish());
    expect(row(b).saveProgress).toBeUndefined();
  });

  it('先完成的任务和取消选目录都不能清掉另一项的进度', async () => {
    const first = await start(a);
    const second = await start(b);
    await act(async () => {
      second.progress(45);
      first.finish();
    });
    expect(row(b).saveProgress?.progress).toBe(0.45);
    jest.mocked(pickSaveDirectory).mockResolvedValueOnce(null);
    await act(async () => row(a).onSave(a));
    expect(row(b).saveProgress?.progress).toBe(0.45);
    await act(async () => row(b).onCancelSave());
    expect(second.signal.aborted).toBe(true);
  });

  it('重试后忽略同一项前次保存的迟到进度', async () => {
    const first = await start(a);
    await act(async () => row(a).onCancelSave());
    const retry = await start(a);
    await act(async () => {
      retry.progress(10);
      first.progress(90);
    });
    expect(row(a).saveProgress.progress).toBe(0.1);
    await act(async () => retry.finish());
  });
});

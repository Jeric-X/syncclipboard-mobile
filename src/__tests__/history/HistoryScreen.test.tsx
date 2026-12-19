import {
  act,
  render,
  userEvent,
  fireEvent,
  type RenderResult,
} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { hostNode, hostNodes } from '../helpers/renderer';
import React, { useEffect } from 'react';
import {
  FlatList,
  type FlatListProps,
  Alert,
  UIManager,
  AppState,
  BackHandler,
  Platform,
  Share,
  StyleSheet,
  Text,
} from 'react-native';
import { NavigationOverlay, NavigationOverlayHost } from '@/components/NavigationOverlay';
import * as DocumentPicker from 'expo-document-picker';
import { pickClipboardImage } from '@/screens/pickClipboardImage';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { useMessageStore } from '@/stores/messageStore';
import { scrolledPreviewSource } from '@/components/historyImagePreviewSource';
import { AlbumDisplay } from '@/components/HistoryImageTile';
import { TagFilter } from '@/components/TagFilter';
import { HistoryDock } from '@/components/HistoryDock';
import { blankFilter } from '@/components/historyBrowse';
import * as BottomSheet from '@/components/BottomSheetOverlay';
import { MetadataEditor } from '@/components/MetadataEditor';
import { HistoryScreen } from '@/screens/HistoryScreen';
import { historyService } from '@/services/history/HistoryService';
import { pickSaveDirectory } from '@/utils/fileActions';
import {
  contentFromCopiedFile,
  saveContentDataToDirectory,
} from '@/utils/clipboard/clipboardContentUtils';
import { createHistoryItem, HistorySyncStatus, type HistoryItem } from '@/types/clipboard';
import type { ProgressInfo } from '@/types/progress';
import type { AppConfig } from '@/types/storage';
import type { HistoryChangeCallback } from '@/storage/HistoryStorage';

const mockNavigation = { addListener: jest.fn(), setOptions: jest.fn(), isFocused: () => true };
const mockEnsureCurrentServer = jest.fn(async () => {});
jest.mock('@/services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: { selectServerForCurrentNetworkOnce: () => mockEnsureCurrentServer() },
}));
const mockTranslate = (key: string, values?: { count?: number; tag?: string }) => {
  if (key === 'history.removeTag') {
    return '移除标签 ' + values?.tag;
  }
  return key === 'history.characters' ? values?.count + ' 个字符' : key;
};
let mockTaskChanged: (task: unknown) => void;
const mockQueue = {
  getProfileTask: jest.fn(),
  onTaskStatusChanged: (changed: (task: unknown) => void) => {
    mockTaskChanged = changed;
  },
  offTaskStatusChanged: jest.fn(),
  cancelTask: jest.fn(),
};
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
  loadItems: jest.fn(),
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
  enqueueTransfer: jest.fn().mockResolvedValue(true),
  waitUntilReady: jest.fn(async () => true),
  syncIncremental: jest.fn(async () => {}),
  syncAll: jest.fn(async () => 'completed'),
  getReorganizeAbortController: () => mockController,
  setReorganizeAbortController: (controller: AbortController | null) => {
    mockController = controller;
  },
};
let mockController: AbortController | null;
let mockNotify: HistoryChangeCallback;
const mockConvert = jest.fn();
const mockHistoryItems = jest.fn(async (): Promise<HistoryItem[]> => []);

type BackCallback = (event: { data: { action: { type: string } } }) => void;
let mockPrevent: BackCallback | undefined;
let mockBack: (type?: string) => void;
function mockStack({ children }: { children: React.ReactNode }) {
  type Entry = { name: string; params?: { id: string } };
  type Options = { headerRight?: () => React.ReactNode };
  const [routes, setRoutes] = React.useState<Entry[]>([{ name: 'HistoryMain' }]);
  const [options, setOptions] = React.useState<Options>({});
  const navigation = React.useMemo(() => {
    const pop = () => setRoutes((current) => current.slice(0, -1));
    return {
      ...mockNavigation,
      getParent: () => mockNavigation,
      navigate: (name: string, params?: Entry['params']) =>
        setRoutes((current) => [...current, { name, params }]),
      setOptions,
      dispatch: (action: { type: string }) => {
        if (action.type === 'POP_TO_TOP') {
          setRoutes((current) => current.slice(0, 1));
        } else {
          pop();
        }
      },
      goBack: pop,
    };
  }, []);
  mockBack = (type = 'GO_BACK') => {
    if (mockPrevent) {
      mockPrevent({ data: { action: { type } } });
    } else {
      navigation.goBack();
    }
  };
  type Screen = React.ReactElement<{
    name: string;
    component: React.ComponentType<{ navigation: typeof navigation; route: Entry }>;
  }>;
  const [main, group] = React.Children.toArray(children) as React.ReactElement<{
    children: React.ReactNode;
  }>[];
  const screens = [main, ...React.Children.toArray(group.props.children)] as Screen[];
  return (
    <>
      {routes.map((route, index) => {
        const Component = screens.find((screen) => screen.props.name === route.name)!.props
          .component;
        return (
          <React.Fragment key={route.name}>
            {route.name === 'CategoryEditor' && options.headerRight?.()}
            {index === 0 || index === routes.length - 1 ? (
              <Component navigation={navigation} route={route} />
            ) : null}
          </React.Fragment>
        );
      })}
    </>
  );
}
jest.mock('@react-navigation/native-stack', () => ({
  createNativeStackNavigator: () => ({ Navigator: mockStack, Screen: 'Screen', Group: 'Group' }),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  usePreventRemove: (enabled: boolean, callback: BackCallback) =>
    mockPreventRemove(enabled, callback),
  useIsFocused: () => mockFocused,
  useFocusEffect: (callback: () => void) => mockFocusEffect(callback),
}));
function mockPreventRemove(enabled: boolean, callback: BackCallback) {
  useEffect(() => {
    mockPrevent = enabled ? callback : undefined;
    return () => {
      mockPrevent = undefined;
    };
  }, [enabled, callback]);
}
let mockFocused = true;
function mockFocusEffect(callback: () => void) {
  useEffect(() => (mockFocused ? callback() : undefined), [callback, mockFocused]);
}
jest.mock('expo-crypto', () => ({ randomUUID: jest.requireActual('node:crypto').randomUUID }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: mockTranslate }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('@/hooks/useHistoryDisplaySettings', () => {
  const { useState } = jest.requireActual<typeof React>('react');
  return {
    useHistoryDisplaySettings: () => {
      const [imageLayout, setImageLayout] = useState('grid');
      return { imageLayout, setImageLayout };
    },
  };
});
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
    getAllItems: () => mockHistoryItems(),
    setOnChangeCallback: (callback: HistoryChangeCallback) => {
      mockNotify = callback;
    },
    convertToLocalRecords: (signal: AbortSignal) => mockConvert(signal),
  },
}));
jest.mock('@/services/history/HistorySyncService', () => ({
  getHistorySyncService: () => mockSync,
}));
jest.mock('@/services/history/HistoryTransferQueue', () => ({
  getHistoryTransferQueue: () => mockQueue,
}));
jest.mock('@/utils/index', () => ({ formatFileSize: (bytes: number) => bytes + ' B' }));
jest.mock('@/services/clipboard/LocalClipboard', () => ({
  localClipboard: { readTextFromFileUri: jest.fn() },
}));
jest.mock('@/components/ClipboardTypeIcon', () => ({ ClipboardTypeIcon: 'Icon' }));
jest.mock('@/utils/fileActions', () => ({
  pickSaveDirectory: jest.fn(),
  getExistingFile: (uri?: string) => (uri === 'file:///local' ? { uri } : undefined),
}));
jest.mock('@/utils/fileStorage', () => ({}));
jest.mock('@/utils/clipboard/clipboardContentUtils', () => ({
  saveContentDataToDirectory: jest.fn(),
  contentFromCopiedFile: jest.fn(),
}));
jest.mock('@/utils/clipboard/convert', () => ({ historyItemToContent: (item: unknown) => item }));
jest.mock('@/components/QuickLoadingPage', () => {
  const { createElement } = jest.requireActual('react');
  const { QuickLoadingPage } = jest.requireActual<typeof import('@/components/QuickLoadingPage')>(
    '@/components/QuickLoadingPage'
  );
  return {
    QuickLoadingPage: (props: React.ComponentProps<typeof QuickLoadingPage>) =>
      createElement('LoadingPage', props, <QuickLoadingPage {...props} />),
  };
});
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(), setItem: jest.fn() },
}));
jest.mock('expo-glass-effect', () => ({
  GlassView: 'GlassView',
  isLiquidGlassAvailable: () => false,
}));
jest.mock('@react-native-menu/menu', () => ({ MenuView: 'MenuView' }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeScreen' }));
jest.mock('react-native-gesture-handler', () => ({
  GestureDetector: 'GestureDetector',
  usePanGesture: (options: unknown) => options,
}));
jest.mock('@/components/HistoryCategoryPager', () => ({ HistoryCategoryPager: 'CategoryPager' }));
const mockTiming = jest.fn((value: number, _config: { duration: number }) => value);
const mockDelay = jest.fn((_ms: number, value: number) => value);
function mockSharedValue(value: number) {
  return React.useRef({ value }).current;
}
const mockVisibility = jest.fn();
const mockFrame = jest.fn((_tick: (frame: { timeSincePreviousFrame: number }) => void) => ({
  setActive: jest.fn(),
}));
const mockScrollTo = jest.fn();
jest.mock('react-native-worklets', () => ({
  scheduleOnRN: (callback: (visible: boolean) => void, visible: boolean) => callback(visible),
}));
jest.mock('react-native-reanimated', () => ({
  useAnimatedReaction: (read: () => boolean, apply: (visible: boolean, prev: boolean) => void) =>
    mockVisibility(read, apply),
  __esModule: true,
  default: { View: 'AnimatedHistoryCell', ScrollView: 'ScrollView' },
  useFrameCallback: (tick: Parameters<typeof mockFrame>[0]) => mockFrame(tick),
  scrollTo: (...args: unknown[]) => mockScrollTo(...args),
  useDerivedValue: (read: () => number) => ({
    get value() {
      return read();
    },
  }),
  FadeIn: { duration: () => ({}) },
  useReducedMotion: () => false,
  useAnimatedRef: () => mockAnimatedRef,
  useScrollOffset: () => mockSharedValue(0),
  ReduceMotion: { Never: 'never' },
  useSharedValue: (v: number) => mockSharedValue(v),
  useAnimatedStyle: (read: () => unknown) => read(),
  useAnimatedProps: (read: () => unknown) => read(),
  withTiming: (v: number, config: { duration: number }, complete?: (finished: boolean) => void) => {
    complete?.(true);
    return mockTiming(v, config);
  },
  withDelay: (ms: number, v: number) => mockDelay(ms, v),
}));
const mockAnimatedRef = Object.assign(
  jest.fn((node: object) => {
    mockAnimatedRef.current = node;
  }),
  { current: null as object | null }
);
let mockListRef: object;
type MockListProps = {
  ref?: React.Ref<object>;
  data: { profileHash?: string; key?: string }[];
  CellRendererComponent: React.ComponentType<{ index: number; style: { top: number } }>;
};
function MockList(props: MockListProps) {
  React.useImperativeHandle(props.ref, () => mockListRef);
  const Cell = props.CellRendererComponent;
  const cells = props.data.map((row, index) => (
    <Cell key={row.profileHash ?? row.key} index={index} style={{ top: index * 80 }} />
  ));
  return React.createElement('NativeHistoryList', { ...props, ref: undefined }, cells);
}
jest.mock('@shopify/flash-list', () => ({ FlashList: (props: MockListProps) => MockList(props) }));
jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('@/screens/pickClipboardImage', () => ({ pickClipboardImage: jest.fn() }));
jest.mock('expo-image-picker', () => ({}));
jest.mock('expo-file-system/legacy', () => ({}));
function MockBottomSheetOverlay({
  onRequestClose,
  title,
  headerActions,
  children,
  visible,
  onDismiss,
}: {
  onRequestClose: () => void;
  title: string;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
  visible: boolean;
  onDismiss: () => void;
}) {
  React.useEffect(() => {
    if (!visible) {
      onDismiss();
    }
  }, [visible, onDismiss]);
  return visible ? (
    <>
      <Text onPress={onRequestClose} testID="closeSheet">
        {title}
      </Text>
      {headerActions}
      {children}
    </>
  ) : null;
}
function MockSheetScroll({ ref, ...props }: React.PropsWithChildren<{ ref?: React.Ref<object> }>) {
  React.useImperativeHandle(ref, () => ({ scrollToEnd: jest.fn() }), []);
  return React.createElement('SheetScroll', props);
}
function MockSheetList(props: FlatListProps<string[]>) {
  return <FlatList testID="SheetList" {...props} />;
}
jest.mock('@/components/BottomSheetOverlay', () => ({
  __esModule: true,
  BottomSheetOverlay: MockBottomSheetOverlay,
  BottomSheetScrollView: MockSheetScroll,
  BottomSheetFlatList: MockSheetList,
}));
jest.mock('@/components/HistoryImageViewer', () => ({ HistoryImageViewer: 'ImagePreview' }));
jest.mock('react-native-screens/experimental', () => ({ SafeAreaView: 'NativeSafeArea' }));
jest.mock('@/components/HistoryListItem', () => ({ HistoryListItem: 'HistoryRow' }));
jest.mock('@/components/TransferQueueModal', () => ({ TransferQueueModal: 'TransferSheet' }));
jest.mock('@/components/MessageToast', () => ({ MessageToast: () => null }));
function MockWordPicker({ onComplete }: { onComplete: () => void }) {
  return (
    <NavigationOverlay onRequestClose={onComplete}>
      <Text>分词</Text>
    </NavigationOverlay>
  );
}
jest.mock('@/screens/WordPickerScreen', () => ({ WordPickerScreen: MockWordPicker }));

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
    let screen!: RenderResult;
    const card = () => hostNode(screen, 'LoadingPage').props;

    try {
      screen = await render(page());
      const pick = () => pressDockAction(screen, action);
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
      await fireEvent.press(screen.getByText('common.cancel'));
      expect(signal?.aborted).toBe(true);
      expect(hostNodes(screen, 'LoadingPage')).toHaveLength(0);
      await act(async () => {
        await pick();
      });
      await act(async () => {
        resolveOld(content);
      });
      expect(save).not.toHaveBeenCalled();
      await screen.rerender(page(true));
      expect(handlers.size).toBe(0);
      await screen.rerender(page());
      await userEvent.press(screen.getByText('common.retry'));
      expect(save).toHaveBeenCalledTimes(1);
      expect(card().loadingText).toBe('quickTile.savingFile');
      expect(card().progress).toBeNull();
      const [, saveSignal, copyProgress] = save.mock.calls[0];
      expect(saveSignal).toBe(prepare.mock.calls[2][2]);
      await act(async () => copyProgress?.(info));
      expect(card().progress).toEqual(info);
      if (action === 'addImage') {
        await screen.rerender(page(false, jest.fn()));
        expect(saveSignal?.aborted).toBe(true);
        expect(screen.getByText('传输队列')).toBeOnTheScreen();
        expect(hostNodes(screen, 'LoadingPage')).toHaveLength(0);
      }
      await act(async () => finish());
      expect(hostNodes(screen, 'LoadingPage')).toHaveLength(0);
    } finally {
      await screen?.unmount();
      save.mockRestore();
      prepare.mockReset();
      back.mockRestore();
      platform.restore();
    }
  }
);

it.each([
  { scenario: '切到其他页面', focused: false, covered: false, overlay: null },
  { scenario: '被快捷卡片覆盖', focused: true, covered: true, overlay: null },
  { scenario: '传输队列被快捷卡片覆盖', focused: true, covered: true, overlay: 'queue' },
  { scenario: '分词被快捷卡片覆盖', focused: true, covered: true, overlay: 'picker' },
])(
  'Android 历史多选在$scenario时让出返回键，恢复后按返回退出多选',
  async ({ focused, covered, overlay }) => {
    const platform = jest.replaceProperty(Platform, 'OS', 'android');
    const handlers = new Set<Parameters<typeof BackHandler.addEventListener>[1]>();
    const back = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, handler) => {
      handlers.add(handler);
      return { remove: () => handlers.delete(handler) };
    });
    const item = { type: 'Text', profileHash: 'A' };
    mockHistory.items = [item];
    mockSettings.config.needsHistoryReorganize = false;
    let screen!: RenderResult;
    function row() {
      const tab = hostNode(screen, 'CategoryPager');
      const route = tab.props.navigationState.routes[0];
      const scene = tab.props.renderScene({ route, active: true });
      return scene.props.children.props.renderItem({ item }).props;
    }
    try {
      screen = await render(page());
      expect(handlers.size).toBe(0);
      expect(row().menuItems.map((choice: { id: string }) => choice.id)).toContain('select');
      await selectFromDock(screen);
      expect(mockHistory.selectedIds.size).toBe(0);
      expect(row().isSelected).toBe(false);
      await act(async () => row().onPress(item));
      expect(handlers.size).toBe(1);

      if (overlay === 'picker') {
        await act(async () => row().onWordPick('分词'));
      }
      const closeOverlay = overlay === 'queue' ? jest.fn() : undefined;
      if (closeOverlay) {
        await screen.rerender(page(false, closeOverlay));
      }
      mockFocused = focused;
      await screen.rerender(page(covered, closeOverlay));
      expect(handlers.size).toBe(0);

      mockFocused = true;
      await screen.rerender(page(false, closeOverlay));
      if (overlay === 'picker') {
        expect(handlers.size).toBe(1);
        const [dismiss] = handlers;
        await act(() => {
          expect(dismiss({ type: 'hardwareBackPress', timeStamp: 0 })).toBe(true);
        });
      }
      if (closeOverlay) {
        await act(async () => {
          [...handlers]
            .reverse()
            .some((handler) => handler({ type: 'hardwareBackPress', timeStamp: 0 }));
        });
        expect(closeOverlay).toHaveBeenCalledTimes(1);
        await screen.rerender(page());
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
      await screen?.unmount();
      mockFocused = true;
      mockHistory.items = [];
      mockHistory.clearSelection();
      back.mockRestore();
      platform.restore();
    }
  }
);

it('历史页预渲染时不查询或同步，首次进入后按焦点和切服同步', async () => {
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
  let screen!: RenderResult;
  try {
    screen = await render(page());
    await act(async () => jest.advanceTimersByTime(500));
    mockNotify([], 'delete');
    expect(mockHistory.handleStorageChange).not.toHaveBeenCalled();
    expect(mockSubscribeQueue).not.toHaveBeenCalled();
    expect(mockHistory.searchItems).not.toHaveBeenCalled();
    expect(mockEnsureCurrentServer).not.toHaveBeenCalled();
    expect(mockSync.syncIncremental).not.toHaveBeenCalled();

    mockFocused = true;
    await screen.rerender(page());
    await act(async () => jest.advanceTimersByTime(500));
    expect(mockSubscribeQueue).toHaveBeenCalledTimes(1);
    expect(mockHistory.searchItems).toHaveBeenCalledTimes(1);
    expect(mockEnsureCurrentServer).toHaveBeenCalledTimes(1);
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(1);
    mockSettings.config = { ...mockSettings.config, activeServerIndex: 1 };
    await screen.rerender(page());
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(2);
    await act(async () => finish());
    mockFocused = false;
    mockSettings.config = { ...mockSettings.config, activeServerIndex: 0 };
    await screen.rerender(page());
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(2);
    mockNotify([], 'delete');
    expect(mockHistory.handleStorageChange).toHaveBeenCalledTimes(1);
    mockFocused = true;
    await screen.rerender(page());
    await act(async () => jest.advanceTimersByTime(500));
    expect(mockHistory.searchItems).toHaveBeenCalledTimes(1);
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(3);
    expect(appEvents.mock.calls.some(([event]) => event === 'change')).toBe(false);
    AppState.currentState = 'background';
    mockSettings.config = { ...mockSettings.config, activeServerIndex: 1 };
    await screen.rerender(page());
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(3);
    AppState.currentState = 'active';
    await screen.rerender(page());
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(3);

    mockFocused = false;
    await screen.rerender(page());
    let selected!: () => void;
    mockEnsureCurrentServer.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          selected = resolve;
        })
    );
    mockFocused = true;
    await screen.rerender(page());
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(3);
    await act(async () => selected());
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(4);
    await screen.rerender(page(true));
    mockSettings.config = { ...mockSettings.config, activeServerIndex: 0 };
    await screen.rerender(page(true));
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(4);
    await screen.rerender(page());
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(5);
  } finally {
    finish?.();
    mockFocused = true;
    await screen?.unmount();
    jest.useRealTimers();
  }
});

it('切入历史页后立即打开菜单，自动同步开始和结束都不打断菜单操作', async () => {
  mockSettings.config = {
    servers: [{ type: 'syncclipboard', url: 'https://a' }],
    activeServerIndex: 0,
    enableHistorySync: true,
  };
  let ready!: () => void;
  let finish!: () => void;
  mockEnsureCurrentServer.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      ready = resolve;
    })
  );
  mockSync.syncIncremental.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  mockFocused = false;
  const screen = await render(page());
  const menu = () => screen.getByLabelText('common.moreOptions');
  const resync = () => {
    menu().props.onPressAction({ nativeEvent: { event: 'resync' } });
    menu().props.onCloseMenu();
  };
  try {
    mockFocused = true;
    await screen.rerender(page());
    const button = menu();
    await act(async () => button.props.onOpenMenu());
    await act(async () => ready());
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(1);
    expect(menu()).toBe(button);
    await act(async () => resync());
    expect(mockSync.syncAll).not.toHaveBeenCalled();
    expect(useMessageStore.getState().message?.text).toBe('history.syncing');

    await act(async () => button.props.onOpenMenu());
    await act(async () => finish());
    expect(menu()).toBe(button);
    await act(async () => resync());
    expect(mockSync.syncAll).toHaveBeenCalledTimes(1);
  } finally {
    mockFocused = true;
    await screen.unmount();
    useMessageStore.getState().clearMessage();
  }
});

it.each([false, true])(
  '恢复排序前打开菜单，保留菜单和用户选择（提前选择排序 %s）',
  async (chooseFirst) => {
    mockSettings.config = { needsHistoryReorganize: false };
    let restore!: (value: string) => void;
    const savedSort = new Promise<string>((resolve) => {
      restore = resolve;
    });
    const read = jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
      return key === '@syncclipboard:history:sort_field' ? savedSort : null;
    });
    const screen = await render(page());
    try {
      const menu = screen.getByLabelText('common.moreOptions');
      await act(async () => menu.props.onOpenMenu());
      const sortActions = () =>
        menu.props.actions.find((item: { id: string }) => item.id === 'sortBy').subactions;
      expect(sortActions()).toMatchObject([{ state: 'off' }, { state: 'off' }]);
      if (chooseFirst) {
        await act(async () => {
          menu.props.onPressAction({ nativeEvent: { event: 'sortByTime' } });
          menu.props.onCloseMenu();
        });
      }
      await act(async () => restore('lastAccessed'));
      expect(mockHistory.setSort).toHaveBeenCalledTimes(1);
      expect(mockHistory.setSort).toHaveBeenCalledWith({
        field: chooseFirst ? 'timestamp' : 'lastAccessed',
        order: 'desc',
      });
      if (!chooseFirst) {
        expect(screen.getByLabelText('common.moreOptions')).toBe(menu);
        expect(sortActions()).toMatchObject([{ state: 'off' }, { state: 'on' }]);
        await act(async () => {
          menu.props.onPressAction({ nativeEvent: { event: 'queue' } });
          menu.props.onCloseMenu();
        });
        expect(hostNode(screen, 'TransferSheet').props.visible).toBe(true);
      }
    } finally {
      await screen.unmount();
      read.mockReset();
    }
  }
);

it('原服务器不支持历史同步时，等待当前网络选服后再判断是否整理', async () => {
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
    // 只模拟已提交的选服结果，避免排序加载后的渲染额外触发切服同步。
    mockCommittedConfig.mockResolvedValueOnce({ ...mockSettings.config, activeServerIndex: 1 });
  });
  await render(<HistoryScreen />);
  expect(mockEnsureCurrentServer).toHaveBeenCalledTimes(1);
  expect(mockConvert).not.toHaveBeenCalled();
  expect(mockCompleteReorganization).toHaveBeenCalledWith(undefined);
});

it('重新开启同步尚在保存时，历史页等待提交后跳过整理', async () => {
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
  let screen!: RenderResult;
  try {
    screen = await render(<HistoryScreen />);
    expect(mockConvert).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(mockConvert).not.toHaveBeenCalled();
    expect(mockCompleteReorganization).toHaveBeenCalledTimes(1);
  } finally {
    finish();
    await screen?.unmount();
  }
});

it.each(['success', 'failure', 'cancel', 'unmount'])(
  '整理期间只有页面暂停订阅，并按 %s 结果恢复或清理列表',
  async (outcome) => {
    mockController = null;
    let finish!: () => void;
    const pending = new Promise<void>((resolve, reject) => {
      finish = outcome === 'failure' ? () => reject(new Error(outcome)) : resolve;
    });
    mockConvert.mockReturnValue(pending);

    const listener = jest.fn();
    historyService.addChangeCallback(listener);
    let screen!: RenderResult;
    try {
      screen = await render(<HistoryScreen />);
      expect(screen.getByText('history.reorganizing')).toBeOnTheScreen();
      expect(mockEnsureCurrentServer).not.toHaveBeenCalled();
      mockNotify([], 'delete');
      expect(listener).toHaveBeenCalledWith([], 'delete');
      expect(mockHistory.handleStorageChange).not.toHaveBeenCalled();
      expect(mockConvert).toHaveBeenCalledWith(mockSync.getReorganizeAbortController()?.signal);
      if (outcome === 'unmount') {
        const controller = mockSync.getReorganizeAbortController();
        await screen.unmount();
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
      expect(hostNodes(screen, 'CategoryPager')).toHaveLength(1);
      mockNotify([], 'delete');
      expect(mockHistory.handleStorageChange).toHaveBeenCalledTimes(1);
      expect(mockSync.getReorganizeAbortController()).toBeNull();
    } finally {
      finish();
      await screen?.unmount();
      historyService.removeChangeCallback(listener);
    }
  }
);

it.each([true, false])(
  '取消后再次聚焦，收尾时按最新配置决定是否重试（需要整理：%s）',
  async (stillNeeded) => {
    let finish!: () => void;
    mockConvert
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finish = resolve;
        })
      )
      .mockResolvedValueOnce(undefined);
    let screen!: RenderResult;
    try {
      screen = await render(<HistoryScreen />);
      mockFocused = false;
      await screen.rerender(<HistoryScreen />);
      mockSync.getReorganizeAbortController()?.abort();
      mockFocused = true;
      await screen.rerender(<HistoryScreen />);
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
      await screen?.unmount();
    }
  }
);

it('历史预览按关闭时的图片和滚动位置跟随列表，反向滚动恢复裁切区域，离屏时失去目标', async () => {
  const first = { type: 'Image', profileHash: 'first' };
  const next = { type: 'Image', profileHash: 'next' };
  mockHistory.items = [first, next];
  mockSettings.config.needsHistoryReorganize = false;
  const screen = await render(<HistoryScreen />);
  const rect = (y: number, height: number) => ({
    getBoundingClientRect: () => ({
      x: 0,
      left: 0,
      right: 100,
      width: 100,
      y,
      top: y,
      bottom: y + height,
      height,
    }),
  });
  try {
    const pager = hostNode(screen, 'CategoryPager').props;
    const scene = pager.renderScene({ route: pager.navigationState.routes[0], active: true });
    const list = scene.props.children.props;
    const offset = { value: 120 };
    list.ref({ previewOffset: offset });
    scene.props.ref.current = rect(100, 400);
    list.renderItem({ item: next }).props.previewRef(rect(80, 100));
    await act(async () => list.renderItem({ item: first }).props.onPreviewImage(first));
    const viewer = hostNode(screen, 'ImagePreview').props;
    expect(viewer.previewOffset).toBe(offset);
    offset.value = 200;
    const target = viewer.measureSource(next.profileHash, offset.value);
    expect(target).toMatchObject({ y: 100, height: 80, centerY: 130 });
    expect(scrolledPreviewSource(target, 200)).toBe(target);
    expect(scrolledPreviewSource(target, 240)).toMatchObject({ y: 100, height: 40, centerY: 90 });
    expect(scrolledPreviewSource(target, 160)).toMatchObject({ y: 120, height: 100, centerY: 170 });
    expect(scrolledPreviewSource(target, 280)).toBeNull();
    expect(scrolledPreviewSource(target, -170)).toMatchObject({ y: 450, height: 50, centerY: 500 });
    expect(scrolledPreviewSource(target, -220)).toBeNull();
  } finally {
    await screen.unmount();
    mockHistory.items = [];
  }
});

it('确认删除后继续预览剩余图片，删除最后一张才关闭', async () => {
  const d = { type: 'Image', profileHash: 'D' };
  const e = { type: 'Image', profileHash: 'E' };
  mockHistory.items = [d, e];
  mockSettings.config.needsHistoryReorganize = false;
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const remove = jest.spyOn(historyService, 'deleteItemWithTransfers').mockResolvedValue();
  let screen!: RenderResult;
  try {
    screen = await render(<HistoryScreen />);
    const tab = hostNode(screen, 'CategoryPager');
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
      hostNode(screen, 'ImagePreview').props.onDelete(item);
      const confirm = alert.mock.lastCall?.[2]?.find((button) => button.style === 'destructive');
      expect(confirm).toBeDefined();
      await act(async () => confirm?.onPress?.());
      expect(remove).toHaveBeenLastCalledWith(item);
      mockHistory.items = mockHistory.items.filter((entry) => entry !== item);
      await screen.rerender(<HistoryScreen />);
      if (item === e) {
        expect(hostNode(screen, 'ImagePreview').props.images).toEqual([d]);
      } else {
        expect(hostNodes(screen, 'ImagePreview')).toHaveLength(0);
      }
    }
  } finally {
    await screen?.unmount();
    alert.mockRestore();
    remove.mockRestore();
    mockHistory.items = [];
  }
});

it('新增记录由列表保持浏览位置，只有再次点击历史标签才主动回顶', async () => {
  jest.useFakeTimers();
  mockSettings.config.needsHistoryReorganize = false;
  mockHistory.items = [{ type: 'Text', profileHash: 'old' }];
  const scrollToOffset = jest.fn();
  const prepare = jest.fn();
  let offset = 0;
  let screen!: RenderResult;
  let list!: RenderResult;
  try {
    screen = await render(<HistoryScreen />);
    const currentList = () => {
      const pager = hostNode(screen, 'CategoryPager').props;
      const route = pager.navigationState.routes[0];
      return pager.renderScene({ route, active: true }).props.children;
    };
    let nativeScroll = {};
    mockListRef = {
      getNativeScrollRef: () => nativeScroll,
      scrollToOffset,
      getAbsoluteLastScrollOffset: () => offset,
      prepareForLayoutAnimationRender: prepare,
    };
    list = await render(currentList());
    expect(mockAnimatedRef.current).toBe(nativeScroll);
    nativeScroll = {};
    await list.rerender(React.cloneElement(currentList(), { onRefresh: jest.fn() }));
    expect(mockAnimatedRef.current).toBe(nativeScroll);
    const nativeList = () => hostNode(list, 'NativeHistoryList').props;
    const firstKey = () => nativeList().keyExtractor(nativeList().data[0], 0);
    const topAnchor = firstKey();
    const oldKey = nativeList().keyExtractor(nativeList().data[1], 1);
    expect(oldKey).toBe('old');
    for (const hash of ['first', 'second']) {
      offset = hash === 'first' ? 0 : 150;
      mockHistory.items = [{ type: 'Text', profileHash: hash }, ...mockHistory.items];
      mockHistory.lastAddedTimestamp++;
      await screen.rerender(<HistoryScreen />);
      await list.rerender(currentList());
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
      await screen.rerender(<HistoryScreen />);
      await list.rerender(currentList());
      await act(async () => jest.advanceTimersByTime(15));
    }
    expect(nativeList().data[1].profileHash).toBe('second');
    await act(async () => jest.advanceTimersByTime(65));
    expect(nativeList().data[1].profileHash).toBe('burst-3');
    mockHistory.items = [{ type: 'Text', profileHash: 'during-drag' }, ...mockHistory.items];
    await screen.rerender(<HistoryScreen />);
    await list.rerender(currentList());
    offset = 80;
    await act(async () => jest.advanceTimersByTime(100));
    expect(nativeList().data[1].profileHash).toBe('during-drag');
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(nativeList().maintainVisibleContentPosition).toEqual({ autoscrollToTopThreshold: 0 });
    const tabPress = mockNavigation.addListener.mock.calls.find(([event]) => event === 'tabPress');
    tabPress![1]();
    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: true });
  } finally {
    await list?.unmount();
    await screen?.unmount();
    mockHistory.items = [];
    mockHistory.lastAddedTimestamp = 0;
    jest.useRealTimers();
  }
});

it('分享长文本时读取完整附件，附件不可读时提示分享失败', async () => {
  const item = {
    type: 'Text',
    profileHash: 'long',
    text: '预览',
    hasData: true,
    fileUri: 'file:///text.txt',
  };
  mockHistory.items = [item];
  mockSettings.config.needsHistoryReorganize = false;
  const share = jest
    .spyOn(Share, 'share')
    .mockResolvedValue({ action: Share.sharedAction, activityType: undefined });
  const read = jest.mocked(localClipboard.readTextFromFileUri);
  const screen = await render(page());
  try {
    const scene = hostNode(screen, 'CategoryPager').props.renderScene({
      route: { key: 'all' },
      active: true,
    });
    const row = scene.props.children.props.renderItem({ item });
    read.mockResolvedValueOnce('预览和后续正文').mockRejectedValueOnce(new Error('missing'));
    await act(async () => row.props.onShare(item));
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ message: '预览和后续正文' }));
    await act(async () => row.props.onShare(item));
    expect(useMessageStore.getState().message).toEqual({
      text: 'history.shareFailed',
      type: 'error',
    });
    expect(share).toHaveBeenCalledTimes(1);
  } finally {
    await screen.unmount();
    share.mockRestore();
    useMessageStore.getState().clearMessage();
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
    let screen!: RenderResult;
    const list = (key: string) => {
      const pager = hostNode(screen, 'CategoryPager').props;
      return pager.renderScene({ route: { key }, active: true }).props.children.props;
    };
    const bottomInsets = () =>
      hostNodes(screen, 'NativeSafeArea').filter((view) => view.props.edges.bottom);
    try {
      screen = await render(page());
      expect(bottomInsets()).toHaveLength(os === 'ios' ? 1 : 0);
      const controls = hostNodes(screen, 'View').find(
        (view) => view.props.onLayout && view.props.style?.bottom === 0
      );
      expect(controls).toBeDefined();
      const height = os === 'ios' ? 149.5 : 66;
      await act(async () => controls!.props.onLayout({ nativeEvent: { layout: { height } } }));
      for (const key of ['all', 'Image']) {
        expect(list(key).bottomSpace).toBe(Math.ceil(height));
        expect(list(key).contentInsetAdjustmentBehavior).toBeUndefined();
      }
      const expected = os === 'ios' ? 1 : 0;
      await act(async () => showMessage('测试提示'));
      const toast = hostNodes(screen, 'View').find(
        (view) =>
          view.props.pointerEvents === 'none' && view.props.style?.[1]?.bottom === Math.ceil(height)
      );
      expect(toast).toBeDefined();
      expect(bottomInsets()).toHaveLength(expected);
      await act(async () => clearMessage());
      expect(bottomInsets()).toHaveLength(os === 'ios' ? 1 : 0);
      await selectFromDock(screen);
      expect(bottomInsets()).toHaveLength(expected);
      expect(list('Image').contentInsetAdjustmentBehavior).toBeUndefined();
      await act(async () => list('all').renderItem({ item }).props.onWordPick('分词'));
      expect(bottomInsets()).toHaveLength(expected);
      const rightInsets = hostNodes(screen, 'NativeSafeArea').filter(
        (view) => view.props.edges.right
      );
      expect(rightInsets).toHaveLength(1);
    } finally {
      await screen?.unmount();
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
  let screen!: RenderResult;
  const grid = (active = true) => {
    const pager = hostNode(screen, 'CategoryPager').props;
    const list = pager.renderScene({ route: { key: 'Image', imageOnly: true }, active }).props
      .children.props;
    expect(list.imageLayout).toBe('grid');
    return list.renderItem({ item: image }).props;
  };
  try {
    screen = await render(page());
    expect(grid(false).playAnimations).toBe(false);
    expect(grid().playAnimations).toBe(true);
    mockFocused = false;
    await screen.rerender(page());
    expect(grid().playAnimations).toBe(false);
    mockFocused = true;
    await screen.rerender(page(true));
    expect(grid().playAnimations).toBe(false);
    await screen.rerender(page());
    expect(grid().playAnimations).toBe(true);
    await act(async () => grid().onPreviewImage(image));
    expect(grid().playAnimations).toBe(false);
    await act(async () => hostNode(screen, 'ImagePreview').props.onClose());
    expect(grid().playAnimations).toBe(true);
  } finally {
    await screen?.unmount();
    mockFocused = true;
    mockHistory.items = [];
  }
});

it('图片分类立即显示新增图片并保留滚动位置', async () => {
  jest.useFakeTimers();
  const older = { type: 'Image', profileHash: 'old' };
  const newer = { type: 'Image', profileHash: 'new' };
  mockSettings.config.needsHistoryReorganize = false;
  mockHistory.items = [older];
  let screen!: RenderResult;
  try {
    screen = await render(<HistoryScreen />);
    const currentGrid = () => {
      const pager = hostNode(screen, 'CategoryPager').props;
      const route = pager.navigationState.routes.find((r: { key: string }) => r.key === 'Image');
      return pager.renderScene({ route, active: true }).props.children.props;
    };
    const scrollToOffset = jest.fn();
    currentGrid().ref({ scrollToOffset });
    mockHistory.items = [newer, older];
    mockHistory.lastAddedTimestamp++;
    await screen.rerender(<HistoryScreen />);
    await act(async () => jest.advanceTimersByTime(200));
    expect(currentGrid().data).toEqual([newer, older]);
    expect(scrollToOffset).not.toHaveBeenCalled();
  } finally {
    await screen?.unmount();
    mockHistory.items = [];
    mockHistory.lastAddedTimestamp = 0;
    jest.useRealTimers();
  }
});

describe('文件组保存进度', () => {
  const a = { type: 'Group', profileHash: 'A', fileUri: 'file:///A.zip' };
  const b = { type: 'Group', profileHash: 'B', fileUri: 'file:///B.zip' };
  let screen!: RenderResult;

  beforeEach(async () => {
    mockSettings.config.needsHistoryReorganize = false;
    mockHistory.items = [a, b];
    jest.mocked(pickSaveDirectory).mockResolvedValue('file:///dest');
    screen = await render(<HistoryScreen />);
  });

  afterEach(async () => {
    await screen.unmount();
    mockHistory.items = [];
  });

  function row(item: typeof a) {
    const tab = hostNode(screen, 'CategoryPager');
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

it('底栏菜单可在没有任务时打开传输队列，筛选与切换分类不会发起新的同步', async () => {
  mockSettings.config.needsHistoryReorganize = false;
  const screen = await render(page());
  try {
    expect(hostNode(screen, 'TransferSheet').props.visible).toBe(false);
    await selectFromDock(screen, 'queue');
    expect(hostNode(screen, 'TransferSheet').props.visible).toBe(true);
    await act(async () => hostNode(screen, 'TransferSheet').props.onClose());
    const before = mockSync.syncIncremental.mock.calls.length;
    await act(async () => hostNode(screen, 'CategoryPager').props.onIndexChange(1));
    await fireEvent.press(screen.getByLabelText('history.tabStarred'));
    expect(mockSync.syncIncremental).toHaveBeenCalledTimes(before);
  } finally {
    await screen.unmount();
  }
});
it('大图中翻页后编辑当前图片，只提交改动字段并保留预览', async () => {
  const first = createHistoryItem({
    type: 'Image',
    profileHash: 'first',
    text: 'a.png',
    timestamp: 1,
    hasData: true,
  });
  const next = { ...first, profileHash: 'next', text: 'b.png', title: 'Before' };
  mockHistory.items = [first, next];
  mockSettings.config.needsHistoryReorganize = false;
  const get = jest.spyOn(historyService, 'getItem').mockResolvedValue(next);
  const save = jest.spyOn(historyService, 'updateMetadata').mockResolvedValue(true);
  const screen = await render(page());
  try {
    const pager = hostNode(screen, 'CategoryPager').props;
    const scene = pager.renderScene({ route: { key: 'all' }, active: true });
    await act(async () =>
      scene.props.children.props.renderItem({ item: first }).props.onPreviewImage(first)
    );
    const preview = hostNode(screen, 'ImagePreview').props;
    await act(async () => preview.onEdit(next));
    expect(screen.getByDisplayValue('Before')).toBeOnTheScreen();
    await fireEvent.changeText(
      screen.getByPlaceholderText('history.title'),
      ' \uFEFF\u0085After　\uFEFF'
    );
    await fireEvent.press(screen.getByTestId('closeSheet'));
    expect(save).toHaveBeenCalledWith('next', { title: 'After' });
    expect(hostNode(screen, 'ImagePreview').props.initialHash).toBe('first');
  } finally {
    await screen.unmount();
    get.mockRestore();
    save.mockRestore();
    mockHistory.items = [];
  }
});

function MeasurePhoto() {
  const { imageHeight } = React.useContext(AlbumDisplay);
  React.useLayoutEffect(() => {
    imageHeight!.value = 100;
  }, [imageHeight]);
  return null;
}

it('图片分类网格三列、列表两列，各自按日期分组', async () => {
  const images = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((profileHash, index) =>
    createHistoryItem({
      type: 'Image',
      text: profileHash + '.png',
      profileHash,
      hasData: true,
      timestamp: new Date(2026, 11, index === 7 ? 15 : 16, 12 - index).getTime(),
    })
  );
  mockHistory.items = images;
  mockSettings.config.needsHistoryReorganize = false;
  mockListRef = { getNativeScrollRef: () => ({}), getAbsoluteLastScrollOffset: () => 0 };
  const screen = await render(page());
  let list: RenderResult | undefined;
  try {
    const pager = hostNode(screen, 'CategoryPager').props;
    const scene = pager.renderScene({ route: { key: 'Image', imageOnly: true }, active: true });
    list = await render(scene.props.children);
    const native = hostNode(list, 'NativeHistoryList').props;
    expect(native.stickyHeaderIndices).toEqual([0, 3]);
    expect(native.contentContainerStyle.paddingBottom).toBe(
      scene.props.children.props.bottomSpace + 10
    );
    expect(native.automaticallyAdjustsScrollIndicatorInsets).toBe(false);
    const header = (target: string) =>
      native.renderItem({ item: native.data[0], index: 0, target });
    const day = Object.assign({}, ...header('Cell').props.style);
    const sticky = Object.assign({}, ...header('StickyHeader').props.style);
    expect(sticky.marginEnd).toBeGreaterThan(0);
    expect(sticky.marginEnd + sticky.paddingEnd).toBe(day.paddingEnd);
    await list.rerender(
      React.cloneElement(scene.props.children, { bottomSpace: 221, imageLayout: 'list' })
    );
    const updated = hostNode(list, 'NativeHistoryList').props;
    expect(updated.data).toBe(native.data);
    const photoWidth = (props: typeof native) => {
      const block = props.renderItem({ item: props.data[1], index: 1, target: 'Cell' });
      return block.props.children[0].props.style.width;
    };
    const block = updated.renderItem({ item: updated.data[1], index: 1, target: 'Cell' });
    const first = block.props.children[0];
    const last = block.props.children[4];
    const { viewport } = first.props;
    updated.onLayout({ nativeEvent: { layout: { height: 500 } } });
    const cellStyle = { top: 80 };
    const cell = await render(
      <updated.CellRendererComponent index={1} style={cellStyle}>
        {React.cloneElement(first, {}, <MeasurePhoto />)}
        {React.cloneElement(last, {}, <MeasurePhoto />)}
      </updated.CellRendererComponent>
    );
    try {
      const frames = hostNodes(cell, 'View').filter((node) => node.props.onLayout);
      const [readFirst, readLast] = mockVisibility.mock.calls.slice(-2).map(([read]) => read);
      frames[0].props.onLayout({ nativeEvent: { layout: { y: 0 } } });
      frames[1].props.onLayout({ nativeEvent: { layout: { y: 300 } } });
      expect([readFirst(), readLast()]).toEqual([true, true]);
      viewport.offset.value = 160;
      expect([readFirst(), readLast()]).toEqual([false, true]);
      viewport.offset.value = 470;
      expect([readFirst(), readLast()]).toEqual([false, false]);
    } finally {
      await cell.unmount();
    }
    expect(parseFloat(photoWidth(native))).toBeCloseTo(100 / 3);
    expect(photoWidth(updated)).toBe('50%');
    expect(updated.contentContainerStyle.paddingBottom).toBe(231);
    expect(updated.scrollIndicatorInsets.bottom).toBe(221);
    expect(native.data).toMatchObject([
      { count: 7 },
      { photos: images.slice(0, 6) },
      { photos: [images[6]] },
      { count: 1 },
      { photos: [images[7]] },
    ]);
  } finally {
    await list?.unmount();
    await screen.unmount();
    mockHistory.items = [];
  }
});

it('Android 快捷卡片退出后返回键先关闭标签抽屉，再退出历史详情', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  const handlers = new Set<Parameters<typeof BackHandler.addEventListener>[1]>();
  const back = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, handler) => {
    handlers.add(handler);
    return { remove: () => handlers.delete(handler) };
  });
  const pressBack = () =>
    [...handlers].reverse().some((handler) => handler({ type: 'hardwareBackPress', timeStamp: 0 }));
  // 保留真实的嵌套浮层和详情保存路径，仅略去动画与手势。
  const sheet = jest
    .spyOn(BottomSheet, 'BottomSheetOverlay')
    .mockImplementation(({ visible, children, allowNestedSheets, onRequestClose }) =>
      visible ? (
        <NavigationOverlay onRequestClose={onRequestClose}>
          {allowNestedSheets ? <NavigationOverlayHost>{children}</NavigationOverlayHost> : children}
        </NavigationOverlay>
      ) : null
    );
  const item = batchRecord('back');
  const get = jest.spyOn(historyService, 'getItem').mockResolvedValue(item);
  const save = jest.spyOn(historyService, 'updateMetadata').mockResolvedValue(true);
  const details = (covered: boolean) => (
    <NavigationOverlayHost covered={covered}>
      <MetadataEditor records={[item]} tags={['old', 'other']} close={jest.fn()} />
    </NavigationOverlayHost>
  );
  const screen = await render(details(false));
  try {
    await fireEvent.press(screen.getByRole('button', { name: 'history.editTags' }));
    await fireEvent.press(screen.getByRole('button', { name: 'other' }));
    await screen.rerender(details(true));
    expect(pressBack()).toBe(false);
    await screen.rerender(details(false));
    await act(async () => {
      expect(pressBack()).toBe(true);
    });
    expect(screen.queryByLabelText('history.searchOrAddTag')).toBeNull();
    expect(screen.getByPlaceholderText('history.title')).toBeOnTheScreen();
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      expect(pressBack()).toBe(true);
    });
    expect(save).toHaveBeenCalledWith('back', { tags: ['old', 'other'] });
  } finally {
    await screen.unmount();
    save.mockRestore();
    get.mockRestore();
    sheet.mockRestore();
    back.mockRestore();
    platform.restore();
  }
});

it('详情连续选择、取消与移除标签时保留筛选，返回详情时不保存未确认的搜索词', async () => {
  const item = batchRecord('details');
  const tags = ['old', 'other', 'old tag', 'hidden'];
  const get = jest.spyOn(historyService, 'getItem').mockResolvedValue(item);
  const save = jest.spyOn(historyService, 'updateMetadata').mockResolvedValue(true);
  const screen = await render(<MetadataEditor records={[item]} tags={tags} close={jest.fn()} />);
  try {
    await fireEvent.press(screen.getByRole('button', { name: 'history.editTags' }));
    const input = screen.getByPlaceholderText('history.searchOrAddTag');
    await fireEvent.changeText(input, 'o');
    const choice = (name: string, selected: boolean) =>
      screen.getByRole('button', { name, selected });
    await fireEvent.press(choice('other', false));
    expect(choice('other', true)).toBeOnTheScreen();
    expect(input.props.value).toBe('o');
    expect(screen.queryByRole('button', { name: 'hidden' })).toBeNull();
    await fireEvent.press(choice('old', true));
    expect(choice('old', false)).toBeOnTheScreen();
    expect(input.props.value).toBe('o');
    await fireEvent.press(screen.getByRole('button', { name: '移除标签 other' }));
    expect(input.props.value).toBe('o');
    await fireEvent.press(choice('other', false));
    await fireEvent.changeText(input, 'old tag');
    await fireEvent.press(screen.getByText('common.add'));
    expect(input.props.value).toBe('');
    expect(choice('hidden', false)).toBeOnTheScreen();
    expect(mockHistoryItems).not.toHaveBeenCalled();
    await fireEvent.changeText(input, '未确认 搜索');
    await fireEvent.press(screen.getByText('history.editTags'));
    expect(save).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'history.editTags' }));
    expect(screen.getByPlaceholderText('history.searchOrAddTag').props.value).toBe('');
    expect(choice('old tag', true)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('history.editTags'));
    await fireEvent.press(screen.getByText('history.details'));
    expect(save).toHaveBeenCalledWith('details', { tags: ['old tag', 'other'] });
  } finally {
    await screen.unmount();
    get.mockRestore();
    save.mockRestore();
  }
});

it('首页每次打开标签层读取一次候选，加载时添加的多词标签在重开后仍保留', async () => {
  const item = batchRecord('home');
  let resolve!: (items: HistoryItem[]) => void;
  mockHistoryItems.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    })
  );
  const screen = await render(<MetadataEditor records={[item]} close={jest.fn()} />);
  try {
    expect(mockHistoryItems).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'history.editTags' }));
    const input = screen.getByPlaceholderText('history.searchOrAddTag');
    await fireEvent.changeText(input, 'old tag');
    expect(input.props.value).toBe('old tag');
    await fireEvent.press(screen.getByText('common.add'));
    expect(screen.getByLabelText('移除标签 old tag')).toBeOnTheScreen();
    expect(input.props.value).toBe('');
    const another = { ...batchRecord('another'), tags: ['old tag'] };
    await act(async () => resolve([item, another]));
    expect(screen.getByRole('button', { name: 'old tag', selected: true })).toBeOnTheScreen();
    expect(mockHistoryItems).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByText('history.editTags'));
    mockHistoryItems.mockResolvedValueOnce([item]);
    await fireEvent.press(screen.getByRole('button', { name: 'history.editTags' }));
    expect(mockHistoryItems).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'old tag' })).toBeNull();
    expect(screen.getByLabelText('移除标签 old tag')).toBeOnTheScreen();
  } finally {
    await screen.unmount();
  }
});

it('首页读取失败不阻止输入，重开后可搜索首屏外等价的 Unicode 标签', async () => {
  const item = batchRecord('retry');
  mockHistoryItems.mockRejectedValueOnce(new Error('read failed'));
  const screen = await render(<MetadataEditor records={[item]} close={jest.fn()} />);
  try {
    await fireEvent.press(screen.getByRole('button', { name: 'history.editTags' }));
    expect(screen.getByText('history.loadFailed')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByLabelText('history.searchOrAddTag'), 'draft');
    await fireEvent.press(screen.getByText('common.add'));
    expect(screen.getByLabelText('移除标签 draft')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('history.editTags'));
    mockHistoryItems.mockResolvedValueOnce([
      ...Array.from({ length: 70 }, (_, i) => ({ ...batchRecord(String(i)), tags: [String(i)] })),
      { ...item, tags: ['café'] },
    ]);
    await fireEvent.press(screen.getByRole('button', { name: 'history.editTags' }));
    await fireEvent.changeText(
      screen.getByLabelText('history.searchOrAddTag'),
      'café'.normalize('NFD')
    );
    expect(screen.getByRole('button', { name: 'café' })).toBeOnTheScreen();
  } finally {
    await screen.unmount();
  }
});

it('搜索中清除全部也会移除被筛掉的已选标签，退出详情才保存空列表', async () => {
  const item = { ...batchRecord('clear'), tags: ['alpha', 'beta'] };
  const get = jest.spyOn(historyService, 'getItem').mockResolvedValue(item);
  const save = jest.spyOn(historyService, 'updateMetadata').mockResolvedValue(true);
  const screen = await render(
    <MetadataEditor records={[item]} tags={item.tags} close={jest.fn()} />
  );
  try {
    await fireEvent.press(screen.getByRole('button', { name: 'history.editTags' }));
    await fireEvent.changeText(screen.getByPlaceholderText('history.searchOrAddTag'), 'alp');
    const clear = screen.getByRole('button', { name: 'history.clearSelectedTags' });
    await fireEvent.press(clear);
    expect(clear).toBeDisabled();
    expect(screen.getByDisplayValue('alp')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'alpha', selected: false })).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('history.editTags'));
    expect(save).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('history.details'));
    expect(save).toHaveBeenCalledWith('clear', { tags: [] });
  } finally {
    await screen.unmount();
    get.mockRestore();
    save.mockRestore();
  }
});

it('详情添加只修剪首尾空白，保留标签内的空格与中英文逗号，回车确认同名标签不重复', async () => {
  const item = batchRecord('single');
  const get = jest.spyOn(historyService, 'getItem').mockResolvedValue(item);
  const save = jest.spyOn(historyService, 'updateMetadata').mockResolvedValue(true);
  const screen = await render(<MetadataEditor records={[item]} tags={[]} close={jest.fn()} />);
  try {
    await fireEvent.press(screen.getByRole('button', { name: 'history.editTags' }));
    const field = screen.getByLabelText('history.searchOrAddTag');
    const name = '工作，旅行,  café';
    await fireEvent.changeText(field, '\u200B');
    expect(screen.getByRole('button', { name: 'common.add' })).toBeDisabled();
    await fireEvent.changeText(field, '  ' + name + '\u200B　');
    await fireEvent.press(screen.getByText('common.add'));
    expect(screen.getByLabelText('移除标签 ' + name)).toBeOnTheScreen();
    await fireEvent.changeText(field, name);
    await fireEvent(field, 'submitEditing', { nativeEvent: { text: name.normalize('NFD') } });
    expect(field.props.value).toBe('');
    expect(screen.getAllByLabelText('移除标签 ' + name)).toHaveLength(1);
    await fireEvent.press(screen.getByText('history.editTags'));
    await fireEvent.press(screen.getByTestId('closeSheet'));
    expect(save).toHaveBeenCalledWith('single', { tags: ['old', name] });
  } finally {
    await screen.unmount();
    get.mockRestore();
    save.mockRestore();
  }
});

it('详情粘贴无法保存的控制字符时保留原文供修正', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const screen = await render(
    <MetadataEditor records={[batchRecord('paste')]} tags={[]} close={jest.fn()} />
  );
  try {
    await fireEvent.press(screen.getByRole('button', { name: 'history.editTags' }));
    const input = screen.getByLabelText('history.searchOrAddTag');
    await fireEvent.changeText(input, 'one\ttwo');
    await fireEvent.press(screen.getByText('common.add'));
    expect(alert).toHaveBeenCalledWith('history.editTags', 'history.invalidTag');
    expect(input.props.value).toBe('one\ttwo');
    await fireEvent.changeText(input, 'one two');
    await fireEvent.press(screen.getByText('common.add'));
    expect(screen.getByLabelText('移除标签 one two')).toBeOnTheScreen();
  } finally {
    await screen.unmount();
    alert.mockRestore();
  }
});

it('批量编辑标签时即时分隔、确认、去重与移除', async () => {
  const item = createHistoryItem({
    type: 'Text',
    text: 'example',
    profileHash: 'tokens',
    hasData: false,
    timestamp: 1,
    tags: ['old tag'],
  });
  const edit = jest.spyOn(historyService, 'editTags').mockResolvedValue(true);
  const screen = await render(
    <MetadataEditor records={[item]} tags={['old tag', 'other']} close={jest.fn()} batch />
  );
  try {
    const field = screen.getByLabelText('history.tags');
    await fireEvent.changeText(field, '工作，旅行,  工作\u3000x\u00a0\t\ny');
    expect(screen.getByDisplayValue('y')).toBeOnTheScreen();
    expect(screen.getAllByText('工作')).toHaveLength(1);
    await fireEvent(field, 'submitEditing');
    expect(screen.getByText('y')).toBeOnTheScreen();
    expect(field.props.value).toBe('');
    await fireEvent.press(screen.getByText('x'));
    expect(screen.getByText('x')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: '移除标签 x' }));
    await fireEvent.changeText(field, '末尾');
    await fireEvent.press(screen.getAllByText('history.append').at(-1)!);
    expect(edit).toHaveBeenCalledWith(['tokens'], ['工作', '旅行', 'y', '末尾'].sort(), []);
  } finally {
    edit.mockRestore();
    await screen.unmount();
  }
});

function batchRecord(profileHash: string, starred = false) {
  return createHistoryItem({
    type: 'Text',
    text: 'example',
    profileHash,
    hasData: false,
    timestamp: 1,
    starred,
    tags: ['old'],
  });
}

it.each([true, false])(
  '多条记录提交标签前需要确认，取消后保留草稿，添加模式 %s',
  async (adding) => {
    const records = [batchRecord('a'), batchRecord('b')];
    const save = jest.spyOn(historyService, 'editTags').mockResolvedValue(true);
    const close = jest.fn();
    const action = adding ? 'history.append' : 'history.remove';
    const alert = jest
      .spyOn(Alert, 'alert')
      .mockImplementationOnce((_title, _message, buttons) => {
        buttons?.find((button) => button.style === 'cancel')?.onPress?.();
      })
      .mockImplementationOnce((_title, _message, buttons) => {
        buttons?.find((button) => button.text === action)?.onPress?.();
      });
    const screen = await render(<MetadataEditor records={records} tags={[]} close={close} batch />);
    try {
      if (adding) {
        await fireEvent.changeText(screen.getByLabelText('history.tags'), 'new');
      } else {
        await fireEvent.press(screen.getByText(action));
        await fireEvent.press(screen.getByText('old'));
      }
      const submit = () => fireEvent.press(screen.getAllByText(action).at(-1)!);
      await submit();
      expect(alert.mock.lastCall?.[1]).toBe(
        adding ? 'history.confirmAppendTags' : 'history.confirmRemoveTags'
      );
      expect(save).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      await submit();
      expect(alert).toHaveBeenCalledTimes(2);
      expect(save).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalledWith(['a', 'b'], adding ? ['new'] : [], adding ? [] : ['old']);
      expect(close).toHaveBeenCalledWith(true);
    } finally {
      await screen.unmount();
      save.mockRestore();
      alert.mockRestore();
    }
  }
);

it('批量移除可选超过 32 个标签，分别校验每条记录的结果', async () => {
  const labels = Array.from({ length: 33 }, (_, index) => 'tag-' + index);
  const records = [
    { ...batchRecord('a'), tags: labels.slice(0, 17) },
    { ...batchRecord('b'), tags: [...labels.slice(17), 'keep'] },
  ];
  const save = jest.spyOn(historyService, 'editTags').mockResolvedValue(true);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
    buttons?.find((button) => button.text === 'history.remove')?.onPress?.();
  });
  const screen = await render(
    <MetadataEditor records={records} tags={[]} close={jest.fn()} batch />
  );
  try {
    await fireEvent.press(screen.getByText('history.remove'));
    for (const label of labels) {
      await fireEvent.press(screen.getByText(label));
    }
    await fireEvent.press(screen.getAllByText('history.remove').at(-1)!);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(['a', 'b'], [], labels);
  } finally {
    await screen.unmount();
    save.mockRestore();
    alert.mockRestore();
  }
});

it.each([
  { states: [false], action: 'history.starAll' },
  { states: [false, false], action: 'history.starAll' },
  { states: [true, true], action: 'history.unstarAll' },
  { states: [false, true], action: 'history.starAll' },
  { states: [false, true], action: 'history.unstarAll' },
])('切换收藏 $states 时仅多条记录需要确认 $action', async ({ states, action }) => {
  const records = states.map((starred, i) => batchRecord(i === 0 ? 'a' : 'b', starred));
  mockHistory.items = records;
  mockSettings.config.needsHistoryReorganize = false;
  const setStarred = jest.spyOn(historyService, 'setStarred').mockResolvedValue(true);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const screen = await render(page());
  try {
    await fireEvent.press(screen.getByLabelText('history.select'));
    records.forEach((record) => mockHistory.toggleSelection(record.profileHash));
    await screen.rerender(page());
    await fireEvent.press(screen.getByLabelText('history.starAction'));
    if (states.length > 1) {
      expect(setStarred).not.toHaveBeenCalled();
      expect(alert).toHaveBeenCalledTimes(1);
      const buttons = alert.mock.lastCall?.[2];
      expect(buttons).toContainEqual(expect.objectContaining({ style: 'cancel' }));
      const confirm = buttons?.find((button) => button.text === action);
      await act(async () => confirm?.onPress?.());
    } else {
      expect(alert).not.toHaveBeenCalled();
    }
    expect(setStarred).toHaveBeenCalledTimes(1);
    expect(setStarred).toHaveBeenCalledWith(
      records.map((record) => record.profileHash),
      action === 'history.starAll'
    );
  } finally {
    await screen.unmount();
    mockHistory.clearSelection();
    mockHistory.items = [];
    setStarred.mockRestore();
    alert.mockRestore();
  }
});

it('搜索时长按调整固定标签不会误选，清空搜索后保留多选和其他固定项', async () => {
  const key = '@syncclipboard:history:pinned_tags';
  jest
    .mocked(AsyncStorage.getItem)
    .mockResolvedValueOnce(JSON.stringify(['资料', '工作', '会议资料', '隐藏']));
  jest.mocked(AsyncStorage.setItem).mockResolvedValue(undefined);
  const toggle = jest.fn();
  const tags = [
    '工作',
    '资料',
    '项目资料',
    '会议资料',
    ...Array.from({ length: 200 }, (_, index) => '额外' + index),
  ];
  const screen = await render(
    <TagFilter
      tags={tags}
      selected={['资料']}
      toggle={toggle}
      untagged={false}
      toggleUntagged={jest.fn()}
      clear={jest.fn()}
      count={3}
      close={jest.fn()}
    />
  );
  try {
    const search = screen.getByLabelText('history.tagSearch');
    const list = screen.getByTestId('SheetList');
    expect(hostNodes(screen, 'MenuView').length).toBeLessThan(tags.length);
    await fireEvent.changeText(search, '资料');
    expect(screen.getByTestId('SheetList')).toBe(list);
    expect(screen.queryByText('history.pinnedTags')).toBeNull();
    const [fixed, , other] = hostNodes(screen, 'MenuView');
    await act(async () => fixed.props.onPressAction({ nativeEvent: { event: 'later' } }));
    expect(AsyncStorage.setItem).toHaveBeenLastCalledWith(
      key,
      JSON.stringify(['会议资料', '工作', '资料', '隐藏'])
    );
    expect(other.props.shouldOpenOnLongPress).toBe(true);
    await act(async () => other.props.onOpenMenu());
    await fireEvent.press(screen.getByRole('button', { name: '项目资料' }));
    expect(toggle).not.toHaveBeenCalled();
    await act(async () => other.props.onCloseMenu());
    await fireEvent.press(screen.getByRole('button', { name: '项目资料' }));
    expect(toggle).toHaveBeenCalledWith('项目资料');
    toggle.mockClear();
    await act(async () => other.props.onPressAction({ nativeEvent: { event: 'pin' } }));
    expect(AsyncStorage.setItem).toHaveBeenLastCalledWith(
      key,
      JSON.stringify(['会议资料', '工作', '资料', '隐藏', '项目资料'])
    );
    await act(async () => fixed.props.onPressAction({ nativeEvent: { event: 'unpin' } }));
    expect(AsyncStorage.setItem).toHaveBeenLastCalledWith(
      key,
      JSON.stringify(['会议资料', '工作', '隐藏', '项目资料'])
    );
    await fireEvent.press(screen.getByLabelText('common.clearSearch'));
    expect(screen.getByText('history.pinnedTags')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: '资料', selected: true })).toBeOnTheScreen();
    expect(toggle).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
    jest.mocked(AsyncStorage.setItem).mockReset();
  }
});

function pressDockAction(screen: RenderResult, action: string) {
  const menu = screen.getByLabelText('common.moreOptions').props;
  menu.onOpenMenu();
  menu.onPressAction({ nativeEvent: { event: action } });
  menu.onCloseMenu();
}

async function selectFromDock(screen: RenderResult, action = 'select') {
  await act(async () => pressDockAction(screen, action));
}

it('Android 批量添加标签时保留连续输入的字符，立即保存也会拆分末尾的标签', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  jest.useFakeTimers();
  const command = jest.spyOn(UIManager, 'dispatchViewManagerCommand').mockImplementation(() => {});
  const item = createHistoryItem({
    type: 'Text',
    text: 'test',
    profileHash: 'fast',
    timestamp: 1,
    hasData: false,
  });
  const save = jest.spyOn(historyService, 'editTags').mockResolvedValue(true);
  const screen = await render(
    <MetadataEditor records={[item]} tags={[]} close={jest.fn()} batch />
  );
  try {
    const field = screen.getByLabelText('history.tags');
    async function type(text: string, eventCount: number) {
      await fireEvent(field, 'change', { nativeEvent: { target: 12, text, eventCount } });
      await fireEvent.changeText(field, text);
    }
    await type('alpha,b', 7);
    await type('alpha,beta,gamma', 16);
    expect(field.props.value).toBeUndefined();
    expect(command).not.toHaveBeenCalled();
    await act(async () => {
      jest.advanceTimersByTime(150);
    });
    expect(command).toHaveBeenLastCalledWith(12, 'setTextAndSelection', [16, 'gamma', 5, 5]);
    await type('gamma1', 17);
    expect(command).toHaveBeenCalledTimes(1);
    await type('gamma1，delta omega', 30);
    expect(command).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getAllByText('history.append').at(-1)!);
    expect(save).toHaveBeenCalledWith(['fast'], ['alpha', 'beta', 'delta', 'gamma1', 'omega'], []);
  } finally {
    await screen.unmount();
    save.mockRestore();
    command.mockRestore();
    jest.useRealTimers();
    platform.restore();
  }
});

it('文字记录详情支持独立滚动长正文并编辑标题和标签', async () => {
  const item = createHistoryItem({
    type: 'Text',
    profileHash: 'note',
    text: 'sample note\n'.repeat(50).trim(),
    timestamp: 1,
    hasData: false,
  });
  mockHistory.items = [item];
  mockSettings.config.needsHistoryReorganize = false;
  const screen = await render(page());
  try {
    const scene = hostNode(screen, 'CategoryPager').props.renderScene({
      route: { key: 'all' },
      active: true,
    });
    const row = scene.props.children.props.renderItem({ item }).props;
    await act(async () => row.onPress(item));
    expect(screen.getByText('history.details')).toBeOnTheScreen();
    const [preview, fields] = hostNodes(screen, 'SheetScroll');
    expect(preview.props.style.maxHeight).toBeGreaterThan(0);
    expect(preview.props.nestedScrollEnabled).toBe(true);
    expect(preview.props.children.props.children).toBe(item.text);
    expect(preview.props.children.props.selectable).toBe(true);
    expect(fields).toBeDefined();
    expect(screen.getByPlaceholderText('history.title')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'history.editTags' })).toBeOnTheScreen();
  } finally {
    await screen.unmount();
    mockHistory.items = [];
  }
});

it('详情操作等待编辑保存，失败后可改选收藏且不会误分享', async () => {
  const item = createHistoryItem({
    type: 'Text',
    text: '参考 https://example.org',
    profileHash: 'link',
    timestamp: 1,
    hasData: false,
  });
  mockHistory.items = [item];
  mockSettings.config.needsHistoryReorganize = false;
  const get = jest.spyOn(historyService, 'getItem').mockResolvedValue(item);
  const save = jest
    .spyOn(historyService, 'updateMetadata')
    .mockRejectedValueOnce(new Error('保存失败'))
    .mockResolvedValue(true);
  const favorite = jest.spyOn(historyService, 'setStarred').mockResolvedValue(true);
  const share = jest
    .spyOn(Share, 'share')
    .mockResolvedValue({ action: Share.dismissedAction, activityType: undefined });
  const screen = await render(page());
  try {
    const scene = hostNode(screen, 'CategoryPager').props.renderScene({
      route: { key: 'all' },
      active: true,
    });
    const row = scene.props.children.props.renderItem({ item }).props;
    await act(async () => row.onPress(item));
    await fireEvent.changeText(screen.getByPlaceholderText('history.title'), '参考资料');
    await fireEvent.press(screen.getByRole('button', { name: 'history.editTags' }));
    await fireEvent.changeText(screen.getByPlaceholderText('history.searchOrAddTag'), '文档');
    await fireEvent.press(screen.getByText('common.add'));
    await fireEvent.press(screen.getByText('history.editTags'));
    expect(save).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText('clipboard.share'));
    expect(screen.getByText('保存失败')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('history.tabStarred'));
    expect(save).toHaveBeenLastCalledWith('link', { title: '参考资料', tags: ['文档'] });
    expect(favorite).toHaveBeenCalledWith(['link'], true);
    expect(share).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
    mockHistory.items = [];
    get.mockRestore();
    save.mockRestore();
    favorite.mockRestore();
    share.mockRestore();
  }
});

it.each(['Image', 'File', 'Group'] as const)(
  '未下载的 %s 详情按同步后的状态取消收藏',
  async (type) => {
    const item = createHistoryItem({
      type,
      text: 'attachment',
      hasData: true,
      profileHash: 'remote',
      syncStatus: HistorySyncStatus.Synced,
      timestamp: 1,
    });
    const favorite = jest.spyOn(historyService, 'setStarred').mockResolvedValue(true);
    const screen = await render(
      <MetadataEditor records={[item]} handlers={{ onShare: jest.fn() }} close={jest.fn()} />
    );
    try {
      expect(
        screen.getByRole('button', { name: 'history.tabStarred', selected: false })
      ).toBeOnTheScreen();
      await act(async () => mockNotify([{ ...item, starred: true }], 'update'));
      await fireEvent.press(
        screen.getByRole('button', { name: 'history.tabStarred', selected: true })
      );
      expect(favorite).toHaveBeenCalledWith(['remote'], false);
    } finally {
      await screen.unmount();
      favorite.mockRestore();
    }
  }
);

it('额外筛选栏的标签各自清除，分隔点不清除，右侧关闭按钮才清除整栏', async () => {
  const patch = jest.fn();
  const screen = await render(
    <HistoryDock
      enterSelection={jest.fn()}
      imageLayout={{ grid: true, toggle: jest.fn() }}
      routes={[{ key: 'all', title: 'all' }]}
      index={0}
      counts={[1]}
      select={jest.fn()}
      filter={{ ...blankFilter, tags: ['工作', '旅行'] }}
      patch={patch}
      search={false}
      toggleSearch={jest.fn()}
      closeSearch={jest.fn()}
      menu={[]}
      menuRef={{ current: null }}
      popup={jest.fn()}
      tags={jest.fn()}
      more={jest.fn()}
    />
  );
  await fireEvent.press(screen.getAllByText('·')[0]);
  expect(patch).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('工作'));
  expect(patch).toHaveBeenLastCalledWith({ tags: ['旅行'] });
  await fireEvent.press(screen.getByLabelText('history.clearFilters'));
  expect(patch).toHaveBeenLastCalledWith({ tags: [], untagged: false });
});

it('详情未修改时直接收起，写入失败时保留草稿并允许重试', async () => {
  const item = createHistoryItem({
    type: 'Text',
    text: 'body',
    profileHash: 'autosave',
    timestamp: 1,
    hasData: false,
  });
  const get = jest.spyOn(historyService, 'getItem').mockResolvedValue(item);
  const save = jest
    .spyOn(historyService, 'updateMetadata')
    .mockRejectedValueOnce(new Error('storage failed'))
    .mockResolvedValue(true);
  const close = jest.fn();
  const screen = await render(<MetadataEditor records={[item]} tags={[]} close={close} />);
  try {
    await fireEvent.press(screen.getByTestId('closeSheet'));
    expect(close).toHaveBeenCalledTimes(1);
    await screen.rerender(
      <MetadataEditor
        key="spaces"
        records={[{ ...item, title: 'prior' }]}
        tags={[]}
        close={close}
      />
    );
    await fireEvent.changeText(screen.getByPlaceholderText('history.title'), ' \uFEFF\u0085　');
    await fireEvent.press(screen.getByTestId('closeSheet'));
    expect(close).toHaveBeenCalledTimes(2);
    expect(get).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    close.mockClear();
    const legacy = { ...item, title: '\uFEFFprior' };
    await screen.rerender(
      <MetadataEditor key="untouched" records={[legacy]} tags={[]} close={close} />
    );
    await fireEvent.press(screen.getByTestId('closeSheet'));
    expect(save).not.toHaveBeenCalled();
    close.mockClear();
    await screen.rerender(<MetadataEditor key="second" records={[item]} tags={[]} close={close} />);
    await fireEvent.changeText(screen.getByPlaceholderText('history.title'), 'notes');
    await fireEvent.press(screen.getByTestId('closeSheet'));
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByText('storage failed')).toBeOnTheScreen();
    expect(screen.getByDisplayValue('notes')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('closeSheet'));
    expect(save).toHaveBeenLastCalledWith('autosave', { title: 'notes' });
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    await screen.unmount();
    get.mockRestore();
    save.mockRestore();
  }
});

it.each(['Text', 'File', 'Group', 'Image'] as const)(
  '长按 %s 可直接打开对应记录详情，不进入大图预览',
  async (type) => {
    const item = createHistoryItem({
      type,
      text: 'record',
      title: '测试标题',
      profileHash: 'target',
      timestamp: 1,
      hasData: type !== 'Text',
    });
    mockHistory.items = [{ ...item, profileHash: 'first', title: '另一条记录' }, item];
    mockSettings.config.needsHistoryReorganize = false;
    const screen = await render(page());
    try {
      const scene = hostNode(screen, 'CategoryPager').props.renderScene({
        route: { key: type === 'Image' ? 'Image' : 'all', imageOnly: type === 'Image' },
        active: true,
      });
      const row = scene.props.children.props.renderItem({ item }).props;
      const details = row.menuItems.find((action: { id: string }) => action.id === 'details');
      expect(details.label).toBe('history.openDetails');
      await act(async () => details.onPress());
      expect(screen.getByText('history.details')).toBeOnTheScreen();
      expect(screen.getByDisplayValue('测试标题')).toBeOnTheScreen();
      expect(hostNodes(screen, 'ImagePreview')).toHaveLength(0);
    } finally {
      await screen.unmount();
      mockHistory.items = [];
    }
  }
);

it('长按菜单的选择进入多选并只勾选长按的记录', async () => {
  const item = createHistoryItem({
    type: 'Text',
    text: 'hello',
    profileHash: 'A',
    timestamp: 1,
    hasData: false,
  });
  mockHistory.items = [item, { ...item, profileHash: 'B' }];
  mockSettings.config.needsHistoryReorganize = false;
  const screen = await render(page());
  const row = () => {
    const pager = hostNode(screen, 'CategoryPager').props;
    const scene = pager.renderScene({ route: { key: 'all' }, active: true });
    return scene.props.children.props.renderItem({ item }).props;
  };
  try {
    const select = row().menuItems.find((action: { id: string }) => action.id === 'select');
    await act(async () => select.onPress());
    expect(row().isMultiSelectMode).toBe(true);
    expect(row().isSelected).toBe(true);
    expect(mockHistory.selectedIds.size).toBe(1);
    expect(row().menuItems).toEqual([]);
  } finally {
    await screen.unmount();
    mockHistory.clearSelection();
    mockHistory.items = [];
  }
});

const transferConfig = {
  servers: [{ type: 'syncclipboard' as const, id: 'a', url: 'https://a' }],
  activeServerIndex: 0,
  enableHistorySync: true,
};

it('附件详情核对本地文件，跟踪下载进度与完成事件，保留正在编辑的标题', async () => {
  const item = createHistoryItem({
    type: 'File',
    text: 'report.pdf',
    hasData: true,
    size: 2048,
    profileHash: 'attachment',
    syncStatus: HistorySyncStatus.Synced,
    fileUri: 'file:///missing',
    timestamp: 1,
  });
  const get = jest
    .spyOn(historyService, 'getItem')
    .mockResolvedValue({ ...item, fileUri: 'file:///local' });
  const handlers = { onShare: jest.fn(), onSave: jest.fn() };
  const page = (batch = false) => (
    <MetadataEditor
      key={String(batch)}
      records={[item]}
      handlers={handlers}
      tags={[]}
      close={jest.fn()}
      batch={batch}
    />
  );
  const screen = await render(page());
  try {
    expect(screen.getByText('history.attachment · 2.0 KB')).toBeOnTheScreen();
    expect(screen.queryByLabelText('clipboard.save')).toBeNull();
    expect(screen.getByText('history.syncStatusNotDownloaded')).toBeOnTheScreen();
    expect(screen.queryByLabelText('clipboard.download')).toBeNull();
    mockSettings.config = transferConfig;
    await screen.rerender(page());
    expect(
      screen.getByText('history.syncStatusSynced · history.syncStatusNotDownloaded')
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('clipboard.download'));
    expect(mockSync.enqueueTransfer).toHaveBeenCalledWith('download', item);
    const title = screen.getByPlaceholderText('history.title');
    await fireEvent.changeText(title, 'draft');
    const task = {
      profileId: 'File-ATTACHMENT',
      type: 'download',
      status: 'pending',
      progress: 42,
      bytesTransferred: 860,
    };
    await act(async () => mockTaskChanged(task));
    expect(screen.getByText('transfer.statusPending')).toBeOnTheScreen();
    task.status = 'running';
    await act(async () => mockTaskChanged(task));
    expect(screen.getByText('42%')).toBeOnTheScreen();
    expect(screen.queryByLabelText('clipboard.download')).toBeNull();
    await fireEvent.press(screen.getByLabelText('history.cancelDownload'));
    expect(mockQueue.cancelTask).toHaveBeenCalledWith('File-attachment', 'download');
    await act(async () => mockTaskChanged({ ...task, status: 'completed' }));
    await act(async () =>
      mockNotify(
        [item, { ...item, fileUri: 'file:///local' }, { ...item, profileHash: 'other' }],
        'update'
      )
    );
    expect(screen.getByText('history.syncStatusSynced')).toBeOnTheScreen();
    expect(screen.queryByText(/history.syncStatusNotDownloaded/)).toBeNull();
    expect(screen.getByPlaceholderText('history.title')).toBe(title);
    await fireEvent.changeText(title, '');
    await fireEvent.press(screen.getByLabelText('clipboard.save'));
    expect(handlers.onSave).toHaveBeenCalledWith(
      expect.objectContaining({ fileUri: 'file:///local' })
    );
    await screen.rerender(page(true));
    expect(screen.queryByText('history.syncStatusSynced')).toBeNull();
  } finally {
    await screen.unmount();
    get.mockRestore();
  }
});

it('详情退场后重新核对记录，打开完整网址并阻止分享已删除的内容', async () => {
  const item = createHistoryItem({
    type: 'Text',
    text: '参考 https://example.org/doc...',
    hasData: true,
    fileUri: 'file:///local',
    profileHash: 'url',
    timestamp: 1,
  });
  const get = jest
    .spyOn(historyService, 'getItem')
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce(null);
  const handlers = { onShare: jest.fn(), onOpenLink: jest.fn() };
  const detail = (key: number) => (
    <MetadataEditor key={key} records={[item]} tags={[]} handlers={handlers} close={jest.fn()} />
  );
  const screen = await render(detail(1));
  try {
    jest
      .mocked(localClipboard.readTextFromFileUri)
      .mockResolvedValueOnce('参考 https://example.org/docs/intro 更多内容');
    await fireEvent.press(screen.getByLabelText('clipboard.openLink'));
    expect(handlers.onOpenLink).toHaveBeenCalledWith('https://example.org/docs/intro');
    await screen.rerender(detail(2));
    await fireEvent.press(screen.getByLabelText('clipboard.share'));
    expect(handlers.onShare).not.toHaveBeenCalled();
    expect(useMessageStore.getState().message?.text).toBe('history.changed');
  } finally {
    await screen.unmount();
    get.mockRestore();
    useMessageStore.getState().clearMessage();
  }
});

it.each(['delete', 'clear'] as const)(
  '详情收到 %s 后不能继续操作已被清理的附件',
  async (action) => {
    const item = createHistoryItem({
      type: 'Image',
      text: 'photo.png',
      hasData: true,
      fileUri: 'file:///local',
      profileHash: 'photo',
      timestamp: 1,
    });
    const screen = await render(
      <MetadataEditor
        records={[item]}
        tags={[]}
        handlers={{ onShare: jest.fn() }}
        close={jest.fn()}
      />
    );
    try {
      await act(async () => mockNotify([{ ...item, profileHash: 'other' }], 'delete'));
      expect(screen.getByLabelText('clipboard.share')).toBeOnTheScreen();
      await act(async () => mockNotify(action === 'clear' ? [] : [item], action));
      expect(screen.queryByLabelText('clipboard.share')).toBeNull();
      expect(screen.getByText('history.changed')).toBeOnTheScreen();
    } finally {
      await screen.unmount();
    }
  }
);

it('文本详情显示完整字符数，长文本缺少长度时按预览计数', async () => {
  const item = createHistoryItem({
    type: 'Text',
    text: '预览😊',
    profileHash: 'long-text',
    timestamp: 1,
    hasData: true,
    size: 2000,
  });
  const screen = await render(<MetadataEditor records={[item]} tags={[]} close={jest.fn()} />);
  try {
    expect(screen.getByText('2000 个字符')).toBeOnTheScreen();
    await act(async () => mockNotify([{ ...item, size: undefined }], 'update'));
    expect(screen.getByText('3 个字符')).toBeOnTheScreen();
  } finally {
    await screen.unmount();
  }
});

it('仅本地文字可从详情上传，禁用同步、已同步或待同步时隐藏上传', async () => {
  const item = createHistoryItem({
    type: 'Text',
    text: 'body',
    profileHash: 'a',
    timestamp: 1,
    hasData: false,
  });
  const page = () => <MetadataEditor records={[item]} tags={[]} close={jest.fn()} />;
  const screen = await render(page());
  try {
    expect(screen.getByText('4 个字符')).toBeOnTheScreen();
    expect(screen.queryByText('history.syncStatusLocalOnly')).toBeNull();
    expect(screen.queryByLabelText('clipboard.upload')).toBeNull();
    mockSettings.config = transferConfig;
    await screen.rerender(page());
    expect(screen.getByText('history.syncStatusLocalOnly')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('clipboard.upload'));
    expect(mockSync.enqueueTransfer).toHaveBeenCalledWith('upload', item);
    for (const syncStatus of [HistorySyncStatus.Synced, HistorySyncStatus.NeedSync]) {
      await act(async () => mockNotify([{ ...item, syncStatus }], 'update'));
      expect(screen.queryByLabelText('clipboard.upload')).toBeNull();
    }
  } finally {
    await screen.unmount();
  }
});

it('控制栏在图片分类切换列表和网格，其他分类在相同位置切换多选模式', async () => {
  mockSettings.config.needsHistoryReorganize = false;
  mockHistory.items = [{ type: 'Image', profileHash: 'image' }];
  const screen = await render(page());
  try {
    const pager = () => hostNode(screen, 'CategoryPager').props;
    const layout = () =>
      pager().renderScene({ route: { key: 'Image', imageOnly: true }, active: true }).props.children
        .props.imageLayout;
    const index = pager().navigationState.routes.findIndex(
      (route: { key: string }) => route.key === 'Image'
    );
    const selection = () => screen.getByLabelText('history.select');
    await fireEvent.press(selection());
    expect(selection()).toBeSelected();
    expect(screen.getByLabelText('common.selectAll')).toBeOnTheScreen();
    expect(mockHistory.selectedIds.size).toBe(0);
    await act(async () => pager().onIndexChange(index));
    expect(layout()).toBe('grid');
    await fireEvent.press(screen.getByLabelText('history.list'));
    expect(layout()).toBe('list');
    const scene = pager().renderScene({ route: { key: 'Image', imageOnly: true }, active: true });
    expect(
      scene.props.children.props.renderItem({ item: mockHistory.items[0] }).props.imageLayout
    ).toBe('list');
    await fireEvent.press(screen.getByLabelText('history.grid'));
    expect(layout()).toBe('grid');
    await act(async () => pager().onIndexChange(0));
    expect(selection()).toBeSelected();
    await fireEvent.press(selection());
    expect(selection()).not.toBeSelected();
    expect(screen.queryByLabelText('common.selectAll')).toBeNull();
  } finally {
    await screen.unmount();
    mockHistory.items = [];
  }
});

describe('历史页自定义分类', () => {
  beforeEach(() => {
    mockSettings.config.needsHistoryReorganize = false;
  });

  afterEach(() => {
    mockHistory.items = [];
    jest.mocked(AsyncStorage.getItem).mockReset();
    jest.mocked(AsyncStorage.setItem).mockReset();
  });

  it('读取失败时提示错误并禁止编辑，重复点击不会重读或覆盖配置', async () => {
    const key = '@syncclipboard:history:categories';
    const read = jest.mocked(AsyncStorage.getItem).mockImplementation(async (name) => {
      if (name === key) {
        throw new Error('storage unavailable');
      }
      return null;
    });
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const screen = await render(page());
    try {
      await selectFromDock(screen, 'categories');
      expect(useMessageStore.getState().message?.text).toBe('history.categoryLoadFailed');
      await selectFromDock(screen, 'categories');
      expect(screen.queryByText('common.save')).toBeNull();
      expect(read.mock.calls.filter(([name]) => name === key)).toHaveLength(1);
      expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
      useMessageStore.getState().clearMessage();
      log.mockRestore();
    }
  });

  it('读取完成不会弹出迟到的面板，与内置分类同名的标签仍能区分', async () => {
    let finish!: (value: string) => void;
    const pending = new Promise<string>((resolve) => {
      finish = resolve;
    });
    jest
      .mocked(AsyncStorage.getItem)
      .mockImplementation(async (key) =>
        key === '@syncclipboard:history:categories' ? pending : null
      );
    const screen = await render(page());
    try {
      expect(screen.getByLabelText('common.loading')).toBeOnTheScreen();
      expect(hostNodes(screen, 'CategoryPager')).toHaveLength(0);
      await act(async () => finish(JSON.stringify([{ base: 'all', tag: 'history.tabImage' }])));
      expect(screen.queryByText('common.save')).toBeNull();
      await selectFromDock(screen, 'categories');
      expect(screen.getAllByRole('checkbox', { name: 'history.tabImage' })).toHaveLength(2);
    } finally {
      await screen.unmount();
      useMessageStore.getState().clearMessage();
    }
  });

  it('迁移时跳过无效旧条目，同一标签只收录一次且各分类保留独立 ID', async () => {
    const legacy = [
      { base: 'all', tag: '' },
      { base: 'unknown' },
      { id: 'all:a', base: 'all', tag: 'old' },
      { id: 'all:b', base: 'all', tag: 'old', name: 'Work' },
    ];
    jest
      .mocked(AsyncStorage.getItem)
      .mockImplementation(async (key) =>
        key === '@syncclipboard:history:categories' ? JSON.stringify(legacy) : null
      );
    mockHistory.items = [{ ...batchRecord('tagged'), tags: ['old', 'old'] } as HistoryItem];
    const screen = await render(page());
    const pager = hostNode(screen, 'CategoryPager').props;
    const routes = pager.navigationState.routes.slice(5);
    expect(routes.map((r: { key: string }) => r.key)).toEqual(['all:a', 'all:b']);
    for (const route of routes) {
      expect(pager.renderScene({ route, active: true }).props.children.props.data).toEqual(
        mockHistory.items
      );
    }
    await screen.unmount();
  });

  it('与内置分类同名的两个自定义分类按 ID 独立筛选、改名和删除', async () => {
    const saved = [
      { id: 'Text:first', base: 'Text', tag: 'home', name: 'history.tabImage' },
      { id: 'all:second', base: 'all', tag: 'old', name: 'history.tabImage' },
    ];
    jest
      .mocked(AsyncStorage.getItem)
      .mockImplementation(async (key) =>
        key === '@syncclipboard:history:categories' ? JSON.stringify(saved) : null
      );
    mockHistory.items = [batchRecord('a')];
    const screen = await render(page());
    const pager = () => hostNode(screen, 'CategoryPager').props;
    const current = () => {
      const { routes, index } = pager().navigationState;
      return routes[index];
    };
    await act(async () => pager().onIndexChange(6));
    expect(current().key).toBe('all:second');
    expect(
      pager().renderScene({ route: current(), active: true }).props.children.props.data
    ).toEqual(mockHistory.items);
    await selectFromDock(screen, 'categories');
    await fireEvent.press(screen.getAllByLabelText('history.editCategoryNamed')[1]);
    await fireEvent.changeText(screen.getByLabelText('history.categoryName'), ' Projects ');
    await fireEvent.press(screen.getByText('common.save'));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      await fireEvent.press(screen.getAllByLabelText('history.deleteCategory')[0]);
      expect(screen.getAllByLabelText('history.deleteCategory')).toHaveLength(2);
      expect(alert.mock.lastCall?.[2]?.map((button) => button.style)).toEqual([
        'cancel',
        'destructive',
      ]);
      await act(async () => {
        alert.mock.lastCall?.[2]?.[1].onPress?.();
      });
    } finally {
      alert.mockRestore();
    }
    expect(current()).toMatchObject({ key: 'all:second', title: 'Projects' });
    expect(pager().navigationState.routes.map((route: { key: string }) => route.key)).not.toContain(
      'Text:first'
    );
    await screen.unmount();
  });

  async function toggleCategoryTag(screen: RenderResult, name: string) {
    await fireEvent.press(screen.getByRole('button', { name: 'history.editTags' }));
    await fireEvent.press(screen.getByRole('button', { name }));
    await fireEvent.press(screen.getByTestId('closeSheet'));
  }

  it('分类共用标签抽屉，搜索不影响自动名称，新增、清空和关闭不修改原记录', async () => {
    const record = batchRecord('tags');
    mockHistory.items = [record];
    const screen = await render(page());
    try {
      await selectFromDock(screen, 'categories');
      await fireEvent.press(screen.getByText('history.addCategory'));
      await fireEvent.press(screen.getByText('history.tabLink'));
      const edit = () => fireEvent.press(screen.getByRole('button', { name: 'history.editTags' }));
      const close = () => fireEvent.press(screen.getByTestId('closeSheet'));
      await edit();
      const search = () => screen.getByPlaceholderText('history.searchOrAddTag');
      await fireEvent.changeText(search(), 'ol');
      await fireEvent.press(screen.getByRole('button', { name: 'old' }));
      expect(search().props.value).toBe('ol');
      await close();
      expect(screen.getByPlaceholderText('history.tabLink·old')).toBeOnTheScreen();
      await edit();
      expect(search().props.value).toBe('');
      await fireEvent.press(screen.getByText('history.clearSelectedTags'));
      await fireEvent.changeText(search(), '新 标签');
      await fireEvent.press(screen.getByText('common.add'));
      await fireEvent.changeText(search(), '未确认');
      await close();
      expect(screen.getByPlaceholderText('history.tabLink·新 标签')).toBeOnTheScreen();
      expect(AsyncStorage.setItem).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByText('common.save'));
      const saved = jest.mocked(AsyncStorage.setItem).mock.calls.at(-1)![1];
      expect(JSON.parse(saved).at(-1).rules.tags).toEqual(['新 标签']);
      expect(record.tags).toEqual(['old']);
    } finally {
      await screen.unmount();
    }
  });

  it('隐藏图片分类不影响标签组合和网格，重启后仍按标签筛选', async () => {
    const image = { ...batchRecord('a'), type: 'Image' };
    mockHistory.items = [image, batchRecord('b'), { ...image, profileHash: 'c', tags: [] }];
    const screen = await render(page());
    await selectFromDock(screen, 'categories');
    await fireEvent.press(screen.getByRole('checkbox', { name: 'history.tabImage' }));
    await fireEvent.press(screen.getByText('history.addCategory'));
    await toggleCategoryTag(screen, 'old');
    const anyType = () => screen.getByRole('checkbox', { name: 'history.categoryAnyType' });
    expect(anyType()).toBeChecked();
    await fireEvent.press(screen.getByText('history.tabImage'));
    expect(anyType()).not.toBeChecked();
    await fireEvent.press(screen.getByText('history.tabImage'));
    expect(anyType()).toBeChecked();
    await fireEvent.press(screen.getByText('history.tabLink'));
    await fireEvent.press(screen.getByText('history.tabImage'));
    await fireEvent.press(anyType());
    expect(screen.getByPlaceholderText('old')).toBeOnTheScreen();
    expect(screen.queryByText('history.categoryJoin')).toBeNull();
    await fireEvent.press(screen.getByText('common.save'));
    await fireEvent.press(screen.getByText('history.addCategory'));
    await fireEvent.press(screen.getByText('history.tabImage'));
    await toggleCategoryTag(screen, 'old');
    await fireEvent.press(screen.getByText('common.save'));
    const [key, value] = jest.mocked(AsyncStorage.setItem).mock.calls.at(-1)!;
    const before = hostNode(screen, 'CategoryPager').props.navigationState.routes.at(-1).key;
    await screen.unmount();
    jest
      .mocked(AsyncStorage.getItem)
      .mockImplementation(async (name) => (name === key ? value : null));
    const restored = await render(page());
    const pager = () => hostNode(restored, 'CategoryPager').props;
    const routes = pager().navigationState.routes;
    expect(routes.at(-1).key).toBe(before);
    expect(routes).not.toContainEqual(expect.objectContaining({ key: 'Image' }));
    const scene = (index: number) =>
      pager().renderScene({ route: routes[index], active: true }).props.children.props;
    expect(scene(routes.length - 2).data).toEqual([image, mockHistory.items[1]]);
    await act(async () => pager().onIndexChange(routes.length - 1));
    expect(scene(routes.length - 1).data).toEqual([image]);
    expect(scene(routes.length - 1).imageLayout).toBe('grid');
    expect(restored.getByLabelText('history.list')).toBeOnTheScreen();
    await restored.unmount();
  });

  it('文本分类包含链接，合选文本和链接时按原顺序各显示一次', async () => {
    const saved = [
      { id: 'custom:text', rules: { types: ['Text'], tags: ['old'] } },
      { id: 'custom:both', rules: { types: ['Text', 'Link'], tags: [] } },
    ];
    jest
      .mocked(AsyncStorage.getItem)
      .mockImplementation(async (key) =>
        key === '@syncclipboard:history:categories' ? JSON.stringify(saved) : null
      );
    const link = { ...batchRecord('a'), text: 'https://example.org' };
    const text = { ...batchRecord('b'), tags: [] };
    mockHistory.items = [link, text];
    const screen = await render(page());
    const pager = hostNode(screen, 'CategoryPager').props;
    const [tagged, both] = pager.navigationState.routes.slice(-2);
    expect(pager.renderScene({ route: tagged, active: true }).props.children.props.data).toEqual([
      link,
    ]);
    expect(pager.renderScene({ route: both, active: true }).props.children.props.data).toEqual([
      link,
      text,
    ]);
    await screen.unmount();
  });

  it('类型先取并集，标签再求交集，切换两组关系时保留名称、顺序和 ID', async () => {
    const image = { ...batchRecord('a'), type: 'Image' };
    const link = { ...batchRecord('b'), text: 'https://example.org', tags: ['old', 'new'] };
    const other = { ...image, profileHash: 'c', tags: [] };
    const text = batchRecord('d');
    mockHistory.items = [image, link, other, text];
    const screen = await render(page());
    const pager = () => hostNode(screen, 'CategoryPager').props;
    const last = () => pager().navigationState.routes.at(-1);
    const result = () => pager().renderScene({ route: last(), active: true }).props.children.props;
    const press = (name: string) => fireEvent.press(screen.getByText(name));
    await selectFromDock(screen, 'categories');
    await press('history.addCategory');
    await press('history.tabImage');
    await press('history.tabLink');
    await toggleCategoryTag(screen, 'old');
    const generated = 'history.tabImage·history.tabLink·old';
    expect(screen.getByPlaceholderText(generated)).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByLabelText('history.categoryName'), 'Work');
    await toggleCategoryTag(screen, 'new');
    await press('common.save');
    expect(last().title).toBe('Work');
    const key = last().key;
    expect(result().data).toEqual([link]);
    expect(result().imageLayout).toBeUndefined();
    await fireEvent.press(screen.getByLabelText('history.editCategoryNamed'));
    await press('history.anyCategoryTag');
    await press('common.save');
    expect(result().data).toEqual([image, link]);
    await fireEvent.press(screen.getByLabelText('history.editCategoryNamed'));
    await fireEvent.changeText(screen.getByLabelText('history.categoryName'), '');
    await toggleCategoryTag(screen, 'new');
    await press('history.ruleOr');
    await press('common.save');
    expect(last()).toMatchObject({ key, title: generated });
    expect(result().data).toEqual([image, link, other, text]);
    await screen.unmount();
  });

  it('返回时可取消、保存失败后可继续编辑，明确放弃才丢掉修改', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const screen = await render(page());
    try {
      await selectFromDock(screen, 'categories');
      await fireEvent.press(screen.getByText('history.addCategory'));
      const input = () => screen.getByLabelText('history.categoryName');
      await fireEvent.changeText(input(), 'Work');
      await fireEvent.press(screen.getByText('history.tabImage'));
      const choose = async (label: string, type?: string) => {
        await act(async () => mockBack(type));
        const buttons = alert.mock.lastCall?.[2] ?? [];
        expect(buttons.map((button) => button.text)).toEqual([
          'history.discardChanges',
          'common.save',
          'common.cancel',
        ]);
        await act(async () => {
          buttons.find((button) => button.text === label)?.onPress?.();
        });
      };
      await choose('common.cancel');
      expect(input().props.value).toBe('Work');
      jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('disk full'));
      await choose('common.save');
      expect(screen.getByText('history.saveFailed')).toBeOnTheScreen();
      expect(input().props.value).toBe('Work');
      await choose('history.discardChanges');
      expect(screen.queryByText('Work')).toBeNull();
      expect(screen.getByText('history.addCategory')).toBeOnTheScreen();
      expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByText('history.addCategory'));
      await fireEvent.press(screen.getByText('history.tabImage'));
      await choose('common.save', 'POP_TO_TOP');
      expect(screen.queryByText('history.addCategory')).toBeNull();
      expect(hostNode(screen, 'CategoryPager').props.navigationState.routes.at(-1).title).toBe(
        'history.tabImage'
      );
      expect(AsyncStorage.setItem).toHaveBeenCalledTimes(2);
    } finally {
      alert.mockRestore();
      log.mockRestore();
      await screen.unmount();
    }
  });

  it('拖动内置项跨过自定义分类，重开后保留顺序且当前分类不跳动', async () => {
    const key = '@syncclipboard:history:categories';
    jest
      .mocked(AsyncStorage.getItem)
      .mockImplementation(async (name) =>
        name === key ? JSON.stringify([{ id: 'Image:a', base: 'Image', tag: 'old' }]) : null
      );
    const screen = await render(page());
    const pager = () => hostNode(screen, 'CategoryPager').props;
    await act(async () => pager().onIndexChange(3));
    await selectFromDock(screen, 'categories');
    const handle = (i = 3) =>
      hostNodes(screen, 'GestureDetector').filter((node) => node.props.gesture?.minDistance === 3)[
        i
      ].props.gesture;
    const rowHeight = hostNodes(screen, 'AnimatedHistoryCell')
      .map((cell) => StyleSheet.flatten(cell.props.style))
      .find((style) => style?.flexDirection === 'row' && typeof style.height === 'number')!.height;
    const layoutList = (height: number) =>
      hostNodes(screen, 'ScrollView')
        .find((node) => node.props.scrollEventThrottle === 16 && node.props.onLayout)!
        .props.onLayout({ nativeEvent: { layout: { height } } });
    // 第四行只露出 20 点，轻拖不应因为行底超出视口而被向上换位。
    await act(async () => layoutList(3 * rowHeight + 20));
    await act(async () => handle().onActivate({ translationY: -3 }));
    await act(async () => handle().onDeactivate({ translationY: -3, canceled: false }));
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    // 在底边向上拖动并停住，不能触发向下滚动。
    await act(async () => layoutList(4 * rowHeight));
    await act(async () => handle().onActivate({ translationY: -18 }));
    const tick = mockFrame.mock.lastCall![0];
    await act(async () => tick({ timeSincePreviousFrame: 16 }));
    expect(mockScrollTo).not.toHaveBeenCalled();
    await act(async () => handle().onDeactivate({ translationY: -18, canceled: false }));
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    const hold = async () => {
      const frame = mockFrame.mock.lastCall![0];
      await act(async () => {
        for (let i = 0; i < 100; i++) {
          frame({ timeSincePreviousFrame: 16 });
        }
      });
    };
    // 从首行拖到底，再把手指移回按下位置，自动滚动也要能回到顶部。
    await act(async () => layoutList(3 * rowHeight));
    await act(async () => handle(0).onActivate({ translationY: 3 * rowHeight }));
    await hold();
    expect(mockScrollTo.mock.lastCall?.[2]).toBe(3 * rowHeight);
    await act(async () => handle(0).onUpdate({ translationY: 0 }));
    await hold();
    expect(mockScrollTo.mock.lastCall?.[2]).toBe(0);
    await act(async () => handle(0).onDeactivate({ translationY: 0, canceled: false }));
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    await act(async () => layoutList(6 * rowHeight));
    await act(async () => handle().onActivate({ translationY: 4 }));
    await act(async () => handle().onUpdate({ translationY: 125 }));
    await act(async () => handle().onDeactivate({ translationY: 125, canceled: true }));
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    expect(pager().navigationState.index).toBe(3);
    await act(async () => handle().onActivate({ translationY: 4 }));
    await act(async () => handle().onUpdate({ translationY: 125 }));
    await act(async () => handle().onDeactivate({ translationY: 125, canceled: false }));
    expect(pager().navigationState.index).toBe(5);
    expect(pager().navigationState.routes[5].key).toBe('Image');
    const value = jest.mocked(AsyncStorage.setItem).mock.calls.at(-1)![1];
    // 在不足一行半的窗口中，从首行拖动到底仍可放在最后一行。
    await act(async () => layoutList(1.2 * rowHeight));
    await act(async () => handle(0).onActivate({ translationY: rowHeight }));
    await hold();
    await act(async () => handle(0).onDeactivate({ translationY: rowHeight, canceled: false }));
    expect(JSON.parse(jest.mocked(AsyncStorage.setItem).mock.calls.at(-1)![1]).at(-1).id).toBe(
      'all'
    );
    await screen.unmount();
    jest
      .mocked(AsyncStorage.getItem)
      .mockImplementation(async (name) => (name === key ? value : null));
    const restored = await render(page());
    const routes = hostNode(restored, 'CategoryPager').props.navigationState.routes;
    expect(routes.map((r: { key: string }) => r.key)).toEqual([
      'all',
      'Text',
      'Link',
      'File',
      'Image:a',
      'Image',
    ]);
    expect(routes[4].title).toBe('history.tabImage·old');
    await restored.unmount();
  });
  it('保存失败保留草稿和当前页，重试后优先向右切换，末页向左切换，全部隐藏时保留入口', async () => {
    const screen = await render(page());
    const pager = () => hostNode(screen, 'CategoryPager').props;
    const active = () => {
      const { routes, index } = pager().navigationState;
      return routes[index].key;
    };
    const hide = (name: string) =>
      fireEvent.press(screen.getByRole('checkbox', { name: 'history.tab' + name }));
    await act(async () => pager().onIndexChange(3));
    await selectFromDock(screen, 'categories');
    await hide('Text');
    expect(active()).toBe('Image');
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('disk full'));
    const log = jest.spyOn(console, 'error').mockImplementationOnce(() => {});
    try {
      await hide('Image');
      expect(screen.getByText('history.saveFailed')).toBeOnTheScreen();
      expect(active()).toBe('Image');
    } finally {
      log.mockRestore();
    }
    await fireEvent.press(screen.getByText('common.retry'));
    expect(active()).toBe('File');
    await hide('File');
    expect(active()).toBe('Link');
    await hide('All');
    await hide('Link');
    expect(active()).toBe('all');
    expect(screen.getByText('history.categoryFallback')).toBeOnTheScreen();
    await screen.unmount();
  });
});

import React, { useEffect } from 'react';
// @ts-expect-error React Native 提供了 renderer，但未提供类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { Text, TextInput } from 'react-native';
import { HistoryScreen } from '@/screens/HistoryScreen';
import { historyService } from '@/services/history/HistoryService';
import type { HistoryChangeCallback } from '@/storage/HistoryStorage';

const mockNavigation = { addListener: jest.fn(), setOptions: jest.fn() };
const mockTranslate = (key: string) => key;
const mockSubscribeQueue = () => () => {};
const mockHistory = {
  items: [],
  selectedIds: new Set(),
  handleStorageChange: jest.fn(),
  refresh: jest.fn(),
  searchItems: jest.fn(),
  setSort: jest.fn(),
};
const mockSettings = { config: { needsHistoryReorganize: true }, updateModule: jest.fn() };
const mockSync = {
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
jest.mock('@/utils/index', () => ({}));
jest.mock('@/utils/fileActions', () => ({}));
jest.mock('@/utils/fileStorage', () => ({}));
jest.mock('@/utils/clipboard/clipboardContentUtils', () => ({}));
jest.mock('@/utils/clipboard/convert', () => ({}));
jest.mock('react-native-tab-view', () => ({ TabView: 'TabView' }));
jest.mock('@shopify/flash-list', () => ({}));
jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('expo-document-picker', () => ({}));
jest.mock('expo-image-picker', () => ({}));
jest.mock('expo-file-system/legacy', () => ({}));
jest.mock('@/components/HistoryImageViewer', () => ({}));
jest.mock('@/components/HistoryImageGrid', () => ({}));
jest.mock('@/components/HistoryListItem', () => ({}));
jest.mock('@/components/TransferQueueModal', () => ({ TransferQueueModal: () => null }));
jest.mock('@/components/MessageToast', () => ({ MessageToast: () => null }));
jest.mock('@/screens/WordPickerScreen', () => ({}));

beforeEach(() => {
  jest.clearAllMocks();
  mockConvert.mockReset();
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
    let screen: ReturnType<typeof TestRenderer.create>;
    try {
      await act(async () => {
        screen = TestRenderer.create(<HistoryScreen />);
      });
      expect(
        screen.root
          .findAllByType(Text)
          .some(
            (node: { props: { children: unknown } }) =>
              node.props.children === 'history.reorganizing'
          )
      ).toBe(true);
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
        expect(mockSettings.updateModule).not.toHaveBeenCalled();
        return;
      }
      if (outcome === 'cancel') {
        mockSync.getReorganizeAbortController()?.abort();
      }
      await act(async () => {
        finish();
      });
      expect(mockSettings.updateModule).toHaveBeenCalledTimes(outcome === 'success' ? 1 : 0);
      if (outcome === 'success') {
        expect(mockSettings.updateModule).toHaveBeenCalledWith('history', {
          needsHistoryReorganize: false,
        });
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
    let screen: ReturnType<typeof TestRenderer.create>;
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
      expect(mockSettings.updateModule).toHaveBeenCalledTimes(stillNeeded ? 1 : 0);
    } finally {
      finish();
      mockSettings.config = { needsHistoryReorganize: true };
      mockFocused = true;
      await act(async () => screen?.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = previous;
    }
  }
);

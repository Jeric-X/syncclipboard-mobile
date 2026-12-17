/**
 * History Screen
 * 历史记录页面 - 显示剪贴板历史记录
 */

import React, { useEffect, useState, useCallback, useMemo, useRef, useLayoutEffect } from 'react';
import {
  AppState,
  View,
  type ViewInstance,
  Text,
  StyleSheet,
  KeyboardAvoidingView,
  Keyboard,
  Linking,
  TouchableOpacity,
  Alert,
  Share,
  ActivityIndicator,
  AccessibilityInfo,
  Platform,
  useWindowDimensions,
  BackHandler,
} from 'react-native';

import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { BlurTargetView } from 'expo-blur';
import { TagFilter } from '@/components/TagFilter';
import { HistoryDock } from '@/components/HistoryDock';
import {
  HistorySheet,
  HistoryOption,
  MetadataEditor,
  TagButton,
  toggleTag,
} from '@/components/MetadataEditor';
import {
  blankFilter,
  browseHistory,
  type BrowseFilter,
  startOfDay,
} from '@/components/historyBrowse';
import { SafeAreaView } from 'react-native-screens/experimental';
import {
  NavigationOverlay,
  NavigationCoveredContext,
  NavigationOverlayActiveContext,
} from '@/components/NavigationOverlay';
import { TabBarSafeArea, contentExtendsUnderTabBar } from '@/navigation/TabBarSafeArea';
import { HistoryRecordList, type HistoryListRef } from '@/components/HistoryRecordList';
import { useNavigation, useFocusEffect, useIsFocused } from '@react-navigation/native';
import * as DocumentPicker from 'expo-document-picker';
import { pickClipboardImage } from '@/screens/pickClipboardImage';
import { type Route } from 'react-native-tab-view';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import { useHistoryStore } from '@/stores/historyStore';
import { useSettingsStore } from '@/stores';
import { configService } from '@/services/ConfigService';
import { historyStorage } from '@/storage';
import { useTransferQueueStore } from '@/stores/transferQueueStore';
import { useHistoryDisplaySettings } from '@/hooks/useHistoryDisplaySettings';
import { HistoryItem, ClipboardContent, createHistoryItem } from '@/types/clipboard';
import { HistoryCategoryPager } from '@/components/HistoryCategoryPager';
import { HistoryImageViewer } from '@/components/HistoryImageViewer';
import { measurePreviewSource, type PreviewSource } from '@/components/historyImagePreviewSource';
import { clipboardBadgeFrame } from '@/components/ClipboardBadge';
import { HistoryListItem } from '@/components/HistoryListItem';
import { MessageToast } from '@/components/MessageToast';
import { type MenuItemConfig } from '@/components/TopRightMenu';
import { TransferQueueModal } from '@/components/TransferQueueModal';
import { WordPickerScreen } from '@/screens/WordPickerScreen';
import { openFile, shareFile, saveToGallery, pickSaveDirectory } from '@/utils/fileActions';
import { isTextInvalid } from '@/utils/index';
import {
  contentFromCopiedFile,
  saveContentDataToDirectory,
} from '@/utils/clipboard/clipboardContentUtils';
import { historyItemToContent } from '@/utils/clipboard/convert';
import { getProfileId, hashKey } from '@/utils/clipboard/profileId';
import { useMessageStore } from '@/stores/messageStore';
import { useErrorStore } from '@/stores/errorStore';
import type { ProgressInfo } from 'native-util';
import { calculateTextHash } from '@/utils/hash';
import { QuickLoadingPage, type QuickTask } from '@/components/QuickLoadingPage';
import { throwIfAborted } from '@/utils/async';
import { isHistorySyncEnabled } from '@/utils/config';
import { updateScopedSelection } from '@/utils/historySelection';
import { networkAutoSwitchService } from '@/services/NetworkAutoSwitchService';
import { historyService } from '@/services/history/HistoryService';
import { getHistorySyncService } from '@/services/history/HistorySyncService';
import type { TransferType } from '@/services/history/HistoryTransferQueue';
import { File } from 'expo-file-system';

interface HistoryImport {
  uri: string;
  fileName: string;
  size?: number;
  image: boolean;
  previewImage?: string;
}

/** 两种选择器都返回本地副本，直接计算摘要，只在写入历史时复制一次。 */
function HistoryImportCard({ asset, onClose }: { asset: HistoryImport; onClose: () => void }) {
  const { t } = useTranslation();
  const { theme } = useTheme();
  const { showMessage } = useMessageStore();
  const covered = React.useContext(NavigationCoveredContext);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState<ProgressInfo | null>(null);
  const { uri, fileName, size, image } = asset;
  const success = t(image ? 'history.imageAdded' : 'history.fileAdded', { fileName });

  const task: QuickTask = async (signal) => {
    setSaving(false);
    setProgress(null);
    const content = await contentFromCopiedFile(uri, fileName, signal, size, setProgress);
    throwIfAborted(signal);
    setSaving(true);
    setProgress(null);
    await historyService.addLocalContent(content, signal, setProgress);
    if (!signal.aborted) {
      showMessage(success, 'success');
    }
  };

  return (
    <NavigationOverlay onRequestClose={onClose} onDismiss={onClose}>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.backdrop }]}>
        <QuickLoadingPage
          task={task}
          covered={covered}
          loadingText={t(saving ? 'quickTile.savingFile' : 'history.hashingFile')}
          successText={success}
          failureText={t(image ? 'history.addImageFailed' : 'history.addFileFailed')}
          onComplete={onClose}
          progress={progress}
          previewText={fileName}
          previewImage={asset.previewImage}
        />
      </View>
    </NavigationOverlay>
  );
}

export function HistoryScreen() {
  const navigation = useNavigation();
  const { theme } = useTheme();
  const { t } = useTranslation();

  const tabRoutes = useMemo<Route[]>(
    () => [
      { key: 'all', title: t('history.tabAll') },
      { key: 'Text', title: t('history.tabText') },
      { key: 'Link', title: t('history.tabLink') },
      { key: 'Image', title: t('history.tabImage') },
      { key: 'File', title: t('history.tabFile') },
    ],
    [t]
  );
  const {
    items,
    isLoading,
    error: historyError,
    loadItems,
    searchItems,
    addItems,
    clearHistory,
    toggleStar,
    handleStorageChange,
    setSort,
    selectedIds,
    toggleSelection,
    clearSelection,
    deleteSelected,
  } = useHistoryStore();
  const { config } = useSettingsStore();

  const {
    showFullImage,
    setShowFullImage,
    showHistoryDebugInfo,
    setShowHistoryDebugInfo,
    isLoading: loadingDisplaySettings,
  } = useHistoryDisplaySettings();
  const layout = useWindowDimensions();

  const [filter, setFilter] = useState(blankFilter);
  const [searchOpen, setSearchOpen] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [grid, setGrid] = useState(true);
  const [popup, setPopup] = useState(false);
  const [panel, setPanel] = useState<
    'tags' | 'dates' | 'more' | { edit: HistoryItem[]; batch?: boolean }
  >();
  const jumpRef = useRef<(day: number) => void>(null);
  const allowPressRef = useRef<() => boolean>(null);
  const allowPress = useCallback(() => allowPressRef.current?.() ?? true, []);
  const selectPage = useRef<(index: number) => void>(null);
  const closeSearch = useCallback(() => {
    Keyboard.dismiss();
    setSearchOpen(false);
    setFilter((prev) => ({ ...prev, query: '', scope: 'any' }));
  }, []);
  const searchText = filter.query;
  const query = React.useDeferredValue(filter);
  const tags = useMemo(
    () => Array.from(new Set(items.flatMap((item) => item.tags ?? []))).sort(),
    [items]
  );
  const patch = useCallback(
    (next: Partial<BrowseFilter>) => setFilter((prev) => ({ ...prev, ...next })),
    []
  );
  const onTag = useCallback((name: string) => patch({ tags: [name], untagged: false }), [patch]);
  const showDetails = useCallback((item: HistoryItem) => setPanel({ edit: [item] }), []);
  const [tabIndex, setTabIndex] = useState(0);
  const [screenReaderEnabled, setScreenReaderEnabled] = useState(false);
  useEffect(() => {
    let useInitial = true;
    const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', (enabled) => {
      useInitial = false;
      setScreenReaderEnabled(enabled);
    });
    void AccessibilityInfo.isScreenReaderEnabled().then((enabled) => {
      if (useInitial) {
        setScreenReaderEnabled(enabled);
      }
    });
    return () => {
      useInitial = false;
      subscription.remove();
    };
  }, []);
  const [isMultiSelectMode, setIsMultiSelectMode] = useState(false);
  const [sortField, setSortField] = useState<'timestamp' | 'lastAccessed'>('timestamp');
  const { message, showMessage, clearMessage } = useMessageStore();
  const { setError } = useErrorStore();
  const isDebugMode = config?.debugMode ?? false;
  const menuButton = useRef<ViewInstance>(null);
  const restoreQueueFocus = useCallback(() => {
    // 队列关闭后恢复到底部菜单。
    const target = menuButton.current;
    if (target && navigation.isFocused()) {
      AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
    }
  }, [navigation]);
  const [showTransferQueue, setShowTransferQueue] = useState(false);
  const pickingImport = useRef(false);
  const [pendingImport, setPendingImport] = useState<HistoryImport | null>(null);
  const closeImport = useCallback(() => setPendingImport(null), []);
  const [isReorganizing, setIsReorganizing] = useState(false);
  const [wordPickerText, setWordPickerText] = useState<string | null>(null);
  // 保持回调稳定，避免上层菜单打开时分词面板重新注册返回监听。
  const closeWordPicker = useCallback(() => setWordPickerText(null), []);

  // 不同历史记录可以同时保存，同一记录用控制器区分每次保存。
  interface ActiveSaveState {
    progress: ProgressInfo;
    abortController: AbortController;
  }
  const [activeSaves, setActiveSaves] = useState(() => new Map<string, ActiveSaveState>());

  const { subscribe: subscribeTransferQueue } = useTransferQueueStore();

  const historySyncEnabled = useMemo(() => isHistorySyncEnabled(config), [config]);

  const covered = React.useContext(NavigationCoveredContext);
  const focused = useIsFocused();
  // 原生标签页可以预渲染。首次进入才启动历史查询和订阅，之后切页保留列表状态。
  useEffect(() => {
    if (!searchOpen || !focused) {
      setKeyboard(false);
      return;
    }
    const show = () => setKeyboard((Keyboard.metrics()?.height ?? 0) > 0);
    const hide = () => setKeyboard(false);
    const subs = [
      Keyboard.addListener('keyboardWillShow', (e) => setKeyboard(e.endCoordinates.height > 0)),
      Keyboard.addListener('keyboardDidShow', show),
      Keyboard.addListener('keyboardWillHide', hide),
      Keyboard.addListener('keyboardDidHide', hide),
    ];
    return () => subs.forEach((sub) => sub.remove());
  }, [focused, searchOpen]);
  const [hasOpened, setHasOpened] = useState(focused);
  if (focused && !hasOpened) {
    setHasOpened(true);
  }

  const enableHistorySync = config?.enableHistorySync;
  const historyServer = historySyncEnabled ? config?.servers[config.activeServerIndex] : undefined;

  // 加载排序设置并同步到 store
  useEffect(() => {
    if (!hasOpened) {
      return;
    }
    const loadSortSetting = async () => {
      try {
        const savedSort = await AsyncStorage.getItem('@syncclipboard:history:sort_field');
        if (savedSort === 'timestamp' || savedSort === 'lastAccessed') {
          setSortField(savedSort);
          setSort({ field: savedSort, order: 'desc' });
        }
      } catch (error) {
        console.warn('[HistoryScreen] Failed to load sort setting:', error);
      }
    };
    loadSortSetting();
  }, [hasOpened, setSort]);

  useEffect(() => {
    if (hasOpened) {
      return subscribeTransferQueue();
    }
  }, [hasOpened, subscribeTransferQueue]);

  // 保存排序设置并重新加载数据
  const handleSortChange = useCallback(
    async (field: 'timestamp' | 'lastAccessed') => {
      setSortField(field);
      setSort({ field, order: 'desc' });
      try {
        await AsyncStorage.setItem('@syncclipboard:history:sort_field', field);
      } catch (error) {
        console.warn('[HistoryScreen] Failed to save sort setting:', error);
      }
      loadItems();
    },
    [setSort, loadItems]
  );

  const listRef = useRef<HistoryListRef>(null);

  // 已在历史记录页面时，再次点击导航栏按钮回到顶部
  useEffect(() => {
    const unsubscribe = (
      navigation as { addListener: (event: string, callback: () => void) => () => void }
    ).addListener('tabPress', () => {
      if (navigation.isFocused()) {
        listRef.current?.scrollToOffset({ offset: 0, animated: true });
      }
    });
    return unsubscribe;
  }, [navigation]);

  // 全量首查和后续增量都先进入同一份数据，再在页面按条件派生各分类。
  useEffect(() => {
    if (!hasOpened || isReorganizing) {
      return;
    }
    const timer = setTimeout(() => void searchItems(), 300);
    return () => clearTimeout(timer);
  }, [hasOpened, searchItems, isReorganizing]);

  const pageReorganization = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!hasOpened) {
      return;
    }
    historyService.addChangeCallback(handleStorageChange);
    return () => {
      pageReorganization.current?.abort();
      pageReorganization.current = null;
      historyService.removeChangeCallback(handleStorageChange);
    };
  }, [hasOpened, handleStorageChange]);

  // 排序数据（排序已在 store 层面完成，这里直接返回）

  // ClipboardItem 转换为 ClipboardContent 后调用公共复制函数
  const copyItemWithSync = useCallback(async (item: HistoryItem) => {
    const content: ClipboardContent = {
      type: item.type,
      text: item.text,
      profileHash: item.profileHash,
      fileUri: item.fileUri,
      fileName: item.dataName,
      fileSize: item.size,
      timestamp: item.timestamp,
      localClipboardHash: item.localClipboardHash,
      hasData: item.hasData,
    };
    await localClipboard.setClipboardContent(content);
    // 更新 lastAccessed，使按访问时间排序时记录移到顶部
    historyStorage.updateLastAccessed(item.profileHash);
  }, []);

  // 点击列表项 - 复制到剪贴板
  const handleItemPress = useCallback(
    async (item: HistoryItem) => {
      try {
        await copyItemWithSync(item);
        showMessage(
          item.type === 'Image' ? t('clipboard.imageCopied') : t('clipboard.copied'),
          'success'
        );
      } catch (error) {
        showMessage(
          error instanceof Error
            ? error.message || t('clipboard.copyFailed')
            : t('clipboard.copyFailed'),
          'error'
        );
      }
    },
    [showMessage, copyItemWithSync]
  );

  // 分享项目
  const handleShare = useCallback(
    async (item: HistoryItem) => {
      try {
        if (item.type === 'Text' && !isTextInvalid(item.text)) {
          await Share.share({
            message: item.text,
            title: t('history.shareTextTitle'),
          });
        } else if (item.fileUri) {
          await shareFile(item.fileUri, item.dataName);
        } else {
          showMessage(t('history.shareNotSupported'), 'info');
        }
      } catch (error) {
        console.error('[HistoryScreen] Failed to share:', error);
        showMessage(t('history.shareFailed'), 'error');
      }
    },
    [showMessage]
  );

  // 储存文件到设备（图片类型保存到相册）
  const handleSave = useCallback(
    async (item: HistoryItem) => {
      if (!item.fileUri) return;
      try {
        // 图片类型直接保存到相册
        if (item.type === 'Image') {
          await saveToGallery(item.fileUri);
          showMessage(t('clipboard.savedToGallery'), 'success');
          return;
        }

        // 其他类型：先选择文件夹
        const directoryUri = await pickSaveDirectory(() =>
          showMessage(t('history.saveCanceled'), 'info')
        );
        if (!directoryUri) {
          return;
        }

        const id = getProfileId(item.type, hashKey(item.profileHash));
        const abortController = new AbortController();
        const progress = { progress: 0, bytesTransferred: 0, totalBytes: 0 };
        setActiveSaves((prev) => new Map(prev).set(id, { abortController, progress }));

        const updateProgress = (info: ProgressInfo | null) => {
          setActiveSaves((prev) => {
            if (prev.get(id)?.abortController !== abortController) {
              return prev;
            }
            const next = new Map(prev);
            if (info) {
              next.set(id, { abortController, progress: info });
            } else {
              next.delete(id);
            }
            return next;
          });
        };

        try {
          const content = historyItemToContent(item);
          await saveContentDataToDirectory(
            content,
            directoryUri,
            abortController.signal,
            updateProgress
          );
        } finally {
          updateProgress(null);
        }
        showMessage(t('clipboard.savedToDevice'), 'success');
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          // 用户取消，不显示错误
          return;
        }
        if (error instanceof Error && error.message === 'Media library permission denied') {
          showMessage(t('clipboard.galleryPermissionRequired'), 'error');
          return;
        }
        console.error('[HistoryScreen] Failed to save file:', error);
        showMessage(t('history.saveFailed'), 'error');
      }
    },
    [showMessage]
  );

  // 打开文件
  const handleOpen = useCallback(
    async (item: HistoryItem) => {
      if (!item.fileUri) return;
      try {
        await openFile(item.fileUri);
      } catch (error) {
        console.error('[HistoryScreen] Failed to open file:', error);
        showMessage(t('history.openFailed'), 'error');
      }
    },
    [showMessage]
  );

  // 切换收藏状态
  const handleToggleStar = useCallback(
    async (item: HistoryItem) => {
      try {
        await toggleStar(item.profileHash);
        // 同步由 HistorySyncService.handleLocalHistoryChanged 自动处理
      } catch (error) {
        console.error('[HistoryScreen] Failed to toggle star:', error);
        showMessage(t('common.operationFailed'), 'error');
      }
    },
    [toggleStar, showMessage]
  );

  const enterSelection = useCallback(
    (item?: HistoryItem) => {
      Keyboard.dismiss();
      clearSelection();
      if (item) {
        toggleSelection(hashKey(item.profileHash));
      }
      setIsMultiSelectMode(true);
    },
    [clearSelection, toggleSelection]
  );
  // 多选模式下点击 item 切换选中
  const handleMultiSelectPress = useCallback(
    (item: HistoryItem) => {
      toggleSelection(hashKey(item.profileHash));
    },
    [toggleSelection]
  );

  // 退出多选模式
  const exitMultiSelectMode = useCallback(() => {
    setIsMultiSelectMode(false);
    clearSelection();
  }, [clearSelection]);

  // 切页或被浮层覆盖时保留多选，让当前可交互的界面处理返回键。
  const overlayActive = React.useContext(NavigationOverlayActiveContext);
  const handlesBack =
    Platform.OS === 'android' &&
    (isMultiSelectMode || searchOpen) &&
    !covered &&
    !overlayActive &&
    !wordPickerText;
  useFocusEffect(
    useCallback(() => {
      if (!handlesBack) {
        return;
      }

      const handler = BackHandler.addEventListener('hardwareBackPress', () => {
        if (searchOpen) {
          closeSearch();
        } else {
          exitMultiSelectMode();
        }
        return true;
      });
      return () => handler.remove();
    }, [handlesBack, exitMultiSelectMode, searchOpen, closeSearch])
  );

  const confirmDelete = useCallback(
    (count: number, onConfirm: () => Promise<void>) => {
      Alert.alert(t('history.confirmDeleteTitle'), t('history.confirmDeleteMessage', { count }), [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('common.delete'), style: 'destructive', onPress: onConfirm },
      ]);
    },
    [t]
  );

  // 批量删除
  const handleBatchDelete = () => {
    if (selectedIds.size === 0) {
      return;
    }
    confirmDelete(selectedIds.size, async () => {
      await deleteSelected();
      if (useHistoryStore.getState().error) {
        showMessage(t('common.operationFailed'), 'error');
        return;
      }
      exitMultiSelectMode();
    });
  };

  // 清空所有历史记录
  const handleClearAll = useCallback(() => {
    Alert.alert(t('history.confirmClearTitle'), t('history.confirmClearMessage'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('history.clearConfirmBtn'),
        style: 'destructive',
        onPress: async () => {
          try {
            await clearHistory();
            const syncService = getHistorySyncService();
            await syncService.resetSyncCursor();
            showMessage(t('history.clearSuccess'), 'success');
          } catch (error) {
            console.error('[HistoryScreen] Failed to clear:', error);
            showMessage(t('history.clearFailed'), 'error');
          }
        },
      },
    ]);
  }, [clearHistory, showMessage]);

  // 添加文件到历史记录
  const handleImportFile = useCallback(async () => {
    if (pickingImport.current || pendingImport) {
      return;
    }
    pickingImport.current = true;
    try {
      const result = await DocumentPicker.getDocumentAsync({
        multiple: false,
      });

      if (result.canceled) {
        return;
      }

      const asset = result.assets?.[0];
      if (!asset) {
        showMessage(t('home.noFileSelected'), 'error');
        return;
      }

      setPendingImport({
        uri: asset.uri,
        fileName: asset.name || 'file',
        size: asset.size,
        image: false,
        previewImage: asset.mimeType?.startsWith('image/') ? asset.uri : undefined,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('history.addFileFailed');
      console.error('[HistoryScreen] Failed to import file:', error);
      showMessage(errorMessage, 'error');
    } finally {
      pickingImport.current = false;
    }
  }, [pendingImport, showMessage, t]);

  // 添加图片到历史记录
  const handleImportImage = useCallback(async () => {
    if (pickingImport.current || pendingImport) {
      return;
    }
    pickingImport.current = true;
    try {
      const { canceled, asset } = await pickClipboardImage();
      if (canceled) {
        return;
      }

      if (!asset) {
        showMessage(t('home.noImageSelected'), 'error');
        return;
      }

      setPendingImport({
        uri: asset.uri,
        fileName: asset.fileName,
        size: asset.fileSize,
        image: true,
        previewImage: asset.uri,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('history.addImageFailed');
      console.error('[HistoryScreen] Failed to import image:', error);
      showMessage(errorMessage, 'error');
    } finally {
      pickingImport.current = false;
    }
  }, [pendingImport, showMessage, t]);

  // 重新同步历史记录
  const [manualSyncing, setManualSyncing] = useState(false);
  const [focusSyncing, setFocusSyncing] = useState(false);
  const isSyncing = manualSyncing || focusSyncing;
  const [isRefreshing, setIsRefreshing] = useState(false);

  const handleResyncHistory = useCallback(async () => {
    if (isSyncing) return;

    setManualSyncing(true);
    showMessage(t('history.syncStarted'), 'info');

    try {
      await networkAutoSwitchService.selectServerForCurrentNetworkOnce();
      const result = await getHistorySyncService().syncAll((progress) => {
        if (progress.message) {
          console.log(`[HistoryScreen] Sync progress: ${progress.message}`);
        }
      });
      if (result === 'unavailable') {
        showMessage(t('history.syncNotEnabled'), 'error');
        return;
      }
      if (result === 'cancelled') {
        return;
      }
      showMessage(t('history.syncCompleted'), 'success');
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return;
      }
      console.error('[HistoryScreen] Failed to resync history:', error);
      const errorMessage = error instanceof Error ? error.message : t('common.unknownError');
      setError({
        title: t('history.syncFailedTitle'),
        message: errorMessage,
      });
      showMessage(t('history.syncFailedMessage', { error: errorMessage }), 'error');
    } finally {
      setManualSyncing(false);
    }
  }, [isSyncing, showMessage, setError]);

  const handleIncrementalSync = useCallback(
    async (isPullToRefresh = false) => {
      if (isSyncing) return;

      setManualSyncing(true);
      if (isPullToRefresh) {
        setIsRefreshing(true);
      }

      try {
        await networkAutoSwitchService.selectServerForCurrentNetworkOnce();
        await getHistorySyncService().syncIncremental();
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        console.error('[HistoryScreen] History sync failed:', error);
        const errorMessage = error instanceof Error ? error.message : t('common.unknownError');
        setError({
          title: t('history.syncFailedTitle'),
          message: errorMessage,
        });
      } finally {
        setManualSyncing(false);
        if (isPullToRefresh) {
          setIsRefreshing(false);
        }
      }
    },
    [isSyncing, setError]
  );

  const reorganizationDone = useRef<Promise<void> | null>(null);
  const reorganizeHistory = useCallback(async () => {
    const syncService = getHistorySyncService();

    const abortController = new AbortController();
    pageReorganization.current = abortController;
    syncService.setReorganizeAbortController(abortController);
    historyService.removeChangeCallback(handleStorageChange);
    setIsReorganizing(true);

    try {
      await historyStorage.convertToLocalRecords(abortController.signal);
      if (abortController.signal.aborted) {
        return;
      }
      console.log('[HistoryScreen] History reorganization completed');
      await configService.completeHistoryReorganization(abortController.signal);
    } catch (error) {
      if (abortController.signal.aborted) {
        console.log('[HistoryScreen] History reorganization cancelled');
      } else {
        console.error('[HistoryScreen] History reorganization failed:', error);
      }
    } finally {
      if (syncService.getReorganizeAbortController() === abortController) {
        syncService.setReorganizeAbortController(null);
      }
      if (pageReorganization.current === abortController) {
        historyService.addChangeCallback(handleStorageChange);
        await useHistoryStore.getState().refresh();
        pageReorganization.current = null;
        setIsReorganizing(false);
      }
    }
  }, [handleStorageChange]);

  useFocusEffect(
    useCallback(() => {
      if (!hasOpened || covered || AppState.currentState === 'background') {
        return;
      }
      let active = true;
      // 页面焦点和切服触发同步。AppState 只用于跳过已退到后台的请求。
      const canContinue = () => active && AppState.currentState !== 'background';
      const onScreenFocus = async () => {
        if (reorganizationDone.current) {
          await reorganizationDone.current;
          if (!canContinue()) {
            return;
          }
        }
        if (enableHistorySync) {
          await networkAutoSwitchService.selectServerForCurrentNetworkOnce();
        }
        if (!canContinue()) {
          return;
        }
        // 等待已提交的切服或开关写入，避免按旧配置清理本地记录。
        const currentConfig = await configService.getConfig();
        if (!canContinue()) {
          return;
        }
        if (currentConfig.needsHistoryReorganize) {
          if (isHistorySyncEnabled(currentConfig)) {
            console.log('[HistoryScreen] Skipped history reorganization (sync re-enabled)');
            try {
              await configService.completeHistoryReorganization();
            } catch (error) {
              // 清除失败时下次聚焦再试，不阻止本次同步。
              console.warn('[HistoryScreen] Failed to clear reorganization flag:', error);
            }
          } else {
            reorganizationDone.current = reorganizeHistory();
            await reorganizationDone.current;
          }
        }

        if (!canContinue() || !historyServer) {
          return;
        }
        const syncService = getHistorySyncService();
        const ready = await syncService.waitUntilReady();
        if (!canContinue() || !ready) {
          return;
        }
        setFocusSyncing(true);
        try {
          await syncService.syncIncremental();
        } finally {
          if (active) {
            setFocusSyncing(false);
          }
        }
      };

      void onScreenFocus().catch((error) => {
        if (!canContinue()) {
          return;
        }
        console.error('[HistoryScreen] History sync failed:', error);
        setError({
          title: t('history.syncFailedTitle'),
          message: error instanceof Error ? error.message : t('common.unknownError'),
        });
      });
      return () => {
        active = false;
        setFocusSyncing(false);
      };
    }, [hasOpened, covered, enableHistorySync, historyServer, setError, t, reorganizeHistory])
  );

  const generateRandomDebugText = useCallback(() => {
    const randomInt = (min: number, max: number) =>
      Math.floor(Math.random() * (max - min + 1)) + min;

    const totalChars = randomInt(0, 100);
    const lineCount = randomInt(0, 5);

    if (totalChars === 0 || lineCount === 0) {
      return '';
    }

    const chars =
      'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789，。！？；：、-_[](){}<>/\\@#%&*+= 空格测试随机内容';

    const buildLine = (length: number) => {
      let line = '';
      for (let i = 0; i < length; i++) {
        const index = randomInt(0, chars.length - 1);
        line += chars[index];
      }
      return line;
    };

    let remaining = totalChars;
    const lines: string[] = [];

    for (let i = 0; i < lineCount; i++) {
      const isLastLine = i === lineCount - 1;
      const currentLength = isLastLine ? remaining : randomInt(0, remaining);
      lines.push(buildLine(currentLength));
      remaining -= currentLength;
    }

    return lines.join('\n');
  }, []);

  const handleAddRandomRecords = useCallback(async () => {
    try {
      const now = Date.now();
      const randomItems = await Promise.all(
        Array.from({ length: 10 }, async (_unused, index) => {
          const seed = `debug-random-${now}-${index}-${Math.random().toString(36).slice(2, 10)}`;
          const profileHash = await calculateTextHash(seed);

          return createHistoryItem({
            type: 'Text' as const,
            text: generateRandomDebugText(),
            profileHash,
            hasData: false,
            timestamp: now - index * 1000,
          });
        })
      );

      await addItems(randomItems);

      showMessage(t('history.addedRandomRecords'), 'success');
    } catch (error) {
      console.error('[HistoryScreen] Failed to add random records:', error);
      showMessage(t('history.addRandomFailed'), 'error');
    }
  }, [addItems, showMessage, generateRandomDebugText]);

  // 加载更多已移除：虚拟列表性能足够，不再需要分页
  const handleEndReached = useCallback(() => {
    // no-op: 已移除分页，所有数据一次性加载
  }, []);

  // 切换列表内联图片预览
  const handleToggleFullImage = useCallback(async () => {
    await setShowFullImage(!showFullImage);
  }, [showFullImage, setShowFullImage]);

  const handleToggleHistoryDebugInfo = useCallback(async () => {
    await setShowHistoryDebugInfo(!showHistoryDebugInfo);
  }, [showHistoryDebugInfo, setShowHistoryDebugInfo]);

  const enqueueTransfer = useCallback(
    async (type: TransferType, item: HistoryItem) => {
      try {
        const accepted = await getHistorySyncService().enqueueTransfer(type, item);
        if (!accepted) {
          const enabled = isHistorySyncEnabled(useSettingsStore.getState().config);
          showMessage(t(enabled ? 'history.syncFailedTitle' : 'history.syncNotEnabled'), 'error');
        }
      } catch (error) {
        showMessage(
          error instanceof Error ? error.message : t('history.syncNotInitialized'),
          'error'
        );
      }
    },
    [showMessage, t]
  );

  const handleDownload = useCallback(
    (item: HistoryItem) => enqueueTransfer('download', item),
    [enqueueTransfer]
  );

  const handleUpload = useCallback(
    async (item: HistoryItem) => {
      if (item.fileUri && !new File(item.fileUri).exists) {
        showMessage(t('history.localFileNotFound'), 'error');
        return;
      }
      await enqueueTransfer('upload', item);
    },
    [enqueueTransfer, showMessage, t]
  );

  // 客户端分类筛选
  const filteredItemsByTab = useMemo(() => browseHistory(items, query), [items, query]);

  const previewNodes = useRef(new Map<string, ViewInstance>());
  const sceneViewport = useRef<ViewInstance>(null);
  const activeCategory = tabRoutes[tabIndex].key;
  const visible = filteredItemsByTab[activeCategory];
  const chosen = isMultiSelectMode
    ? items.filter((item) => selectedIds.has(hashKey(item.profileHash)))
    : [];
  const visibleSelection = isMultiSelectMode
    ? visible.filter((item) => selectedIds.has(hashKey(item.profileHash)))
    : [];
  const allSelected = visible.length > 0 && visibleSelection.length === visible.length;
  const allStarred = chosen.length > 0 && chosen.every((item) => item.starred);
  const batchStar = () => {
    const apply = async (value: boolean) => {
      let count = 0;
      try {
        for (const item of chosen) {
          const current = await historyService.getItem(item.profileHash);
          if (current && !current.isDeleted && current.starred !== value) {
            await historyService.toggleStar(item.profileHash);
          }
          count++;
        }
        exitMultiSelectMode();
      } catch {
        showMessage(t('history.partial', { count }), 'error');
      }
    };
    if (!allStarred && chosen.some((item) => item.starred)) {
      Alert.alert(t('history.starAction'), t('history.selectedCount', { count: chosen.length }), [
        { text: t('history.starAll'), onPress: () => apply(true) },
        { text: t('history.unstarAll'), onPress: () => apply(false) },
        { text: t('common.cancel'), style: 'cancel' },
      ]);
      return;
    }
    void apply(!allStarred);
  };
  const activeCategoryRef = useRef(activeCategory);
  useLayoutEffect(() => {
    activeCategoryRef.current = activeCategory;
  }, [activeCategory]);
  const measurePreview = useCallback(
    (hash: string, offset?: number): PreviewSource | null => {
      const category = activeCategoryRef.current;
      const listRadius = showFullImage ? 11 : clipboardBadgeFrame.borderRadius;
      return measurePreviewSource(
        previewNodes.current.get(category + ':' + hashKey(hash)),
        sceneViewport.current,
        category === 'Image' && grid ? 10 : listRadius,
        'cover',
        offset
      );
    },
    [grid, showFullImage]
  );
  const gallerySession = useRef(0);
  const [gallery, setGallery] = useState<{
    session: number;
    ids: string[];
    initialHash: string;
    source: PreviewSource | null;
    previewOffset?: HistoryListRef['previewOffset'];
  } | null>(null);
  const openGallery = useCallback(
    (item: HistoryItem, animateFromTile = true) => {
      const category = activeCategoryRef.current;
      const ids = filteredItemsByTab[category]
        .filter((image) => image.type === 'Image')
        .map((image) => hashKey(image.profileHash));
      setGallery({
        session: ++gallerySession.current,
        previewOffset: listRef.current?.previewOffset,
        ids,
        initialHash: item.profileHash,
        source: animateFromTile ? measurePreview(item.profileHash) : null,
      });
    },
    [filteredItemsByTab, measurePreview]
  );

  const handlePreviewDelete = useCallback(
    (item: HistoryItem) => {
      confirmDelete(1, async () => {
        try {
          await historyService.deleteItemWithTransfers(item);
        } catch {
          showMessage(t('common.operationFailed'), 'error');
        }
      });
    },
    [confirmDelete, showMessage, t]
  );

  // 按内容生成原生菜单，行内已显示的快捷操作由列表项去重。
  const recordActions = useCallback(
    (item: HistoryItem) => {
      const actions: MenuItemConfig[] = [];
      const ready = !item.hasData || !!item.fileUri;
      const text = item.type === 'Text';
      const copy = text || (item.type === 'Image' && config?.showImageCopyButton);
      if (text && item.text) {
        actions.push({
          id: 'wordPick',
          label: t('clipboard.wordPick'),
          onPress: () => setWordPickerText(item.text),
        });
        const url = item.text.match(/https?:\/\/[^\s<>"']+/i)?.[0];
        if (url) {
          actions.push({
            id: 'openLink',
            label: t('clipboard.openLink'),
            onPress: () =>
              void Linking.openURL(url).catch(() => showMessage(t('history.openFailed'), 'error')),
          });
        }
      }
      if (ready && copy) {
        actions.push({
          id: 'copy',
          label: t('common.copy'),
          onPress: () => void handleItemPress(item),
        });
      }
      if (ready && item.type !== 'Group') {
        actions.push({
          id: 'share',
          label: t('clipboard.share'),
          onPress: () => void handleShare(item),
        });
      }
      if (!text && item.fileUri) {
        if (item.type === 'File') {
          actions.push({
            id: 'open',
            label: t('clipboard.open'),
            onPress: () => void handleOpen(item),
          });
        }
        actions.push({
          id: 'save',
          label: t('clipboard.save'),
          onPress: () => void handleSave(item),
        });
      }
      if (historySyncEnabled) {
        actions.push(
          ready
            ? { id: 'upload', label: t('clipboard.upload'), onPress: () => void handleUpload(item) }
            : {
                id: 'download',
                label: t('clipboard.download'),
                onPress: () => void handleDownload(item),
              }
        );
      }
      return actions;
    },
    [
      config?.showImageCopyButton,
      t,
      showMessage,
      handleItemPress,
      handleShare,
      handleOpen,
      handleSave,
      historySyncEnabled,
      handleUpload,
      handleDownload,
    ]
  );

  const galleryImages = useMemo(() => {
    if (!gallery) {
      return [];
    }
    const current = new Map(items.map((item) => [hashKey(item.profileHash), item]));
    return gallery.ids.map((id) => current.get(id)).filter((item): item is HistoryItem => !!item);
  }, [gallery, items]);
  useEffect(() => {
    if (gallery && galleryImages.length === 0) {
      setGallery(null);
    }
  }, [gallery, galleryImages.length]);

  const gridVisible = focused && !covered && !gallery && !showTransferQueue && !pendingImport;
  const renderItem = useCallback(
    ({ item }: { item: HistoryItem }, category: string, active: boolean) => {
      const key = category + ':' + hashKey(item.profileHash);
      const save = activeSaves.get(getProfileId(item.type, hashKey(item.profileHash)));
      return (
        <HistoryListItem
          filter={filter}
          playAnimations={active && gridVisible}
          thumbnail={category === 'Image' && grid}
          allowPress={allowPress}
          onTag={onTag}
          time={item[sortField] || item.timestamp}
          previewRef={(node) => {
            if (node) {
              previewNodes.current.set(key, node);
              return () => {
                if (previewNodes.current.get(key) === node) {
                  previewNodes.current.delete(key);
                }
              };
            }
          }}
          onPreviewImage={openGallery}
          item={item}
          onCopy={handleItemPress}
          onShare={handleShare}
          onSave={handleSave}
          menuItems={
            isMultiSelectMode
              ? []
              : [
                  {
                    id: 'star',
                    label: item.starred ? t('history.unstar') : t('history.tabStarred'),
                    onPress: () => void handleToggleStar(item),
                  },
                  { id: 'select', label: t('history.select'), onPress: () => enterSelection(item) },
                  ...recordActions(item),
                  {
                    id: 'delete',
                    label: t('common.delete'),
                    destructive: true,
                    onPress: () => handlePreviewDelete(item),
                  },
                ]
          }
          onPress={isMultiSelectMode ? handleMultiSelectPress : showDetails}
          onDownload={historySyncEnabled ? handleDownload : undefined}
          onWordPick={setWordPickerText}
          showFullImage={showFullImage}
          showDebugInfo={isDebugMode && showHistoryDebugInfo}
          allowAutoDownload={active}
          enableHistorySync={historySyncEnabled}
          isMultiSelectMode={isMultiSelectMode}
          isSelected={selectedIds.has(hashKey(item.profileHash))}
          showImageCopyButton={config?.showImageCopyButton ?? false}
          saveProgress={save?.progress}
          onCancelSave={save ? () => save.abortController.abort() : undefined}
        />
      );
    },
    [
      openGallery,
      gridVisible,
      filter,
      grid,
      sortField,
      onTag,
      allowPress,
      showDetails,
      handleItemPress,
      handleShare,
      handleSave,
      handleToggleStar,
      handlePreviewDelete,
      t,
      recordActions,
      enterSelection,
      handleMultiSelectPress,
      handleDownload,
      showFullImage,
      isDebugMode,
      showHistoryDebugInfo,
      historySyncEnabled,
      isMultiSelectMode,
      selectedIds,
      config?.showImageCopyButton,
      activeSaves,
    ]
  );

  // 渲染空状态
  const filtered =
    !!searchText || filter.starred || !!filter.days || filter.untagged || !!filter.tags.length;
  const renderEmptyComponent = useCallback(() => {
    if (isLoading || (isSyncing && !historyError)) {
      return (
        <View style={styles.emptyContainer}>
          <ActivityIndicator color={theme.colors.primary} />
          <Text style={[styles.emptyDescription, { color: theme.colors.textSecondary }]}>
            {t('common.loading')}
          </Text>
        </View>
      );
    }
    if (historyError) {
      return (
        <View style={styles.emptyContainer}>
          <Text style={[styles.emptyTitle, { color: theme.colors.text }]}>
            {t('history.loadFailed')}
          </Text>
          <Text style={[styles.emptyDescription, { color: theme.colors.textSecondary }]}>
            {historyError}
          </Text>
          <TouchableOpacity onPress={() => void loadItems()} accessibilityRole="button">
            <Text style={{ color: theme.colors.primary }}>{t('common.retry')}</Text>
          </TouchableOpacity>
        </View>
      );
    }
    return (
      <View style={styles.emptyContainer}>
        <Text style={[styles.emptyTitle, { color: theme.colors.text }]}>{t('history.empty')}</Text>
        <Text style={[styles.emptyDescription, { color: theme.colors.textSecondary }]}>
          {filtered ? t('history.notFound') : t('history.emptyHint')}
        </Text>
        {filtered && (
          <TagButton name={t('history.clearFilters')} press={() => setFilter(blankFilter)} />
        )}
      </View>
    );
  }, [theme, filtered, t, isLoading, isSyncing, historyError, loadItems]);

  // 全选当前分类的项目
  const handleSelectAllInCurrentTab = useCallback(() => {
    const currentTabKey = tabRoutes[tabIndex]?.key;
    if (!currentTabKey) {
      return;
    }

    const currentTabItems = filteredItemsByTab[currentTabKey] || [];
    const currentTabIds = currentTabItems.map((item) => hashKey(item.profileHash));

    useHistoryStore.setState((state) => ({
      selectedIds: updateScopedSelection(state.selectedIds, currentTabIds, true),
    }));
  }, [tabRoutes, tabIndex, filteredItemsByTab]);

  // 取消全选当前分类的项目（保留其他分类的选中状态）
  const handleClearSelectionInCurrentTab = useCallback(() => {
    const currentTabKey = tabRoutes[tabIndex]?.key;
    if (!currentTabKey) {
      return;
    }

    const currentTabItems = filteredItemsByTab[currentTabKey] || [];
    const currentTabIds = currentTabItems.map((item) => hashKey(item.profileHash));

    useHistoryStore.setState((state) => ({
      selectedIds: updateScopedSelection(state.selectedIds, currentTabIds, false),
    }));
  }, [tabRoutes, tabIndex, filteredItemsByTab]);

  // 渲染每个 Tab 的内容
  const insetForControls = !wordPickerText && !keyboard;
  const glassSource = useRef<ViewInstance>(null);
  const [bottomSpace, setBottomSpace] = useState(66);
  const renderScene = useCallback(
    ({
      route,
      active,
    }: Parameters<React.ComponentProps<typeof HistoryCategoryPager>['renderScene']>[0]) => {
      if (route.key === 'Image' && loadingDisplaySettings) {
        return null;
      }
      const tabItems = filteredItemsByTab[route.key] || [];
      const activeListRef = active ? listRef : undefined;
      const sharedProps = {
        data: tabItems,
        onEndReached: active ? handleEndReached : undefined,
        onEndReachedThreshold: 0.5,
        ListEmptyComponent: renderEmptyComponent,
        refreshing: isRefreshing,
        syncing: active && isSyncing,
        onRefresh: historySyncEnabled ? () => handleIncrementalSync(true) : undefined,
      };
      const renderTabItem = (info: { item: HistoryItem }) => renderItem(info, route.key, active);
      return (
        <View
          ref={activeListRef ? sceneViewport : undefined}
          collapsable={false}
          style={styles.container}
        >
          <HistoryRecordList
            gallery={route.key === 'Image' && grid}
            bottomSpace={bottomSpace}
            jumpRef={active ? jumpRef : undefined}
            sortField={sortField}
            onDate={() => {
              if (allowPress()) {
                setPanel('dates');
              }
            }}
            {...sharedProps}
            ref={
              activeListRef
                ? (list) => {
                    activeListRef.current = list;
                  }
                : undefined
            }
            renderItem={renderTabItem}
          />
        </View>
      );
    },
    [
      bottomSpace,
      allowPress,
      grid,
      sortField,
      loadingDisplaySettings,
      filteredItemsByTab,
      renderItem,
      handleEndReached,
      renderEmptyComponent,
      isRefreshing,
      isSyncing,
      historySyncEnabled,
      handleIncrementalSync,
    ]
  );

  // 菜单项配置
  const menuItems = useMemo<MenuItemConfig[]>(() => {
    const items: MenuItemConfig[] = [
      {
        id: 'addImage',
        label: t('history.addImage'),
        onPress: handleImportImage,
      },
      {
        id: 'addFile',
        label: t('history.addFile'),
        onPress: handleImportFile,
      },
      {
        id: 'queue',
        label: t('transfer.title'),
        onPress: () => setShowTransferQueue(true),
      },
      {
        id: 'dates',
        label: t('history.date'),
        onPress: () => setPanel('dates'),
      },
      {
        id: 'grid',
        label: t(activeCategory === 'Image' && grid ? 'history.list' : 'history.grid'),
        onPress: () => {
          setGrid(activeCategory !== 'Image' || !grid);
          if (activeCategory !== 'Image') {
            selectPage.current?.(tabRoutes.findIndex((route) => route.key === 'Image'));
          }
        },
      },
      {
        id: 'showFullImage',
        label: t('history.showFullImage'),
        onPress: handleToggleFullImage,
        checked: showFullImage,
      },
      {
        id: 'sortBy',
        label: t('history.sortBy'),
        submenu: [
          {
            id: 'sortByTime',
            label: t('history.sortByTime'),
            onPress: () => handleSortChange('timestamp'),
            checked: sortField === 'timestamp',
          },
          {
            id: 'sortByAccess',
            label: t('history.sortByAccess'),
            onPress: () => handleSortChange('lastAccessed'),
            checked: sortField === 'lastAccessed',
          },
        ],
      },
    ];

    if (!isMultiSelectMode) {
      items.unshift({ id: 'select', label: t('history.select'), onPress: () => enterSelection() });
    }
    if (historySyncEnabled) {
      items.push({
        id: 'resync',
        label: isSyncing ? t('history.syncing') : t('history.resync'),
        onPress: handleResyncHistory,
        disabled: isSyncing,
      });
    }

    if (isDebugMode) {
      items.push({
        id: 'showDebugInfo',
        label: t('history.showDebugInfo'),
        onPress: handleToggleHistoryDebugInfo,
        checked: showHistoryDebugInfo,
      });
      items.push({
        id: 'addRandomRecords',
        label: t('history.addRandomRecords'),
        onPress: handleAddRandomRecords,
      });
    }

    items.push({
      id: 'clearAll',
      label: t('history.clearAll'),
      onPress: handleClearAll,
      destructive: true,
    });

    return items;
  }, [
    enterSelection,
    isMultiSelectMode,
    t,
    grid,
    activeCategory,
    tabRoutes,
    showFullImage,
    sortField,
    isDebugMode,
    showHistoryDebugInfo,
    isSyncing,
    historySyncEnabled,
    handleImportImage,
    handleImportFile,
    handleToggleFullImage,
    handleToggleHistoryDebugInfo,
    handleSortChange,
    handleResyncHistory,
    handleAddRandomRecords,
    handleClearAll,
  ]);

  const closeSheet = () => setPanel(undefined);
  const option = (label: string, action: () => void, danger = false) => (
    <HistoryOption key={label} label={label} action={action} danger={danger} />
  );
  const renderSheet = () => {
    if (!panel) {
      return null;
    }
    if (panel === 'tags') {
      return (
        <HistorySheet
          key={panel}
          title={t('history.tags')}
          scrollable={false}
          close={closeSheet}
          button={t('history.count', { count: visible.length })}
        >
          <TagFilter
            untagged={filter.untagged}
            toggleUntagged={() => patch({ untagged: !filter.untagged, tags: [] })}
            clear={() => patch({ tags: [], untagged: false })}
            tags={tags}
            selected={filter.tags}
            toggle={(name) => patch({ untagged: false, tags: toggleTag(filter.tags, name) })}
          />
        </HistorySheet>
      );
    }
    if (panel === 'dates') {
      const dayList = Array.from(
        new Set(visible.map((item) => startOfDay(item[sortField] || item.timestamp)))
      );
      return (
        <HistorySheet key={panel} title={t('history.date')} close={closeSheet}>
          <Text style={{ color: theme.colors.textSecondary }}>{t('history.range')}</Text>
          <View style={styles.choices}>
            {[0, 1, 7, 30].map((days) => (
              <TagButton
                key={days}
                name={days ? t('history.days', { count: days }) : t('history.tabAll')}
                active={filter.days === days}
                press={() => patch({ days })}
              />
            ))}
          </View>
          {dayList.map((day) =>
            option(new Date(day).toLocaleDateString(), () => jumpRef.current?.(day))
          )}
        </HistorySheet>
      );
    }
    if (panel === 'more') {
      return (
        <HistorySheet key={panel} title={t('common.moreOptions')} close={closeSheet}>
          {menuItems
            .filter(
              (item) => item.id !== 'select' && item.onPress && !item.disabled && !item.destructive
            )
            .map((item) => option(item.label, () => item.onPress?.()))}
        </HistorySheet>
      );
    }
    return (
      <MetadataEditor
        records={panel.edit}
        tags={tags}
        batch={panel.batch}
        close={(saved) => {
          closeSheet();
          if (saved && panel.batch) {
            exitMultiSelectMode();
          }
        }}
      />
    );
  };
  const sheet = renderSheet();
  if (isReorganizing && !pendingImport) {
    return (
      <View style={[styles.reorganizingContainer, { backgroundColor: theme.colors.surface }]}>
        <ActivityIndicator size="large" color={theme.colors.primary} />
        <Text style={[styles.reorganizingText, { color: theme.colors.text }]}>
          {t('history.reorganizing')}
        </Text>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={styles.container}
      enabled={searchOpen && focused && !panel}
      behavior="padding"
    >
      <SafeAreaView
        style={[styles.container, { backgroundColor: theme.colors.surface }]}
        edges={{
          top: true,
          left: true,
          right: true,
          bottom: false,
        }}
      >
        <BlurTargetView ref={glassSource} style={styles.container} collapsable={false}>
          <HistoryCategoryPager
            allowPressRef={allowPressRef}
            selectPageRef={selectPage}
            navigationState={{ index: tabIndex, routes: tabRoutes }}
            renderScene={renderScene}
            nativePaging={screenReaderEnabled}
            onIndexChange={setTabIndex}
            initialWidth={layout.width}
          />
          {(Platform.OS === 'android' || contentExtendsUnderTabBar()) && (
            <View
              pointerEvents="none"
              style={[
                styles.controls,
                { height: bottomSpace + (Platform.OS === 'android' ? 25 : 18) },
              ]}
            >
              <Svg width="100%" height="100%">
                <Defs>
                  <LinearGradient id="dockFade" x1="0%" y1="0%" x2="0%" y2="100%">
                    <Stop offset="0" stopColor={theme.colors.surface} stopOpacity={0} />
                    <Stop
                      offset="0.26"
                      stopColor={theme.colors.surface}
                      stopOpacity={Platform.OS === 'android' ? 0.36 : 0.56}
                    />
                    <Stop
                      offset="0.68"
                      stopColor={theme.colors.surface}
                      stopOpacity={Platform.OS === 'android' ? 0.71 : 0.83}
                    />
                    <Stop
                      offset="1"
                      stopColor={theme.colors.surface}
                      stopOpacity={Platform.OS === 'android' ? 0.96 : 0.94}
                    />
                  </LinearGradient>
                </Defs>
                <Rect width="100%" height="100%" fill="url(#dockFade)" />
              </Svg>
            </View>
          )}
        </BlurTargetView>
        {/* SafeAreaView 用外边距避让 iOS 导航栏，测量外层才能包含这段高度。 */}
        <View
          style={styles.controls}
          pointerEvents="box-none"
          onLayout={({ nativeEvent }) => setBottomSpace(Math.ceil(nativeEvent.layout.height))}
        >
          <SafeAreaView
            style={styles.dockArea}
            pointerEvents="box-none"
            edges={{
              top: false,
              left: false,
              right: false,
              bottom: insetForControls && contentExtendsUnderTabBar(),
            }}
          >
            <HistoryDock
              target={glassSource}
              routes={tabRoutes}
              index={tabIndex}
              imageLayout={
                activeCategory === 'Image'
                  ? { grid, toggle: () => setGrid((current) => !current) }
                  : undefined
              }
              counts={tabRoutes.map((route) => filteredItemsByTab[route.key].length)}
              select={(index) => selectPage.current?.(index)}
              filter={filter}
              patch={patch}
              search={searchOpen}
              toggleSearch={setSearchOpen}
              closeSearch={closeSearch}
              menu={menuItems}
              menuRef={menuButton}
              popup={setPopup}
              tags={() => setPanel('tags')}
              more={() => setPanel('more')}
              batch={
                isMultiSelectMode
                  ? {
                      count: chosen.length,
                      hidden: chosen.length - visibleSelection.length,
                      all: allSelected,
                      starred: allStarred,
                      selectAll: allSelected
                        ? handleClearSelectionInCurrentTab
                        : handleSelectAllInCurrentTab,
                      unselectHidden: () =>
                        useHistoryStore.setState({
                          selectedIds: new Set(
                            visibleSelection.map((item) => hashKey(item.profileHash))
                          ),
                        }),
                      star: batchStar,
                      tags: () => setPanel({ edit: chosen, batch: true }),
                      remove: handleBatchDelete,
                      exit: exitMultiSelectMode,
                    }
                  : undefined
              }
            />
          </SafeAreaView>
        </View>
        {popup && (
          <View
            style={StyleSheet.absoluteFill}
            onStartShouldSetResponder={() => true}
            accessible={false}
          />
        )}
        {!gallery && sheet}
        {/* 传输队列弹窗 */}
        <TransferQueueModal
          visible={showTransferQueue}
          onClose={() => setShowTransferQueue(false)}
          onRestoreAccessibilityFocus={restoreQueueFocus}
        />

        {/* 消息提示 */}
        {gallery ? (
          <HistoryImageViewer
            key={gallery.session}
            images={galleryImages}
            initialHash={gallery.initialHash}
            initialSource={gallery.source}
            measureSource={measurePreview}
            previewOffset={gallery.previewOffset}
            onClose={() => setGallery((current) => (current === gallery ? null : current))}
            onEdit={showDetails}
            onDelete={handlePreviewDelete}
            onStar={handleToggleStar}
            onSave={handleSave}
            onShare={handleShare}
            onCopy={config?.showImageCopyButton ? handleItemPress : undefined}
            onUpload={historySyncEnabled ? handleUpload : undefined}
            onDownload={historySyncEnabled ? handleDownload : undefined}
          >
            {sheet}
          </HistoryImageViewer>
        ) : (
          <MessageToast message={message} onMessageShown={clearMessage} />
        )}

        {pendingImport && <HistoryImportCard asset={pendingImport} onClose={closeImport} />}

        {/* 分词选择页面 */}
        {wordPickerText && (
          <TabBarSafeArea style={StyleSheet.absoluteFill}>
            <WordPickerScreen text={wordPickerText} onComplete={closeWordPicker} />
          </TabBarSafeArea>
        )}
      </SafeAreaView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  reorganizingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  reorganizingText: {
    marginTop: 16,
    fontSize: 16,
  },
  dockArea: { flex: 0 },
  controls: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  choices: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  emptyContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 80,
  },

  emptyTitle: {
    fontSize: 18,
    fontWeight: '600',
    marginBottom: 8,
  },
  emptyDescription: {
    fontSize: 15,
    textAlign: 'center',
  },
});

/**
 * Home Screen
 * 首页 - 显示当前剪贴板和同步状态
 */

import { runManualSync } from '@/services/sync/autoSyncPause';
import React, {
  useState,
  useRef,
  useMemo,
  useCallback,
  useEffect,
  useSyncExternalStore,
} from 'react';
import {
  View,
  type LayoutChangeEvent,
  type ViewInstance,
  Text,
  StyleSheet,
  ScrollView,
  type ScrollViewInstance,
  RefreshControl,
  TouchableOpacity,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import Ionicons from '@expo/vector-icons/Ionicons';
import { MoreHorizontal } from 'react-native-feather';
import { BlurTargetView } from 'expo-blur';
import { GlassPanel, type GlassTarget } from '@/components/GlassChrome';
import { SafeAreaView } from 'react-native-screens/experimental';
import { contentExtendsUnderTabBar } from '@/navigation/TabBarSafeArea';
import { clipboardMonitor } from '@/services/clipboard/ClipboardMonitor';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import * as DocumentPicker from 'expo-document-picker';
import { pickClipboardImage } from '@/screens/pickClipboardImage';
import { useTheme } from '@/hooks/useTheme';
import { useLocalClipboardStore } from '@/stores/localClipboardStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useClipboardSyncServiceStore } from '@/serviceState/ClipboardSyncState';
import { historyService } from '@/services/history/HistoryService';
import { compareHash } from '@/utils/clipboard/profileId';
import { MetadataEditor } from '@/components/MetadataEditor';
import type { HistoryChangeCallback } from '@/storage/HistoryStorage';
import { ClipboardContent, type HistoryItem } from '@/types/clipboard';
import { HistoryImageViewer } from '@/components/HistoryImageViewer';
import { measurePreviewSource } from '@/components/historyImagePreviewSource';
import { clipboardContentToItem, historyItemToContent } from '@/utils/clipboard/convert';
import {
  clipboardActionHeight,
  CurrentClipboardCard,
  type ClipboardImagePreview,
} from '@/components/CurrentClipboardCard';
import { MessageToast } from '@/components/MessageToast';
import { TopRightMenu, type MenuItemConfig } from '@/components/TopRightMenu';
import { WordPickerScreen } from '@/screens/WordPickerScreen';
import { useMessageStore } from '@/stores/messageStore';
import { useErrorStore } from '@/stores/errorStore';
import { type QuickTask, QuickLoadingPage } from '@/components/QuickLoadingPage';
import { NavigationCoveredContext, NavigationOverlay } from '@/components/NavigationOverlay';
import { contentFromCopiedFile } from '@/utils/clipboard/clipboardContentUtils';
import { CLIPBOARD_TEMP_DIR } from '@/utils/fileStorage';
import { throwIfAborted } from '@/utils/async';
import { createTempFileBatch } from '@/utils/file/createTempFileBatch';
import {
  setRemoteClipboard,
  uploadLocalClipboard,
  cancelClipboardTransfer,
  downloadRemoteClipboard,
} from '@/services/sync/ClipboardSyncActions';
import { getClipboardSyncService } from '@/services/sync/ClipboardSyncService';
import { isSameContent } from '@/services/sync/clipboardTransfer';
import type { ProgressInfo } from '@/types/progress';
import { ENABLE_BUILTIN_UPDATE } from '@/constants';
import { updateService } from '@/services/update';
import { useUpdateDialog } from '@/hooks/useUpdateDialog';

function UploadMenu({ items, target }: { items: MenuItemConfig[]; target: GlassTarget }) {
  const { theme } = useTheme();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { colors } = theme;
  return (
    <SafeAreaView
      edges={{ top: false, left: false, right: false, bottom: contentExtendsUnderTabBar() }}
      style={styles.uploadSafeArea}
      pointerEvents="box-none"
    >
      <TopRightMenu
        items={items}
        keepIconMounted
        horizontalHitSlop={0}
        accessibilityLabel={t('clipboard.upload') + ' · ' + t('common.moreOptions')}
        onVisibilityChange={setOpen}
        icon={
          <View pointerEvents="none" style={styles.uploadTarget}>
            <GlassPanel target={target} circular>
              {open ? (
                <Ionicons name="close-outline" size={21} color={colors.recordAction} />
              ) : (
                <MoreHorizontal width={23} height={23} stroke={colors.recordAction} />
              )}
            </GlassPanel>
          </View>
        }
      />
    </SafeAreaView>
  );
}

const sectionTopInset = 18;

const uploadLabels = {
  preparing: 'home.preparingUpload',
  copy: 'home.copyingFile',
  hash: 'history.hashingFile',
  history: 'home.savingToHistory',
  upload: 'home.uploadingFile',
} as const;

const subscribeLocalReads = (notify: () => void) => clipboardMonitor.reads.subscribe(notify);

/** 附件不能仅凭同名同大小或相同的长文本预览隐藏上传和复制入口。 */
function matchesRemoteClipboard(local: ClipboardContent | null, remote: ClipboardContent | null) {
  if (!local || !remote) {
    return false;
  }
  const hasHashes = local.profileHash && remote.profileHash;
  const inlineText = local.type === 'Text' && !local.hasData && !remote.hasData;
  return (Boolean(hasHashes) || inlineText) && isSameContent(local, remote);
}

/** 用协议摘要关联真实记录，避免上一份剪贴板的异步结果覆盖当前内容。 */
function useClipboardRecord(content: ClipboardContent | null | undefined) {
  const hash = content?.profileHash;
  const type = content?.type;
  const [record, setRecord] = useState<HistoryItem>();
  useEffect(() => {
    if (!hash) {
      setRecord(undefined);
      return;
    }
    let stale = false;
    const update: HistoryChangeCallback = (items, action) => {
      const item = items.findLast(
        (entry) => compareHash(entry.profileHash, hash) && entry.type === type
      );
      if (action !== 'clear' && !item) {
        return;
      }
      stale = true;
      setRecord(action === 'clear' || action === 'delete' || item?.isDeleted ? undefined : item);
    };
    historyService.addChangeCallback(update);
    void historyService
      .getItem(hash)
      .then((item) => {
        if (!stale) {
          setRecord(item && !item.isDeleted && item.type === type ? item : undefined);
        }
      })
      .catch(() => {
        if (!stale) {
          setRecord(undefined);
        }
      });
    return () => {
      stale = true;
      historyService.removeChangeCallback(update);
    };
  }, [hash, type]);
  return record && record.type === type && compareHash(record.profileHash, hash)
    ? record
    : undefined;
}
export function HomeScreen() {
  const covered = React.useContext(NavigationCoveredContext);
  const { theme } = useTheme();
  const { t } = useTranslation();
  const [refreshing, setRefreshing] = useState(false);
  const pickingUpload = useRef(false);
  const [fileUploadPayload, setFileUploadPayload] = useState<{
    uri: string;
    fileName: string;
    mimeType?: string | null;
  } | null>(null);
  const [uploadPreviewUri, setUploadPreviewUri] = useState<string>();
  const [wordPickerText, setWordPickerText] = useState<string | null>(null);
  const { error, setError, clearError } = useErrorStore();
  const { message, showMessage, clearMessage } = useMessageStore();

  const scrollView = useRef<ScrollViewInstance>(null);
  const glassSource = useRef<ViewInstance>(null);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [localSectionHeight, setLocalSectionHeight] = useState(0);
  const [localActionsHeight, setLocalActionsHeight] = useState(clipboardActionHeight);
  const handleLocalActionsLayout = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    setLocalActionsHeight(nativeEvent.layout.height);
  }, []);
  const [menuHeight, setMenuHeight] = useState(60);
  const previewSession = useRef(0);
  const [imagePreview, setImagePreview] = useState<
    (Omit<React.ComponentProps<typeof HistoryImageViewer>, 'onClose'> & { session: number }) | null
  >(null);
  const openImagePreview = ({ content, thumbnail, ...actions }: ClipboardImagePreview) => {
    if (!content.fileUri) {
      return;
    }
    const image = clipboardContentToItem(content, {
      profileHash: content.profileHash || content.fileUri,
    });
    const measureSource = () =>
      measurePreviewSource(thumbnail, scrollView.current?.getNativeScrollRef(), 14, 'contain');
    // 预览保留原始剪贴板数据，详情则使用下载或更新后的历史附件。
    const sourceContent = (item: HistoryItem) =>
      item === image ? content : historyItemToContent(item);
    setImagePreview({
      session: ++previewSession.current,
      images: [image],
      initialHash: image.profileHash,
      initialSource: measureSource(),
      measureSource,
      onSave: (item) => actions.onSave(sourceContent(item)),
      onShare: (item) => actions.onShare(sourceContent(item)),
      onCopy: actions.onCopy ? (item) => actions.onCopy?.(sourceContent(item)) : undefined,
    });
  };

  // 远程剪贴板状态由 ClipboardSyncService 维护，从 store 读取
  const remoteContent = useClipboardSyncServiceStore((s) => s.remoteContent);
  const loadingRemote = useClipboardSyncServiceStore((s) => s.loadingRemote);
  const downloadingRemote = useClipboardSyncServiceStore((s) => s.downloadingRemote);
  const downloadProgress = useClipboardSyncServiceStore((s) => s.downloadProgress);
  const uploadingClipboard = useClipboardSyncServiceStore((s) => s.uploadingClipboard);
  const uploadProgress = useClipboardSyncServiceStore((s) => s.uploadProgress);
  const [fileUploadProgress, setFileUploadProgress] = useState<{
    stage: keyof typeof uploadLabels;
    progress: ProgressInfo | null;
  } | null>(null);
  const syncError = useClipboardSyncServiceStore((s) => s.syncError);

  const { currentContent } = useLocalClipboardStore();
  // 系统清空剪贴板或读取失败时，本地卡片仍保留上次内容，不能据此隐藏复制。
  const missingLocalContent = useSyncExternalStore(
    subscribeLocalReads,
    () => clipboardMonitor.reads.lastReadMissingContent
  );
  const sameContent = matchesRemoteClipboard(currentContent, remoteContent);
  const hideUpload = sameContent && !syncError && !uploadingClipboard;
  const remoteRecord = useClipboardRecord(remoteContent);
  const localRecord = useClipboardRecord(currentContent);
  const [editing, setEditing] = useState<HistoryItem>();
  const previewRecord = [remoteRecord, localRecord].find((record) =>
    compareHash(record?.profileHash, imagePreview?.initialHash)
  );
  const { isLoaded, getActiveServer } = useSettingsStore();
  const { showUpdateDialog } = useUpdateDialog(showMessage);

  // 首页首次挂载后自动检查更新（默认每天一次）。
  useEffect(() => {
    if (!ENABLE_BUILTIN_UPDATE || !isLoaded) {
      return;
    }
    updateService
      .checkAutomatically()
      .then((result) => {
        if (result?.hasUpdate) {
          showUpdateDialog(result);
        }
      })
      .catch((error) => {
        if (!(error instanceof Error && error.name === 'AbortError')) {
          console.warn('[HomeScreen] Auto update check failed:', error);
        }
      });
  }, [isLoaded, showUpdateDialog]);

  const activeServer = getActiveServer();
  const bottomSpace = activeServer ? menuHeight : 0;
  const scrollBottomPadding = bottomSpace + 12;
  const toastBottom = currentContent ? scrollBottomPadding + localActionsHeight : bottomSpace;
  const showErrorCard = activeServer && error;
  // 默认各占半屏。本地放不下时只让出远程的留白，内容本身仍可撑开滚动区域。
  const midpoint = (viewportHeight - bottomSpace) / 2;
  const localSpace = sectionTopInset + localSectionHeight + scrollBottomPadding;
  // 分割线上移时让本地区域按内容测量，内容变短后才能回到中点。允许布局取整误差。
  const localFitsHalf = localSpace <= viewportHeight - midpoint + 1;
  const dividerPosition = localFitsHalf ? midpoint : viewportHeight - localSpace;
  const remoteMinHeight = Math.max(0, dividerPosition - sectionTopInset);

  // 复制远程内容到本地剪贴板
  const copyRemoteToLocal = async (content: ClipboardContent, logPrefix: string = '') => {
    await runManualSync(() => localClipboard.setClipboardContent(content, true));
    console.log(`[HomeScreen] ${logPrefix}Copy to local clipboard completed`);
  };

  // 处理上传文件
  const handleUploadFile = useCallback(async () => {
    if (pickingUpload.current || fileUploadPayload) {
      return;
    }
    pickingUpload.current = true;
    try {
      clearError();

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

      setFileUploadPayload({
        uri: asset.uri,
        fileName: asset.name || 'file',
        mimeType: asset.mimeType,
      });
    } catch (error) {
      console.error('[HomeScreen] Failed to pick file:', error);
      showMessage(t('home.pickFileFailed'), 'error');
    } finally {
      pickingUpload.current = false;
    }
  }, [clearError, fileUploadPayload, showMessage, t]);

  // 处理上传图片
  const handleUploadImage = useCallback(async () => {
    if (pickingUpload.current || fileUploadPayload) {
      return;
    }
    pickingUpload.current = true;
    try {
      clearError();

      const { canceled, asset } = await pickClipboardImage();
      if (canceled) {
        return;
      }

      if (!asset) {
        showMessage(t('home.noImageSelected'), 'error');
        return;
      }

      setFileUploadPayload({
        uri: asset.uri,
        fileName: asset.fileName,
        mimeType: asset.mimeType,
      });
    } catch (error) {
      console.error('[HomeScreen] Failed to pick image:', error);
      showMessage(t('home.pickImageFailed'), 'error');
    } finally {
      pickingUpload.current = false;
    }
  }, [clearError, fileUploadPayload, showMessage, t]);

  const fileBatch = useMemo(() => {
    if (fileUploadPayload) {
      return createTempFileBatch(fileUploadPayload, 'copy', CLIPBOARD_TEMP_DIR);
    }
    return null;
  }, [fileUploadPayload]);

  useEffect(
    () => () => {
      void fileBatch?.dispose();
    },
    [fileBatch]
  );

  const fileUploadTask = useCallback<QuickTask>(
    async (signal, onCancel) => {
      if (!fileBatch) {
        throw new Error(t('home.noFileToUpload'));
      }
      const report = (stage: keyof typeof uploadLabels, progress: ProgressInfo | null) => {
        if (!signal.aborted) {
          setFileUploadProgress({ stage, progress });
        }
      };
      setFileUploadProgress(null);
      await fileBatch.use(
        signal,
        async ([file]) => {
          report('hash', null);
          const content = await contentFromCopiedFile(
            file.uri,
            file.fileName,
            signal,
            undefined,
            (info) => report('hash', info)
          );
          throwIfAborted(signal);
          setUploadPreviewUri(content.fileUri);
          onCancel(() => cancelClipboardTransfer('upload', content));
          report('preparing', null);
          await setRemoteClipboard(content, signal, { onStage: report });
        },
        (info) => report('copy', info)
      );
    },
    [fileBatch, t]
  );

  const handleFileUploadComplete = useCallback(() => {
    setFileUploadPayload(null);
    setUploadPreviewUri(undefined);
    setFileUploadProgress(null);
  }, []);

  // 菜单项配置
  const menuItems = useMemo<MenuItemConfig[]>(
    () => [
      {
        id: 'uploadImage',
        label: t('home.uploadImage'),
        onPress: handleUploadImage,
        disabled: !!fileUploadPayload,
      },
      {
        id: 'uploadFile',
        label: t('home.uploadFile'),
        onPress: handleUploadFile,
        disabled: !!fileUploadPayload,
      },
    ],
    [handleUploadImage, handleUploadFile, fileUploadPayload, t]
  );

  // 下拉刷新：刷新本地 + 远程剪贴板内容，错误由 service 写入 errorStore
  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await getClipboardSyncService().refreshMonitor();
    } finally {
      setRefreshing(false);
    }
  };

  // 快速操作
  const handleUpload = async () => {
    try {
      clearError();

      console.log('[HomeScreen] Starting upload...');
      await runManualSync(() => uploadLocalClipboard(currentContent));
    } catch (error: unknown) {
      console.error('[HomeScreen] Upload exception:', error);
      const errorMessage = error instanceof Error ? error.message : t('home.cantUploadToServer');
      const normalizedMessage = errorMessage.toLowerCase();
      const isCanceled =
        (error instanceof Error && error.name === 'AbortError') ||
        normalizedMessage.includes('abort') ||
        normalizedMessage.includes('canceled') ||
        normalizedMessage.includes('cancelled');

      if (isCanceled) {
        return;
      }

      const errorObj = error instanceof Error ? (error as unknown as Record<string, unknown>) : {};
      const errorDetails =
        error instanceof Error && errorObj.response
          ? JSON.stringify((errorObj.response as Record<string, unknown>).data, null, 2)
          : errorMessage;
      console.log('[HomeScreen] Setting error details:', errorDetails);
      setError({
        title: t('home.uploadFailed'),
        message: errorDetails,
      });
      showMessage(t('home.uploadFailed'), 'error');
    }
  };

  // 取消剪贴板上传
  const handleCancelClipboardUpload = useCallback(() => {
    if (!uploadingClipboard || !currentContent) {
      return;
    }

    cancelClipboardTransfer('upload', currentContent);
    showMessage(t('home.cancelingUpload'), 'info');
  }, [uploadingClipboard, currentContent, showMessage]);

  const handleCopyError = async () => {
    if (error) {
      await localClipboard.copyText(`${error.title}\n\n${error.message}`);
      showMessage(t('home.errorCopied'), 'success');
    }
  };

  // 检查是否需要下载文件
  const needsDownload = useMemo(() => {
    if (!remoteContent) return false;
    return !!(remoteContent.hasData && remoteContent.fileName && !remoteContent.fileUri);
  }, [remoteContent]);

  // 下载远程剪贴板的文件数据
  const handleDownloadRemoteFile = async () => {
    if (!remoteContent || !needsDownload) return;
    try {
      await runManualSync(() => downloadRemoteClipboard(remoteContent));
    } catch (error) {
      console.error('[HomeScreen] Failed to download remote file:', error);
      showMessage(t('home.fileDownloadFailed'), 'error');
    }
  };

  // 取消下载
  const handleCancelDownload = useCallback(() => {
    if (remoteContent) {
      cancelClipboardTransfer('download', remoteContent);
    }
  }, [remoteContent]);

  return (
    <SafeAreaView
      edges={{
        top: true,
        left: true,
        right: true,
        bottom: !activeServer && contentExtendsUnderTabBar(),
      }}
      style={[styles.container, { backgroundColor: theme.colors.surface }]}
    >
      {syncError && (
        <View style={[styles.syncErrorBanner, { backgroundColor: theme.colors.errorBackground }]}>
          <View style={styles.syncErrorContent}>
            <Text style={[styles.syncErrorTitle, { color: theme.colors.errorTitle }]}>
              {syncError.title}
            </Text>
          </View>
        </View>
      )}
      <BlurTargetView ref={glassSource} style={styles.container} collapsable={false}>
        <ScrollView
          ref={scrollView}
          contentInsetAdjustmentBehavior="never"
          style={styles.scrollView}
          onLayout={({ nativeEvent }) => setViewportHeight(nativeEvent.layout.height)}
          contentContainerStyle={[styles.scrollContent, { paddingBottom: scrollBottomPadding }]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={theme.colors.primary}
            />
          }
        >
          {/* 当有服务器配置时显示远程和本地剪贴板 */}
          {activeServer ? (
            <>
              {/* 远程剪贴板 */}
              <View
                style={[
                  styles.section,
                  { minHeight: remoteMinHeight, borderBottomColor: theme.colors.recordLine },
                ]}
              >
                <CurrentClipboardCard
                  key={activeServer.id}
                  loading={loadingRemote}
                  clipboard={remoteContent}
                  record={remoteRecord}
                  isRemote={true}
                  onAction={handleDownloadRemoteFile}
                  acting={downloadingRemote}
                  actionProgress={downloadProgress}
                  onCancelAction={handleCancelDownload}
                  hideCopy={sameContent && !missingLocalContent}
                  onCopy={async (content) => {
                    try {
                      await copyRemoteToLocal(content, 'Manual copy: ');
                      showMessage(
                        content.type === 'Image'
                          ? t('clipboard.imageCopied')
                          : t('clipboard.copied'),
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
                  }}
                  onPreviewImage={openImagePreview}
                  onWordPick={setWordPickerText}
                />
              </View>

              {/* 本地剪贴板 */}
              <View
                style={localFitsHalf && styles.localSection}
                onLayout={({ nativeEvent }) => setLocalSectionHeight(nativeEvent.layout.height)}
              >
                <CurrentClipboardCard
                  clipboard={currentContent}
                  record={localRecord}
                  isRemote={false}
                  onActionsLayout={handleLocalActionsLayout}
                  onAction={hideUpload ? undefined : handleUpload}
                  acting={uploadingClipboard}
                  actionProgress={uploadProgress}
                  onCancelAction={handleCancelClipboardUpload}
                  onPreviewImage={openImagePreview}
                  onWordPick={setWordPickerText}
                />

                {/* 错误信息卡片 */}
                {error && (
                  <View
                    style={[
                      styles.errorCard,
                      {
                        backgroundColor: theme.colors.errorBackground,
                        borderColor: theme.colors.errorBorder,
                      },
                    ]}
                  >
                    <View style={styles.errorHeader}>
                      <Text style={[styles.errorTitle, { color: theme.colors.errorTitle }]}>
                        {error.title}
                      </Text>
                      <TouchableOpacity
                        style={[styles.copyButton, { backgroundColor: theme.colors.errorTitle }]}
                        onPress={handleCopyError}
                      >
                        <Text style={[styles.copyButtonText, { color: theme.colors.white }]}>
                          {t('home.copyError')}
                        </Text>
                      </TouchableOpacity>
                    </View>
                    <ScrollView style={styles.errorScrollView} nestedScrollEnabled={true}>
                      <Text style={[styles.errorText, { color: theme.colors.errorText }]}>
                        {error.message}
                      </Text>
                    </ScrollView>
                    <TouchableOpacity style={styles.dismissButton} onPress={() => clearError()}>
                      <Text style={[styles.dismissButtonText, { color: theme.colors.errorTitle }]}>
                        {t('common.close')}
                      </Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            </>
          ) : (
            <>
              <View
                style={[
                  styles.section,
                  styles.emptyState,
                  { borderBottomColor: theme.colors.recordLine },
                ]}
              >
                <Text style={[styles.emptyStateTitle, { color: theme.colors.text }]}>
                  {t('home.noServerTitle')}
                </Text>
                <Text style={[styles.emptyStateText, { color: theme.colors.textSecondary }]}>
                  {t('home.noServerDescription')}
                </Text>
              </View>
              <CurrentClipboardCard
                clipboard={currentContent}
                record={localRecord}
                isRemote={false}
                onActionsLayout={handleLocalActionsLayout}
                onPreviewImage={openImagePreview}
                onWordPick={setWordPickerText}
              />
            </>
          )}
        </ScrollView>
        {!imagePreview && (
          <View
            pointerEvents="none"
            style={[styles.toast, showErrorCard ? styles.toastTop : { bottom: toastBottom }]}
          >
            <MessageToast message={message} onMessageShown={clearMessage} />
          </View>
        )}
      </BlurTargetView>
      {activeServer && (
        <View
          pointerEvents="box-none"
          style={styles.uploadAnchor}
          onLayout={({ nativeEvent }) => setMenuHeight(Math.ceil(nativeEvent.layout.height))}
        >
          <UploadMenu items={menuItems} target={glassSource} />
        </View>
      )}

      {imagePreview && (
        <HistoryImageViewer
          key={imagePreview.session}
          {...imagePreview}
          onEdit={previewRecord ? () => setEditing(previewRecord) : undefined}
          onClose={() => setImagePreview((current) => (current === imagePreview ? null : current))}
        >
          {editing && (
            <MetadataEditor
              records={[editing]}
              handlers={imagePreview}
              close={() => setEditing(undefined)}
            />
          )}
        </HistoryImageViewer>
      )}

      {fileUploadPayload && (
        <NavigationOverlay
          onRequestClose={handleFileUploadComplete}
          onDismiss={handleFileUploadComplete}
        >
          <View style={[styles.fullScreenOverlay, { backgroundColor: theme.colors.backdrop }]}>
            <QuickLoadingPage
              direction="upload"
              task={fileUploadTask}
              covered={covered}
              loadingText={t(uploadLabels[fileUploadProgress?.stage ?? 'preparing'])}
              successText={t('home.uploadSuccess')}
              failureText={t('home.uploadFailed')}
              onComplete={handleFileUploadComplete}
              progress={fileUploadProgress?.progress ?? null}
              previewText={fileUploadPayload.fileName}
              previewImage={
                fileUploadPayload.mimeType?.startsWith('image/')
                  ? (uploadPreviewUri ?? fileUploadPayload.uri)
                  : undefined
              }
            />
          </View>
        </NavigationOverlay>
      )}

      {wordPickerText && (
        <WordPickerScreen text={wordPickerText} onComplete={() => setWordPickerText(null)} />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  fullScreenOverlay: {
    ...StyleSheet.absoluteFill,
  },
  syncErrorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  syncErrorContent: {
    flex: 1,
  },
  syncErrorTitle: {
    fontSize: 14,
    fontWeight: '600',
  },

  scrollView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: 20,
    paddingTop: sectionTopInset,
  },
  localSection: {
    flexGrow: 1,
  },
  section: {
    paddingBottom: 18,
    borderBottomWidth: StyleSheet.hairlineWidth,
    marginBottom: sectionTopInset,
  },
  uploadAnchor: {
    // 和历史页一样测量安全区外层，只在滚动末尾预留避让空间。
    position: 'absolute',
    right: 16,
    bottom: 0,
    paddingBottom: 12,
  },
  uploadSafeArea: { flex: 0 },
  toast: { position: 'absolute', left: 0, right: 0 },
  toastTop: { top: 12 },
  uploadTarget: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyState: {
    paddingTop: 16,
    marginBottom: 22,
    alignItems: 'center',
  },
  emptyStateTitle: {
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 8,
  },
  emptyStateText: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 22,
  },
  errorCard: {
    marginTop: 16,
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
  },
  errorHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  errorTitle: {
    fontSize: 16,
    fontWeight: '600',
  },
  copyButton: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  copyButtonText: {
    fontSize: 13,
    fontWeight: '600',
  },
  errorScrollView: {
    maxHeight: 200,
    marginBottom: 12,
  },
  errorText: {
    fontSize: 13,
    fontFamily: 'monospace',
    lineHeight: 18,
  },
  dismissButton: {
    alignSelf: 'flex-end',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  dismissButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
});

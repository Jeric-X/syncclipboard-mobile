/**
 * History List Item Component
 * 历史记录列表项组件
 */

import React, { useState, useContext, forwardRef, useMemo, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  Image,
  TouchableOpacity,
  Linking,
  type GestureResponderEvent,
} from 'react-native';
import { Copy, Download, Share, Link2, Scissors } from 'react-native-feather';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { hasImageAttachment, HistoryImageHitTarget } from './HistoryImageTile';
import { HistoryListPressContext } from './historyCategorySwipe';
import { StarIcon } from './StarIcon';
import { ClipboardTypeIcon } from './ClipboardTypeIcon';
import { useTheme } from '@/hooks/useTheme';
import { HistoryItem, isLocalFileReady } from '@/types/clipboard';
import { useTransferQueueStore } from '@/stores/transferQueueStore';
import NetInfo from '@react-native-community/netinfo';
import { getHistorySyncService } from '@/services/history/HistorySyncService';
import { getHistoryTransferQueue } from '@/services/history/HistoryTransferQueue';
import { getProfileId, formatSizeWithType, formatFileSize } from '@/utils';
import { useSettingsStore } from '@/stores';
import { useTranslation } from 'react-i18next';
import type { ProgressInfo } from 'native-util';

const ACTION_ICON_SIZE = 15;

interface HistoryListItemProps {
  item: HistoryItem;
  onCopy: (item: HistoryItem) => void;
  onShare: (item: HistoryItem) => void;
  onSave?: (item: HistoryItem) => void;
  onOpen?: (item: HistoryItem) => void;
  onLongPress: (item: HistoryItem) => void;
  onPress?: (item: HistoryItem) => void;
  onToggleStar?: (item: HistoryItem) => void;
  onDownload?: (item: HistoryItem) => void;
  onUpload?: (item: HistoryItem) => void;
  onWordPick?: (text: string) => void;
  previewRef?: React.Ref<View>;
  onPreviewImage?: (item: HistoryItem) => void;
  visibleForDownload?: boolean;
  thumbnail?: boolean;
  showFullImage?: boolean;
  showDebugInfo?: boolean;
  enableHistorySync?: boolean;
  isSelected?: boolean;
  isMultiSelectMode?: boolean;
  showImageCopyButton?: boolean;
  /** 当前正在保存的项的 profileHash */
  activeSaveHash?: string;
  /** 保存进度 */
  saveProgress?: ProgressInfo | null;
  /** 取消保存回调 */
  onCancelSave?: () => void;
}

export const HistoryListItem = forwardRef<object, HistoryListItemProps>(
  (
    {
      item,
      onCopy,
      onShare,
      onSave,
      onOpen,
      onLongPress,
      onPress,
      onToggleStar,
      onDownload,
      onUpload,
      onWordPick,
      previewRef,
      onPreviewImage,
      visibleForDownload = false,
      thumbnail = false,
      showFullImage = false,
      showDebugInfo = false,
      enableHistorySync = true,
      isSelected = false,
      isMultiSelectMode = false,
      showImageCopyButton = false,
      activeSaveHash,
      saveProgress,
      onCancelSave,
    },
    _ref
  ) => {
    const { theme } = useTheme();
    const allowsPress = useContext(HistoryListPressContext);
    const tap = (action?: () => void) => {
      if (action) {
        return (event: GestureResponderEvent) => {
          if (allowsPress(event)) {
            action();
          }
        };
      }
    };
    const { t } = useTranslation();
    const tasks = useTransferQueueStore((state) => state.tasks);
    const [failedImage, setFailedImage] = useState<{ item: HistoryItem; missing: boolean }>();
    const imageAvailable = !!item.fileUri && failedImage?.item !== item;
    const hasAttachment = !!item.fileUri && !(failedImage?.item === item && failedImage.missing);
    const handlePreviewError = () => setFailedImage({ item, missing: !hasImageAttachment(item) });
    const localFileReady = isLocalFileReady(item);

    // 响应式读取自动下载设置，变化时触发 effect 重新执行
    const imageAutoDownload = useSettingsStore(
      (state) => state.config?.historyImageAutoDownload ?? 'wifi'
    );

    // 已入队状态仅属于当前条目，遮挡或滚出视口时保留，避免覆盖用户的取消操作。
    const autoDownloadAttempt = useRef<AbortController | 'queued' | null>(null);
    useEffect(() => {
      return () => {
        const attempt = autoDownloadAttempt.current;
        if (attempt !== 'queued') {
          attempt?.abort();
        }
        autoDownloadAttempt.current = null;
      };
    }, [item.type, item.profileHash, imageAutoDownload, enableHistorySync, localFileReady]);

    useEffect(() => {
      if (!visibleForDownload) {
        const attempt = autoDownloadAttempt.current;
        if (attempt && attempt !== 'queued') {
          attempt.abort();
          autoDownloadAttempt.current = null;
        }
        return;
      }
      if (autoDownloadAttempt.current || item.type !== 'Image' || localFileReady) {
        return;
      }
      if (!enableHistorySync || imageAutoDownload === 'off') {
        return;
      }

      const doAutoDownload = async () => {
        const attempt = new AbortController();
        autoDownloadAttempt.current = attempt;
        let queued = false;

        try {
          const netInfo = await NetInfo.fetch();
          if (attempt.signal.aborted) {
            return;
          }
          const isWifiNow = netInfo.type === 'wifi';
          if (imageAutoDownload === 'wifi' && !isWifiNow) {
            return;
          }

          queued = await getHistorySyncService().enqueueTransfer('download', item, attempt.signal);
        } finally {
          if (autoDownloadAttempt.current === attempt) {
            autoDownloadAttempt.current = queued ? 'queued' : null;
          }
        }
      };
      void doAutoDownload().catch(() => {});
    }, [item, localFileReady, enableHistorySync, imageAutoDownload, visibleForDownload]);

    const profileId = getProfileId(item.type, item.profileHash);
    const activeTask = tasks.find(
      (t) => t.profileId === profileId && (t.status === 'running' || t.status === 'pending')
    );
    const isTransferring = !!activeTask;
    const transferProgress = activeTask?.progress || 0;
    const isUploadTask = activeTask?.type === 'upload';
    const bytesTransferred = activeTask?.bytesTransferred || 0;
    const totalBytes = activeTask?.totalBytes;

    const canDownload = item.type === 'Image' ? !hasAttachment : !localFileReady;
    const showDownload = enableHistorySync && !isTransferring && canDownload;
    const isSavingItem = activeSaveHash === item.profileHash;

    const handleCancelTransfer = () => {
      if (activeTask) {
        const queue = getHistoryTransferQueue();
        queue.cancelTask(activeTask.profileId, activeTask.type);
      }
    };

    const [imageDimensions, setImageDimensions] = useState<{
      width: number;
      height: number;
    } | null>(null);

    const getTypeLabel = (type: string): string => {
      switch (type) {
        case 'Text':
          return t('common.typeText');
        case 'Image':
          return t('common.typeImage');
        case 'File':
        case 'Group':
          return t('common.typeFile');
        default:
          return t('common.typeUnknown');
      }
    };

    const formatTime = (timestamp: number): string => {
      const now = Date.now();
      const diff = now - timestamp;

      if (diff < 60000) return t('common.timeJustNow');
      if (diff < 3600000) return t('common.timeMinutesAgo', { minutes: Math.floor(diff / 60000) });
      if (diff < 86400000) return t('common.timeHoursAgo', { hours: Math.floor(diff / 3600000) });
      if (diff < 604800000) return t('common.timeDaysAgo', { days: Math.floor(diff / 86400000) });

      const date = new Date(timestamp);
      return date.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    };

    const getPreviewText = (): string => {
      if (item.type === 'Text') {
        return item.text || '';
      }
      if (item.type === 'File') {
        // File: 无论 isLocalFileReady 为 true 还是 false 都显示 text
        return item.text || t('common.typeFile');
      }
      if (item.type === 'Group') {
        return item.text || t('common.typeFileGroup');
      }
      return '';
    };

    const previewText = getPreviewText();

    // 检测文本中的 URL
    const detectedUrl = useMemo(() => {
      if (item.type !== 'Text' || !item.text) return null;
      const urlRegex = /https?:\/\/[^\s<>"'()\]\[{}]+/i;
      const match = item.text.match(urlRegex);
      return match ? match[0] : null;
    }, [item.type, item.text]);

    const handlePress = isMultiSelectMode
      ? onPress
      : item.type === 'Image'
        ? onPreviewImage
        : undefined;
    if (thumbnail) {
      return (
        <HistoryImageHitTarget
          previewRef={previewRef}
          item={item}
          selected={isSelected}
          onPress={() => handlePress?.(item)}
          onLongPress={() => onLongPress(item)}
        />
      );
    }
    return (
      <Pressable
        onLongPress={tap(() => onLongPress(item))}
        onPress={tap(handlePress ? () => handlePress(item) : undefined)}
        style={({ pressed }) => [
          styles.touchable,
          isMultiSelectMode && styles.touchableMultiSelect,
          pressed && !isMultiSelectMode && { opacity: 0.7 },
        ]}
      >
        <View style={styles.itemRow}>
          {/* 多选模式勾选框 - 在 item 边框外 */}
          {isMultiSelectMode && (
            <View style={styles.checkboxContainer}>
              <Ionicons
                name={isSelected ? 'checkbox' : 'square-outline'}
                size={22}
                color={isSelected ? theme.colors.primary : theme.colors.textTertiary}
              />
            </View>
          )}
          <View
            style={[
              styles.container,
              {
                backgroundColor: theme.colors.surface,
                borderColor: isSelected ? theme.colors.primary : theme.colors.divider,
              },
              isSelected && styles.containerSelected,
            ]}
          >
            {/* 顶部内容区 */}
            <View style={styles.topContent}>
              {/* 左侧图标 */}
              <View style={styles.iconContainer}>
                <ClipboardTypeIcon
                  type={item.type}
                  fileName={item.text || item.dataName}
                  size={16}
                  color={theme.colors.primary}
                />
              </View>

              {/* 类型标签和时间 */}
              <Text
                style={[styles.typeLabel, styles.typeLabelSpacing, { color: theme.colors.primary }]}
              >
                {getTypeLabel(item.type)}
              </Text>

              {/* 时间戳 */}
              <Text
                style={[
                  styles.timestamp,
                  styles.timestampAlign,
                  { color: theme.colors.textSecondary },
                ]}
              >
                {formatTime(item.timestamp)}
              </Text>
            </View>

            {/* 缺图时只显示图片类型和状态，文件名往往是哈希。 */}
            {item.type !== 'Image' && (
              <Text
                style={[styles.previewText, { color: theme.colors.text }]}
                numberOfLines={10}
                ellipsizeMode="tail"
              >
                {previewText}
              </Text>
            )}

            {/* 图片预览 - 占据整个宽度（仅当有本地文件时显示） */}
            {item.type === 'Image' && imageAvailable && (
              <View ref={previewRef} collapsable={false} style={styles.imagePreviewContainer}>
                {showFullImage ? (
                  <Image
                    onError={handlePreviewError}
                    source={{ uri: item.fileUri }}
                    style={[
                      styles.imagePreview,
                      imageDimensions && imageDimensions.width > 0 && imageDimensions.height > 0
                        ? { aspectRatio: imageDimensions.width / imageDimensions.height }
                        : styles.imagePreviewLimited,
                    ]}
                    resizeMode="cover"
                    onLoad={(e) => {
                      const { width, height } = e.nativeEvent.source;
                      setImageDimensions({ width, height });
                    }}
                  />
                ) : (
                  <Image
                    onError={handlePreviewError}
                    source={{ uri: item.fileUri }}
                    style={[styles.imagePreview, styles.imagePreviewLimited]}
                    resizeMode="cover"
                  />
                )}
              </View>
            )}

            {/* 底部信息区 */}
            <View style={styles.bottomContent}>
              <View style={styles.metaInfo}>
                {item.size !== undefined && (
                  <Text style={[styles.metaText, { color: theme.colors.textTertiary }]}>
                    {formatSizeWithType(item.size, item.type)}
                  </Text>
                )}
                {/* 传输中状态 - 复用按钮显示取消 */}
                {enableHistorySync && isTransferring && (
                  <TouchableOpacity style={styles.syncBadge} onPress={tap(handleCancelTransfer)}>
                    <Ionicons
                      name="close-circle"
                      size={14}
                      color={theme.colors.error || '#F44336'}
                    />
                    <Text
                      style={[styles.syncBadgeText, { color: theme.colors.error || '#F44336' }]}
                    >
                      {transferProgress > 0
                        ? `${Math.round(transferProgress)}%${
                            totalBytes
                              ? ` (${formatFileSize(bytesTransferred)}/${formatFileSize(
                                  totalBytes
                                )})`
                              : ''
                          }`
                        : isUploadTask
                          ? t('history.cancelUpload')
                          : t('history.cancelDownload')}
                    </Text>
                  </TouchableOpacity>
                )}
                {/* 同步状态显示，仅当启用同步且不在传输中时显示 */}
                {enableHistorySync && !isTransferring && item.syncStatus !== undefined && (
                  <TouchableOpacity style={styles.syncBadge} onPress={tap(() => onUpload?.(item))}>
                    <Ionicons
                      name={
                        item.syncStatus === 1
                          ? 'cloud-done'
                          : item.syncStatus === 0
                            ? 'cloud-upload'
                            : 'cloud-download'
                      }
                      size={14}
                      color={
                        item.syncStatus === 1
                          ? theme.colors.success || '#4CAF50'
                          : theme.colors.textTertiary
                      }
                    />
                    <Text
                      style={[
                        styles.syncBadgeText,
                        {
                          color:
                            item.syncStatus === 1
                              ? theme.colors.success || '#4CAF50'
                              : theme.colors.textTertiary,
                        },
                      ]}
                    >
                      {item.syncStatus === 1
                        ? t('history.syncStatusSynced')
                        : item.syncStatus === 0
                          ? t('history.syncStatusLocalOnly')
                          : t('history.syncStatusPending')}
                    </Text>
                  </TouchableOpacity>
                )}
                {/* 兼容旧的 synced 字段，仅当启用同步且不在传输中时显示 */}
                {enableHistorySync &&
                  !isTransferring &&
                  item.syncStatus === undefined &&
                  item.synced !== undefined && (
                    <View style={styles.syncBadge}>
                      <Ionicons
                        name={item.synced ? 'cloud-done' : 'cloud-outline'}
                        size={14}
                        color={
                          item.synced
                            ? theme.colors.success || '#4CAF50'
                            : theme.colors.textTertiary
                        }
                      />
                      <Text
                        style={[
                          styles.syncBadgeText,
                          {
                            color: item.synced
                              ? theme.colors.success || '#4CAF50'
                              : theme.colors.textTertiary,
                          },
                        ]}
                      >
                        {item.synced
                          ? t('history.syncStatusSynced')
                          : t('history.syncStatusNotSynced')}
                      </Text>
                    </View>
                  )}
                {/* 未下载标识 - 本地文件未就绪（所有类型通用），仅当启用同步且不在传输中时显示 */}
                {showDownload && (
                  <TouchableOpacity
                    style={styles.syncBadge}
                    onPress={tap(() => onDownload?.(item))}
                    disabled={!onDownload}
                  >
                    <Ionicons
                      name="cloud-download-outline"
                      size={14}
                      color={onDownload ? theme.colors.primary : theme.colors.textTertiary}
                    />
                    <Text
                      style={[
                        styles.syncBadgeText,
                        {
                          color: onDownload ? theme.colors.primary : theme.colors.textTertiary,
                        },
                      ]}
                    >
                      {t('history.syncStatusNotDownloaded')}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
              <View style={styles.actionsRow}>
                {/* 收藏按钮 */}
                {onToggleStar && (
                  <TouchableOpacity
                    style={styles.actionButton}
                    onPress={tap(() => onToggleStar(item))}
                    hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
                  >
                    <StarIcon
                      size={ACTION_ICON_SIZE}
                      color={theme.colors.primary}
                      filled={!!item.starred}
                    />
                  </TouchableOpacity>
                )}
                {item.type === 'Text' && detectedUrl && (
                  <TouchableOpacity
                    style={styles.actionButton}
                    onPress={tap(() => Linking.openURL(detectedUrl))}
                    hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
                  >
                    <Link2
                      width={ACTION_ICON_SIZE}
                      height={ACTION_ICON_SIZE}
                      color={theme.colors.primary}
                    />
                  </TouchableOpacity>
                )}
                {item.type === 'Text' && onWordPick && item.text && (
                  <TouchableOpacity
                    style={styles.actionButton}
                    onPress={tap(() => onWordPick(item.text!))}
                    hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
                  >
                    <Scissors
                      width={ACTION_ICON_SIZE}
                      height={ACTION_ICON_SIZE}
                      color={theme.colors.primary}
                    />
                  </TouchableOpacity>
                )}
                {item.type === 'Text' && (
                  <TouchableOpacity
                    style={styles.actionButton}
                    onPress={tap(() => onCopy(item))}
                    hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
                  >
                    <Copy
                      width={ACTION_ICON_SIZE}
                      height={ACTION_ICON_SIZE}
                      color={theme.colors.primary}
                    />
                  </TouchableOpacity>
                )}
                {item.type === 'Image' && (
                  <>
                    {hasAttachment && onSave && (
                      <TouchableOpacity
                        style={styles.actionButton}
                        onPress={tap(isSavingItem ? onCancelSave : () => onSave(item))}
                        hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
                      >
                        {isSavingItem ? (
                          <Text
                            style={[styles.saveProgressText, { color: theme.colors.primary }]}
                            numberOfLines={1}
                          >
                            {`${Math.round((saveProgress?.progress ?? 0) * 100)}%`}
                          </Text>
                        ) : (
                          <Download width={15} height={15} color={theme.colors.primary} />
                        )}
                      </TouchableOpacity>
                    )}
                    {hasAttachment && (
                      <TouchableOpacity
                        style={styles.actionButton}
                        onPress={tap(() => onShare(item))}
                        hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
                      >
                        <Share width={15} height={15} color={theme.colors.primary} />
                      </TouchableOpacity>
                    )}
                    {imageAvailable && showImageCopyButton !== false && (
                      <TouchableOpacity
                        style={styles.actionButton}
                        onPress={tap(() => onCopy(item))}
                        hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
                      >
                        <Copy
                          width={ACTION_ICON_SIZE}
                          height={ACTION_ICON_SIZE}
                          color={theme.colors.primary}
                        />
                      </TouchableOpacity>
                    )}
                  </>
                )}
                {item.type === 'File' && (
                  <>
                    {item.fileUri && onOpen && (
                      <TouchableOpacity
                        style={styles.actionButton}
                        onPress={tap(() => onOpen(item))}
                        hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
                      >
                        <MaterialCommunityIcons
                          name="file-eye-outline"
                          size={15}
                          color={theme.colors.primary}
                        />
                      </TouchableOpacity>
                    )}
                    {item.fileUri && onSave && (
                      <TouchableOpacity
                        style={styles.actionButton}
                        onPress={tap(isSavingItem ? onCancelSave : () => onSave(item))}
                        hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
                      >
                        {isSavingItem ? (
                          <Text
                            style={[styles.saveProgressText, { color: theme.colors.primary }]}
                            numberOfLines={1}
                          >
                            {`${Math.round((saveProgress?.progress ?? 0) * 100)}%`}
                          </Text>
                        ) : (
                          <Download width={15} height={15} color={theme.colors.primary} />
                        )}
                      </TouchableOpacity>
                    )}
                    {localFileReady && (
                      <TouchableOpacity
                        style={styles.actionButton}
                        onPress={tap(() => onShare(item))}
                        hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
                      >
                        <Share width={15} height={15} color={theme.colors.primary} />
                      </TouchableOpacity>
                    )}
                  </>
                )}
                {item.type === 'Group' && (
                  <>
                    {item.fileUri && onSave && (
                      <TouchableOpacity
                        style={styles.actionButton}
                        onPress={tap(isSavingItem ? onCancelSave : () => onSave(item))}
                        hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
                      >
                        {isSavingItem ? (
                          <Text
                            style={[styles.saveProgressText, { color: theme.colors.primary }]}
                            numberOfLines={1}
                          >
                            {`${Math.round((saveProgress?.progress ?? 0) * 100)}%`}
                          </Text>
                        ) : (
                          <Download width={15} height={15} color={theme.colors.primary} />
                        )}
                      </TouchableOpacity>
                    )}
                  </>
                )}
              </View>
            </View>

            {/* 调试信息：profileHash */}
            {showDebugInfo && item.profileHash && (
              <View style={styles.debugRow}>
                <Text style={[styles.debugLabel, { color: theme.colors.textTertiary }]}>Hash:</Text>
                <Text style={[styles.debugValue, { color: theme.colors.textSecondary }]}>
                  {item.profileHash.substring(0, 16)}...
                </Text>
              </View>
            )}

            {/* 调试信息：fileUrl */}
            {showDebugInfo && item.fileUri && (
              <View style={styles.debugRow}>
                <Text style={[styles.debugLabel, { color: theme.colors.textTertiary }]}>URL:</Text>
                <Text
                  style={[
                    styles.debugValue,
                    styles.debugValueFlex,
                    { color: theme.colors.textSecondary },
                  ]}
                >
                  {item.fileUri}
                </Text>
              </View>
            )}

            {/* 调试信息：lastModified */}
            {showDebugInfo && item.lastModified !== undefined && (
              <View style={styles.debugRow}>
                <Text style={[styles.debugLabel, { color: theme.colors.textTertiary }]}>
                  LastModified:
                </Text>
                <Text style={[styles.debugValue, { color: theme.colors.textSecondary }]}>
                  {new Date(item.lastModified).toISOString()}
                </Text>
              </View>
            )}

            {/* 调试信息：lastAccessed */}
            {showDebugInfo && item.lastAccessed !== undefined && (
              <View style={styles.debugRow}>
                <Text style={[styles.debugLabel, { color: theme.colors.textTertiary }]}>
                  LastAccessed:
                </Text>
                <Text style={[styles.debugValue, { color: theme.colors.textSecondary }]}>
                  {new Date(item.lastAccessed).toISOString()}
                </Text>
              </View>
            )}

            {/* 调试信息：version */}
            {showDebugInfo && item.version !== undefined && (
              <View style={styles.debugRow}>
                <Text style={[styles.debugLabel, { color: theme.colors.textTertiary }]}>
                  Version:
                </Text>
                <Text style={[styles.debugValue, { color: theme.colors.textSecondary }]}>
                  {item.version}
                </Text>
              </View>
            )}
          </View>
        </View>
      </Pressable>
    );
  }
);

HistoryListItem.displayName = 'HistoryListItem';

const styles = StyleSheet.create({
  touchable: {
    marginHorizontal: 16,
    marginVertical: 4,
    borderRadius: 12,
  },
  touchableMultiSelect: {
    marginLeft: 8,
  },
  container: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'column',
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  containerSelected: {
    borderWidth: 2,
  },
  // 两种模式保持相同主轴，避免切换方向时复用旧的主轴尺寸缓存。
  itemRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  checkboxContainer: {
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 8,
    paddingTop: 12,
  },
  topContent: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  bottomContent: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  iconContainer: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 6,
    overflow: 'hidden',
  },
  imagePreviewContainer: {
    marginTop: 8,
    marginBottom: 4,
    borderRadius: 8,
    overflow: 'hidden',
    alignSelf: 'stretch',
  },
  imagePreview: {
    width: '100%',
  },
  imagePreviewLimited: {
    height: 180,
  },
  contentContainer: {
    flex: 1,
    marginLeft: 8,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  typeLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  typeLabelSpacing: {
    marginLeft: 8,
    marginRight: 8,
  },
  timestamp: {
    fontSize: 12,
  },
  timestampAlign: {
    flex: 1,
    textAlign: 'right',
  },
  previewText: {
    fontSize: 15,
    lineHeight: 20,
    marginBottom: 4,
  },

  metaInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  metaText: {
    fontSize: 12,
  },
  syncBadge: {
    marginLeft: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  syncBadgeText: {
    fontSize: 12,
    fontWeight: '500',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 6,
  },
  actionButton: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
  },
  progressContainer: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  progressOverlay: {
    position: 'absolute',
    bottom: -4,
  },
  progressText: {
    fontSize: 8,
    fontWeight: '600',
  },
  errorText: {
    fontSize: 10,
    marginLeft: 4,
    flex: 1,
  },
  actionButtonIcon: {
    fontSize: ACTION_ICON_SIZE,
  },
  saveProgressText: {
    fontSize: 11,
    fontWeight: '600',
  },
  debugRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 4,
    gap: 4,
  },
  debugLabel: {
    fontSize: 11,
    fontWeight: '500',
  },
  debugValue: {
    fontSize: 11,
    fontFamily: 'monospace',
  },
  debugValueFlex: {
    flex: 1,
  },
});

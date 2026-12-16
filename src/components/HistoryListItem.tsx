/**
 * History List Item Component
 * 历史记录列表项组件
 */

import React, { useState, forwardRef, useEffect, useRef } from 'react';
import { View, type ViewInstance, Text, StyleSheet, Pressable, Image } from 'react-native';
import { Copy, Download, Share } from 'react-native-feather';
import { TransferIndicator, currentTransfer } from './TransferIndicator';
import { displayContent } from './historyBrowse';
import { Ionicons } from '@expo/vector-icons';
import { hasImageAttachment, HistoryImageHitTarget } from './HistoryImageTile';
import { StarIcon } from './StarIcon';
import { ClipboardBadge } from './ClipboardBadge';
import { useTheme } from '@/hooks/useTheme';
import { HistoryItem, isLocalFileReady } from '@/types/clipboard';
import { useTransferQueueStore } from '@/stores/transferQueueStore';
import NetInfo from '@react-native-community/netinfo';
import { getHistorySyncService } from '@/services/history/HistorySyncService';
import { getHistoryTransferQueue } from '@/services/history/HistoryTransferQueue';
import { getProfileId } from '@/utils';
import { useSettingsStore } from '@/stores';
import { useTranslation } from 'react-i18next';
import type { ProgressInfo } from 'native-util';

interface HistoryListItemProps {
  item: HistoryItem;
  allowPress?: () => boolean;
  onTag?: (tag: string) => void;
  time?: number;
  onCopy: (item: HistoryItem) => void;
  onShare: (item: HistoryItem) => void;
  onSave?: (item: HistoryItem) => void;
  onLongPress: (item: HistoryItem) => void;
  onPress?: (item: HistoryItem) => void;
  onDownload?: (item: HistoryItem) => void;
  onWordPick?: (text: string) => void;
  previewRef?: React.Ref<ViewInstance>;
  onPreviewImage?: (item: HistoryItem) => void;
  thumbnail?: boolean;
  showFullImage?: boolean;
  showDebugInfo?: boolean;
  enableHistorySync?: boolean;
  allowAutoDownload?: boolean;
  isSelected?: boolean;
  isMultiSelectMode?: boolean;
  showImageCopyButton?: boolean;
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
      onSave,
      onTag,
      allowPress,
      time,
      onShare,
      onLongPress,
      onPress,
      onDownload,
      previewRef,
      onPreviewImage,
      thumbnail = false,
      showFullImage = false,
      showDebugInfo = false,
      enableHistorySync = true,
      allowAutoDownload = true,
      isSelected = false,
      isMultiSelectMode = false,
      showImageCopyButton = false,
      saveProgress,
      onCancelSave,
    },
    _ref
  ) => {
    const { theme } = useTheme();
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

    // 组件挂载或 item/设置 变化时触发自动下载（FlashList 复用场景）
    const canAutoDownload = enableHistorySync && allowAutoDownload && imageAutoDownload !== 'off';
    const autoDownloadAttempt = useRef<AbortController | null>(null);
    useEffect(() => {
      return () => {
        autoDownloadAttempt.current?.abort();
        autoDownloadAttempt.current = null;
      };
    }, [item.type, item.profileHash, imageAutoDownload, canAutoDownload, localFileReady]);

    useEffect(() => {
      if (autoDownloadAttempt.current || item.type !== 'Image' || localFileReady) {
        return;
      }
      if (!canAutoDownload) {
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
          if (!queued && autoDownloadAttempt.current === attempt) {
            autoDownloadAttempt.current = null;
          }
        }
      };
      void doAutoDownload().catch(() => {});
    }, [item, localFileReady, canAutoDownload, imageAutoDownload]);

    const profileId = getProfileId(item.type, item.profileHash);
    const activeTask = currentTransfer(tasks, profileId);
    const isTransferring = !!activeTask;
    const canDownload = item.type === 'Image' ? !hasAttachment : !localFileReady;
    const showDownload = enableHistorySync && !isTransferring && canDownload;
    const isSavingItem = !!saveProgress;
    const showSavePercentage =
      saveProgress != null && saveProgress.totalBytes > 0 && saveProgress.progress >= 0;
    const saveLabel = showSavePercentage ? `${Math.round(saveProgress.progress * 100)}%` : '…';

    const handleCancelTransfer = () => {
      if (activeTask) {
        const queue = getHistoryTransferQueue();
        queue.cancelTask(activeTask.profileId, activeTask.type);
      }
    };

    const c = theme.colors;
    const image = item.type === 'Image';
    const tap = isMultiSelectMode ? onPress : image ? onPreviewImage : onPress;
    const guard = (run: () => void) => () => {
      if (allowPress?.() !== false) {
        run();
      }
    };
    const hold = guard(() => onLongPress(item));
    const open = guard(() => tap?.(item));
    if (thumbnail) {
      return (
        <HistoryImageHitTarget
          previewRef={previewRef}
          item={item}
          selected={isSelected}
          onPress={open}
          onLongPress={hold}
        />
      );
    }
    const value = displayContent(item) || t(image ? 'common.typeImage' : 'common.typeFile');
    const share = item.type === 'File' || (image && !showImageCopyButton);
    const group = item.type === 'Group';
    const Icon = showDownload || group ? Download : share ? Share : Copy;
    const act = showDownload ? onDownload : group ? onSave : share ? onShare : onCopy;
    const action = showDownload
      ? t('clipboard.download')
      : group
        ? t('clipboard.save')
        : share
          ? t('clipboard.share')
          : t('common.copy');
    const date = new Date(time ?? item.timestamp);
    const stamp =
      String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
    const tags = item.tags ?? [];
    const large = image && imageAvailable && showFullImage;
    const picture = (
      <View
        ref={previewRef}
        collapsable={false}
        style={[large ? styles.large : styles.tile, { backgroundColor: c.background }]}
      >
        <Image
          source={{ uri: item.fileUri }}
          onError={handlePreviewError}
          style={StyleSheet.absoluteFill}
          resizeMode={large ? 'contain' : 'cover'}
        />
      </View>
    );
    const quick = () => {
      if (isMultiSelectMode) {
        return (
          <Ionicons
            name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
            size={23}
            color={isSelected ? c.primary : c.textTertiary}
          />
        );
      }
      if (activeTask) {
        return <TransferIndicator task={activeTask} onCancel={guard(handleCancelTransfer)} />;
      }
      if (isSavingItem) {
        return (
          <Pressable style={styles.action} onPress={guard(() => onCancelSave?.())}>
            <Text style={{ color: c.primary }}>{saveLabel}</Text>
          </Pressable>
        );
      }
      if (canDownload && !showDownload) {
        return null;
      }
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action}
          style={styles.action}
          onPress={guard(() => act?.(item))}
          onLongPress={hold}
        >
          <Icon width={19} height={19} stroke={c.primary} />
        </Pressable>
      );
    };
    return (
      <Pressable
        accessible={false}
        style={({ pressed }) => [
          styles.row,
          { backgroundColor: pressed || isSelected ? c.primary + '10' : c.surface },
        ]}
        onPress={open}
        onLongPress={hold}
      >
        <Pressable onPress={open} onLongPress={hold}>
          {image && imageAvailable && !large ? (
            picture
          ) : (
            <ClipboardBadge item={item} fileName={value} />
          )}
        </Pressable>
        <View style={[styles.line, { borderColor: c.divider }]}>
          <View style={styles.content}>
            <Pressable onPress={open} onLongPress={hold}>
              {large && picture}
              <View style={styles.horizontal}>
                <Text
                  numberOfLines={item.title ? 1 : 2}
                  style={[
                    styles.content,
                    styles.text,
                    item.title ? styles.strong : null,
                    { color: c.text },
                  ]}
                >
                  {item.title || value}
                </Text>
                {item.starred && <StarIcon size={14} color={c.warning} filled />}
                <Text style={[styles.small, { color: c.textTertiary }]}>{stamp}</Text>
              </View>
              {!!item.title && (
                <Text numberOfLines={1} style={[styles.preview, { color: c.textSecondary }]}>
                  {value}
                </Text>
              )}
              {showDebugInfo && (
                <Text style={[styles.small, { color: c.textTertiary }]} selectable>
                  {[
                    item.profileHash,
                    item.fileUri,
                    'v' + item.version,
                    item.syncStatus,
                    new Date(item.lastModified).toLocaleString(),
                    new Date(item.lastAccessed).toLocaleString(),
                  ]
                    .filter((v) => v != null)
                    .join(' · ')}
                </Text>
              )}
            </Pressable>
            {!!tags.length && (
              <View style={[styles.horizontal, styles.tags]}>
                {tags.slice(0, 2).map((tag) => (
                  <Pressable
                    key={tag}
                    onLongPress={hold}
                    onPress={guard(() => (isMultiSelectMode ? onPress?.(item) : onTag?.(tag)))}
                    style={[styles.tag, { backgroundColor: c.primary + '13' }]}
                  >
                    <Text numberOfLines={1} style={[styles.small, { color: c.primary }]}>
                      {tag}
                    </Text>
                  </Pressable>
                ))}
                {tags.length > 2 && (
                  <Text style={[styles.small, { color: c.textSecondary }]}>+{tags.length - 2}</Text>
                )}
              </View>
            )}
          </View>
          <View style={styles.action}>{quick()}</View>
        </View>
      </Pressable>
    );
  }
);
HistoryListItem.displayName = 'HistoryListItem';
const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, gap: 12 },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 11,
    paddingRight: 4,
    minHeight: 64,
  },
  horizontal: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tile: {
    width: 37,
    height: 37,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 11,
    overflow: 'hidden',
  },
  large: { width: '100%', height: 180, overflow: 'hidden', borderRadius: 14, marginBottom: 7 },
  text: { fontSize: 16, lineHeight: 22 },
  strong: { fontWeight: '600' },
  preview: { fontSize: 14, lineHeight: 20, marginTop: 2 },
  tags: { marginTop: 6 },
  tag: { maxWidth: '40%', borderRadius: 7, paddingHorizontal: 7, paddingVertical: 3 },
  content: { flex: 1 },
  small: { fontSize: 12, fontVariant: ['tabular-nums'] },
  action: { minWidth: 46, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
});

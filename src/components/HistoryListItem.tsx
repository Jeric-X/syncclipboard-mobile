/**
 * History List Item Component
 * 历史记录列表项组件
 */

import React, { useState, forwardRef, useEffect, useRef } from 'react';
import {
  View,
  Keyboard,
  Platform,
  type ViewInstance,
  Text,
  StyleSheet,
  Pressable,
  Image,
} from 'react-native';
import { MenuView, type MenuComponentRef } from '@react-native-menu/menu';
import type { MenuItemConfig } from './TopRightMenu';
import { Copy, Download, Share } from 'react-native-feather';
import { TransferIndicator, currentTransfer } from './TransferIndicator';
import { Image as ExpoImage } from 'expo-image';
import { displayContent, isLink, type BrowseFilter } from './historyBrowse';
import { Ionicons } from '@expo/vector-icons';
import { hasImageAttachment } from './HistoryImageTile';
import { StarIcon } from './StarIcon';
import { ClipboardBadge, clipboardBadgeFrame } from './ClipboardBadge';
import { useTheme } from '@/hooks/useTheme';
import { HistoryItem, isLocalFileReady } from '@/types/clipboard';
import { useTransferQueueStore } from '@/stores/transferQueueStore';
import NetInfo from '@react-native-community/netinfo';
import { getHistorySyncService } from '@/services/history/HistorySyncService';
import { getHistoryTransferQueue } from '@/services/history/HistoryTransferQueue';
import { formatFileSize } from '@/utils/textUtils';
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
  menuItems: MenuItemConfig[];
  onPress?: (item: HistoryItem) => void;
  onDownload?: (item: HistoryItem) => void;
  onWordPick?: (text: string) => void;
  previewRef?: React.Ref<ViewInstance>;
  onPreviewImage?: (item: HistoryItem) => void;
  thumbnail?: boolean;
  playAnimations?: boolean;
  filter?: BrowseFilter;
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
      menuItems,
      onPress,
      onDownload,
      previewRef,
      onPreviewImage,
      thumbnail = false,
      playAnimations = false,
      filter,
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
    const anchor = useRef<MenuComponentRef>(null);
    const hold = guard(() => {
      if (isMultiSelectMode) {
        onPress?.(item);
        return;
      }
      if (Platform.OS === 'android') {
        anchor.current?.show();
      }
    });
    const open = guard(() => tap?.(item));
    const value = displayContent(item) || t(image ? 'common.typeImage' : 'common.typeFile');
    const share = item.type === 'File' || (image && !showImageCopyButton);
    const group = item.type === 'Group';
    const Icon = showDownload || group ? Download : share ? Share : Copy;
    const act = showDownload ? onDownload : group ? onSave : share ? onShare : onCopy;
    const quickId = showDownload ? 'download' : group ? 'save' : share ? 'share' : 'copy';
    const action = t(quickId === 'copy' ? 'common.copy' : `clipboard.${quickId}`);
    const withMenu = (content: React.ReactElement) => {
      if (isMultiSelectMode || !menuItems.length) {
        return content;
      }
      const quickVisible =
        !thumbnail && !activeTask && !isSavingItem && (!canDownload || showDownload);
      const choices = menuItems.filter(({ id }) => {
        if (quickVisible && id === quickId) {
          return false;
        }
        if (activeTask && (id === 'download' || id === 'upload')) {
          return false;
        }
        return !isSavingItem || id !== 'save';
      });
      const android = Platform.OS === 'android';
      const menu = (
        <MenuView
          key={item.profileHash}
          ref={anchor}
          shouldOpenOnLongPress
          preferredMenuElementOrder="fixed"
          themeVariant={theme.isDark ? 'dark' : 'light'}
          style={android ? StyleSheet.absoluteFill : undefined}
          actions={choices.map((entry) => ({
            id: entry.id,
            title: entry.label,
            attributes: { destructive: entry.destructive },
          }))}
          onOpenMenu={() => Keyboard.dismiss()}
          onPressAction={({ nativeEvent }) =>
            choices.find((entry) => entry.id === nativeEvent.event)?.onPress?.()
          }
        >
          {!android && content}
        </MenuView>
      );
      // Android 的原生菜单拦截子视图点击，单独放在行后，由长按触发。
      return android ? (
        <View>
          <View
            pointerEvents="none"
            importantForAccessibility="no-hide-descendants"
            style={StyleSheet.absoluteFill}
          >
            {menu}
          </View>
          {content}
        </View>
      ) : (
        menu
      );
    };
    const date = new Date(time ?? item.timestamp);
    const stamp =
      String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
    const tags = item.tags ?? [];
    const title = item.title || value;
    const plain = !item.title && item.type === 'Text' && !isLink(item);
    const scope = filter?.scope;
    const words = filter?.query.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
    const match = (text: string, field: BrowseFilter['scope']) => {
      if (!words.length || (scope !== 'any' && scope !== field)) {
        return text;
      }
      const lower = text.toLowerCase();
      const parts: React.ReactNode[] = [];
      let offset = 0;
      while (offset < text.length && parts.length < 40) {
        let next = text.length,
          length = 0;
        for (const word of words) {
          const start = lower.indexOf(word, offset);
          if (start < 0 || start > next) {
            continue;
          }
          if (start < next || word.length > length) {
            next = start;
            length = word.length;
          }
        }
        parts.push(text.slice(offset, next));
        if (!length) {
          return parts;
        }
        parts.push(
          <Text key={next} style={{ backgroundColor: c.recordHighlight }}>
            {text.slice(next, next + length)}
          </Text>
        );
        offset = next + length;
      }
      parts.push(text.slice(offset));
      return parts;
    };
    const field = item.type === 'Text' ? 'body' : 'filename';
    const named = match(title, item.title ? 'title' : field);
    if (thumbnail) {
      return withMenu(
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityState={{ selected: isSelected }}
          onPress={open}
          onLongPress={hold}
          style={({ pressed }) => pressed && styles.pressed}
        >
          <View
            ref={previewRef}
            collapsable={false}
            style={[styles.square, { backgroundColor: c.background }]}
          >
            {imageAvailable ? (
              <ExpoImage
                source={{ uri: item.fileUri }}
                recyclingKey={item.fileUri}
                contentFit="cover"
                style={StyleSheet.absoluteFill}
                autoplay={playAnimations}
                enforceEarlyResizing
                onError={handlePreviewError}
              />
            ) : (
              <Ionicons
                name={showDownload ? 'cloud-download-outline' : 'image-outline'}
                size={29}
                color={c.recordImage}
              />
            )}
            {item.starred && !isMultiSelectMode && (
              <View
                pointerEvents="none"
                style={[styles.starBadge, { backgroundColor: c.backdrop }]}
              >
                <StarIcon size={14} color={c.white} />
              </View>
            )}
            {isMultiSelectMode && (
              <View style={[styles.check, { backgroundColor: c.surface }]}>
                <Ionicons
                  name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
                  size={24}
                  color={isSelected ? c.recordAction : c.textTertiary}
                />
              </View>
            )}
            {activeTask && (
              <View pointerEvents="none" style={[styles.progress, { backgroundColor: c.surface }]}>
                <TransferIndicator task={activeTask} />
              </View>
            )}
          </View>
        </Pressable>
      );
    }
    const simple = !item.title && !tags.length;
    const detail = () => {
      if (isLink(item)) {
        return value.trim().split(/[/?#]/, 3)[2]?.split('@').pop() || t('history.tabLink');
      }
      if (item.type === 'Text') {
        // 按 Unicode 码点计数，避免把代理对拆成两个字符。
        let count = value.length;
        for (let i = 0; i < value.length; i++) {
          if ((value.codePointAt(i) ?? 0) > 0xffff) {
            count--;
            i++;
          }
        }
        return t('history.characters', { count });
      }
      const ext = /\.([a-z0-9]{1,8})$/i.exec(value)?.[1].toUpperCase();
      const type =
        item.type === 'Group'
          ? t('common.typeFileGroup')
          : image
            ? t('common.typeImage')
            : t('common.typeFile');
      return [ext || type, item.size ? formatFileSize(item.size) : ''].filter(Boolean).join(' · ');
    };
    const priority = (tag: string) => {
      const selected = filter?.tags.includes(tag) ? 1 : 0;
      const searchTags = scope === 'tags' || scope === 'any';
      const found = searchTags && words.some((word) => tag.toLowerCase().includes(word));
      return selected + (found ? 2 : 0);
    };
    const sorted =
      words.length || filter?.tags.length
        ? [...tags].sort((a, b) => priority(b) - priority(a))
        : tags;
    const large = image && imageAvailable && showFullImage;
    const picture = (
      <View
        ref={previewRef}
        collapsable={false}
        style={[large ? styles.large : clipboardBadgeFrame, { backgroundColor: c.background }]}
      >
        <Image
          source={{ uri: item.fileUri }}
          onError={handlePreviewError}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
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
          <Icon width={18} height={18} stroke={c.recordSecondary} strokeWidth={1.8} />
        </Pressable>
      );
    };
    return withMenu(
      <Pressable
        accessible={false}
        style={({ pressed }) => [
          styles.row,
          { backgroundColor: pressed || isSelected ? c.primary + '10' : c.surface },
        ]}
        onPress={open}
        onLongPress={hold}
      >
        <Pressable style={styles.leading} onPress={open} onLongPress={hold}>
          {image && imageAvailable && !large ? picture : <ClipboardBadge item={item} />}
        </Pressable>
        <View style={styles.line}>
          <View style={[styles.entry, { borderColor: c.recordLine }, image && styles.photoEntry]}>
            <Pressable onPress={open} onLongPress={hold}>
              {large && picture}
              <View style={styles.headline}>
                <Text
                  numberOfLines={plain ? 2 : 1}
                  style={[
                    styles.content,
                    styles.text,
                    plain ? null : styles.strong,
                    { color: c.recordInk },
                  ]}
                >
                  {named}
                </Text>
                {item.starred && (
                  <View style={styles.favorite}>
                    <StarIcon size={14} color={c.recordAction} />
                  </View>
                )}
                {!simple && (
                  <Text
                    style={[
                      styles.small,
                      styles.time,
                      !plain && styles.strong,
                      { color: c.recordSecondary },
                    ]}
                  >
                    {stamp}
                  </Text>
                )}
              </View>
              {simple && (
                <Text numberOfLines={1} style={[styles.info, { color: c.recordSecondary }]}>
                  {stamp} · {detail()}
                </Text>
              )}
              {!!item.title && (
                <Text numberOfLines={1} style={[styles.preview, { color: c.recordSecondary }]}>
                  {match(value, field)}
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
                {sorted.slice(0, 2).map((tag) => (
                  <Pressable
                    key={tag}
                    onLongPress={hold}
                    onPress={guard(() => (isMultiSelectMode ? onPress?.(item) : onTag?.(tag)))}
                    hitSlop={{ top: 5, bottom: 6 }}
                    style={[
                      styles.tag,
                      {
                        backgroundColor: c.recordTagFill,
                        borderColor: filter?.tags.includes(tag) ? c.recordTag : c.transparent,
                      },
                    ]}
                  >
                    <Text numberOfLines={1} style={[styles.small, { color: c.recordTag }]}>
                      {match(tag, 'tags')}
                    </Text>
                  </Pressable>
                ))}
                {tags.length > 2 && (
                  <Text
                    style={[
                      styles.small,
                      styles.more,
                      { color: c.recordSecondary, backgroundColor: c.background },
                    ]}
                  >
                    +{tags.length - 2}
                  </Text>
                )}
              </View>
            )}
          </View>
          <View style={[styles.action, styles.trailing]}>{quick()}</View>
        </View>
      </Pressable>
    );
  }
);
HistoryListItem.displayName = 'HistoryListItem';
const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingLeft: 16,
    paddingRight: 8,
    gap: 12,
  },
  leading: { marginTop: 14 },
  info: { fontSize: 12, lineHeight: 17, marginTop: 5, fontVariant: ['tabular-nums'] },
  headline: { flexDirection: 'row', alignItems: 'flex-start', gap: 5 },
  time: { lineHeight: 21 },
  favorite: { height: 22, justifyContent: 'center' },
  pressed: { opacity: 0.65 },
  square: {
    aspectRatio: 1,
    borderRadius: 10,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  check: { position: 'absolute', top: 7, right: 7, borderRadius: 12 },
  progress: { position: 'absolute', bottom: 6, right: 6, borderRadius: 9 },
  starBadge: { position: 'absolute', left: 6, top: 6, borderRadius: 12, padding: 4 },
  line: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    flex: 1,
    minHeight: 56,
  },
  horizontal: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  large: {
    width: '100%',
    aspectRatio: 1.6,
    maxHeight: 240,
    overflow: 'hidden',
    borderRadius: 11,
    marginBottom: 8,
  },
  text: { fontSize: 16, lineHeight: 22 },
  strong: { fontWeight: '600' },
  preview: { fontSize: 14, lineHeight: 20, marginTop: 3 },
  entry: {
    flex: 1,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingTop: 12,
    paddingBottom: 12,
    minHeight: 56,
    justifyContent: 'center',
  },
  photoEntry: { minHeight: 78 },
  tags: { marginTop: 8, gap: 6 },
  more: { borderRadius: 7, overflow: 'hidden', paddingVertical: 3, paddingHorizontal: 6 },
  tag: {
    maxWidth: '38%',
    borderWidth: 1,
    borderRadius: Platform.OS === 'android' ? 5 : 8,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  content: { flex: 1 },
  small: { fontSize: 12, fontVariant: ['tabular-nums'] },
  trailing: { marginTop: 3 },
  action: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
});

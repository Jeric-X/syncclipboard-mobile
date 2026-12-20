/**
 * History List Item Component
 * 历史记录列表项组件
 */

import React, { useState, forwardRef, useEffect, useRef } from 'react';
import {
  View,
  Keyboard,
  Platform,
  PixelRatio,
  type ViewInstance,
  type LayoutChangeEvent,
  useWindowDimensions,
  type GestureResponderEvent,
  Text,
  StyleSheet,
  Pressable,
  Image,
} from 'react-native';
import { MenuView, type MenuComponentRef } from '@react-native-menu/menu';
import type { MenuItemConfig } from './TopRightMenu';
import { Copy, Download, Share } from 'react-native-feather';
import {
  currentTransfer,
  recordSummaryLabel,
  transferLabel,
  TransferProgressButton,
} from './TransferIndicator';
import { displayContent, historyTextLength, isLink, type BrowseFilter } from './historyBrowse';
import { Ionicons } from '@expo/vector-icons';
import { AlbumThumbnail, hasImageAttachment } from './HistoryImageTile';
import { StarIcon } from './StarIcon';
import { ClipboardBadge, ClipboardTypeGlyph, clipboardBadgeFrame } from './ClipboardBadge';
import { useTheme } from '@/hooks/useTheme';
import { useClipboardTime } from '@/hooks/useClipboardTime';
import type { HistoryImageLayout } from '@/hooks/useHistoryDisplaySettings';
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
  imageLayout?: HistoryImageLayout;
  playAnimations?: boolean;
  filter?: BrowseFilter;
  showFullImage?: boolean;
  showDebugInfo?: boolean;
  enableHistorySync?: boolean;
  allowAutoDownload?: boolean;
  isSelected?: boolean;
  isMultiSelectMode?: boolean;
  /** 保存进度 */
  saveProgress?: ProgressInfo | null;
  /** 取消保存回调 */
  onCancelSave?: () => void;
}

const tagGap = 6;
const maxTagWidth = 96;

interface TagRowProps {
  tags: readonly string[];
  renderTag: (tag: string, onLayout?: (event: LayoutChangeEvent) => void) => React.ReactElement;
}

function TagRow({ tags, renderTag }: TagRowProps) {
  const {
    theme: { colors: c },
  } = useTheme();
  const [visible, setVisible] = useState<number>();
  const widths = useRef(new Map<string | number, number>());

  if (tags.length === 1) {
    return <View style={styles.tags}>{renderTag(tags[0])}</View>;
  }

  // 标签最多 32 个。计数使用等宽数字，每种位数只需测一次。
  const samples = tags.length >= 10 ? ['+1', '+10'] : ['+1'];
  const measure = (key: string | number) => (event: LayoutChangeEvent) => {
    const sizes = widths.current;
    sizes.set(key, event.nativeEvent.layout.width);
    const row = sizes.get('row');
    if (!row || sizes.size < tags.length + samples.length + 1) {
      return;
    }

    // 保留能放下的最长前缀，最后一个标签无需再为计数留位。
    const rowPixels = PixelRatio.getPixelSizeForLayoutSize(row);
    const fits = (width: number) => PixelRatio.getPixelSizeForLayoutSize(width) <= rowPixels;
    let used = 0;
    // 极窄行保留可点击的首个标签，测量结束后允许它截短。
    let count = 1;
    for (let i = 0; i < tags.length; i++) {
      used += sizes.get(i)!;
      if (!fits(used)) {
        break;
      }
      const hidden = tags.length - i - 1;
      const badge = hidden >= 10 ? '+10' : '+1';
      const reserve = hidden ? tagGap + sizes.get(badge)! : 0;
      if (fits(used + reserve)) {
        count = i + 1;
      }
      used += tagGap;
    }
    setVisible(count);
  };

  const moreStyle = [
    styles.small,
    styles.more,
    { color: c.recordSecondary, backgroundColor: c.background },
  ];
  return (
    <View onLayout={measure('row')}>
      <View style={[styles.tags, visible === undefined && styles.measuring]}>
        {tags
          .slice(0, visible)
          .map((tag, i) => renderTag(tag, visible === undefined ? measure(i) : undefined))}
        {visible === undefined &&
          samples.map((sample) => (
            <Text
              key={sample}
              aria-hidden
              style={[moreStyle, styles.sample]}
              onLayout={measure(sample)}
            >
              {sample}
            </Text>
          ))}
        {visible !== undefined && visible < tags.length && (
          <Text numberOfLines={1} style={moreStyle}>
            +{tags.length - visible}
          </Text>
        )}
      </View>
    </View>
  );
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
      imageLayout,
      playAnimations = false,
      filter,
      showFullImage = false,
      showDebugInfo = false,
      enableHistorySync = true,
      allowAutoDownload = true,
      isSelected = false,
      isMultiSelectMode = false,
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
    const missing = canDownload && item.hasData;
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
    const menuHost = useRef<ViewInstance>(null);
    const [menuPoint, setMenuPoint] = useState<{ hash: string; left: number; top: number }>();
    const hold = ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) => {
      if (allowPress?.() === false) {
        return;
      }
      if (isMultiSelectMode) {
        onPress?.(item);
        return;
      }
      const host = menuHost.current;
      if (Platform.OS !== 'android' || !host) {
        return;
      }
      // 行、标签和缩略图的触摸目标不同，统一换算到整条记录的局部坐标。
      host.measure((_x, _y, width, height, left, top) => {
        if (menuHost.current !== host || !width || !height) {
          return;
        }
        setMenuPoint({
          hash: item.profileHash,
          left: Math.max(0, Math.min(width - 1, pageX - left)),
          top: Math.max(0, Math.min(height - 1, pageY - top)),
        });
      });
    };
    const open = guard(() => tap?.(item));
    const value = displayContent(item) || t(image ? 'common.typeImage' : 'common.typeFile');
    const share = item.type === 'File' || image;
    const group = item.type === 'Group';
    const Icon = group ? Download : share ? Share : Copy;
    const act = showDownload ? onDownload : group ? onSave : share ? onShare : onCopy;
    const quickId = showDownload ? 'download' : group ? 'save' : share ? 'share' : 'copy';
    const action = t(quickId === 'copy' ? 'common.copy' : `clipboard.${quickId}`);
    const withMenu = (content: React.ReactElement) => {
      const android = Platform.OS === 'android';
      const menuEnabled = !isMultiSelectMode && menuItems.length > 0;
      if (!android && !menuEnabled) {
        return content;
      }
      const choices = menuItems.filter(({ id }) => {
        if (activeTask && (id === 'download' || id === 'upload')) {
          return false;
        }
        return !isSavingItem || id !== 'save';
      });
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
          onCloseMenu={android ? () => setMenuPoint(undefined) : undefined}
          onPressAction={({ nativeEvent }) =>
            choices.find((entry) => entry.id === nativeEvent.event)?.onPress?.()
          }
        >
          {!android && content}
        </MenuView>
      );
      // Android 多选时保留同一个宿主，只移除菜单锚点，避免重新挂载图片。
      return android ? (
        <View ref={menuHost} collapsable={false}>
          {menuEnabled && menuPoint?.hash === item.profileHash && (
            <View
              pointerEvents="none"
              importantForAccessibility="no-hide-descendants"
              style={[styles.menuPoint, { left: menuPoint.left, top: menuPoint.top }]}
              onLayout={() => anchor.current?.show()}
            >
              {menu}
            </View>
          )}
          {content}
        </View>
      ) : (
        menu
      );
    };
    const stamp = useClipboardTime(
      t,
      imageLayout === 'grid' ? undefined : (time ?? item.timestamp),
      'history'
    );
    const { fontScale } = useWindowDimensions();
    const tags = item.tags ?? [];
    const title = item.title || value;
    const multiline = !item.title && item.type === 'Text' && !isLink(item);
    const nameColor = missing && !item.title ? c.recordSecondary : c.recordInk;
    const previewColor = missing ? c.textTertiary : c.recordSecondary;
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
    const separateProgress = !!activeTask && (!isMultiSelectMode || !!imageLayout);
    const status = separateProgress
      ? ''
      : recordSummaryLabel(t, enableHistorySync ? item.syncStatus : undefined, missing, activeTask);
    const fileSize = () => (item.size != null && item.size >= 0 ? formatFileSize(item.size) : '');
    const detail = () => {
      if (isLink(item)) {
        return value.trim().split(/[/?#]/, 3)[2]?.split('@').pop() || t('history.tabLink');
      }
      if (item.type === 'Text') {
        return t('history.characters', { count: historyTextLength(item) });
      }
      const ext = /\.([a-z0-9]{1,8})$/i.exec(value)?.[1].toUpperCase();
      const type =
        item.type === 'Group'
          ? t('common.typeFileGroup')
          : image
            ? t('common.typeImage')
            : t('common.typeFile');
      return [ext || type, fileSize()].filter(Boolean).join(' · ');
    };
    const renderTags = () => {
      if (!tags.length) {
        return null;
      }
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

      return (
        <TagRow
          key={JSON.stringify([fontScale, ...sorted])}
          tags={sorted}
          renderTag={(tag, onLayout) => (
            <Pressable
              key={tag}
              onLayout={onLayout}
              onLongPress={hold}
              onPress={guard(() => (isMultiSelectMode ? onPress?.(item) : onTag?.(tag)))}
              hitSlop={{ top: 5, bottom: 6 }}
              style={[
                styles.tag,
                !onLayout && styles.detail,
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
          )}
        />
      );
    };
    if (imageLayout) {
      const captioned = imageLayout === 'list';
      const info = captioned ? [stamp, fileSize(), status].filter(Boolean).join(' · ') : status;
      const downloadPhoto = missing && showDownload && !isMultiSelectMode ? onDownload : undefined;
      const cloud = <Ionicons name="cloud-download-outline" size={19} color={c.recordSecondary} />;
      const photo = (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[
            title,
            captioned && item.title && value,
            info,
            activeTask && transferLabel(t, activeTask, true),
          ]
            .filter(Boolean)
            .join(' · ')}
          accessibilityState={{ selected: isSelected }}
          onPress={open}
          onLongPress={hold}
          style={({ pressed }) => pressed && styles.pressed}
        >
          <View
            ref={previewRef}
            collapsable={false}
            style={[
              styles.square,
              captioned && styles.landscape,
              { backgroundColor: c.background },
            ]}
          >
            {imageAvailable && item.fileUri ? (
              <AlbumThumbnail
                key={item.fileUri}
                uri={item.fileUri}
                play={playAnimations}
                onError={handlePreviewError}
              />
            ) : (
              <ClipboardTypeGlyph type="Image" size={31} tint={c.recordImage} />
            )}
            {item.starred && !isMultiSelectMode && (
              <View
                pointerEvents="none"
                style={[styles.starBadge, { backgroundColor: c.backdrop }]}
              >
                <StarIcon size={14} color={c.recordImageFavorite} />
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
            {!downloadPhoto && (missing || activeTask) && (
              <View
                style={[
                  styles.cornerStatus,
                  imageAvailable && styles.onPhoto,
                  imageAvailable && { backgroundColor: c.surface },
                ]}
              >
                {activeTask ? (
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    style={[
                      styles.progressText,
                      {
                        color:
                          activeTask.status === 'running' ? c.controlAccent : c.recordSecondary,
                      },
                    ]}
                  >
                    {transferLabel(t, activeTask)}
                  </Text>
                ) : (
                  cloud
                )}
              </View>
            )}
          </View>
          {captioned && (
            <View style={styles.caption}>
              <Text
                numberOfLines={1}
                style={[styles.photoTitle, !!item.title && styles.strong, { color: nameColor }]}
              >
                {named}
              </Text>
              {!!item.title && item.title !== value && (
                <Text numberOfLines={1} style={[styles.info, { color: previewColor }]}>
                  {match(value, field)}
                </Text>
              )}
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
                style={[styles.info, { color: c.recordSecondary }]}
              >
                {info}
              </Text>
            </View>
          )}
        </Pressable>
      );
      return withMenu(
        <View>
          {photo}
          {/* 只覆盖图片区域，下载与预览是独立的触摸和读屏目标。 */}
          {downloadPhoto && (
            <View
              pointerEvents="box-none"
              style={[styles.square, styles.photoOverlay, captioned && styles.landscape]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('clipboard.download')}
                onPress={guard(() => downloadPhoto(item))}
                onLongPress={hold}
                style={({ pressed }) => [styles.cloudButton, pressed && styles.pressed]}
              >
                {cloud}
              </Pressable>
            </View>
          )}
          {captioned && renderTags()}
        </View>
      );
    }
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
        return <TransferProgressButton task={activeTask} onCancel={guard(handleCancelTransfer)} />;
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
          {showDownload ? (
            <Ionicons name="cloud-download-outline" size={21} color={c.recordSecondary} />
          ) : (
            <Icon width={18} height={18} stroke={c.recordSecondary} strokeWidth={1.8} />
          )}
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
          <View style={styles.entry}>
            <Pressable onPress={open} onLongPress={hold} style={image && styles.photoContent}>
              {large && picture}
              <View style={item.starred && styles.starred}>
                <Text
                  numberOfLines={multiline ? 2 : 1}
                  style={[styles.text, !!item.title && styles.strong, { color: nameColor }]}
                >
                  {named}
                </Text>
                {item.starred && (
                  <View style={styles.favorite}>
                    <StarIcon size={14} color={c.recordFavorite} />
                  </View>
                )}
              </View>
              {!!item.title && (
                <Text numberOfLines={1} style={[styles.preview, { color: previewColor }]}>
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
              <View style={styles.infoRow}>
                <Text
                  numberOfLines={1}
                  style={[styles.info, styles.detail, { color: c.recordSecondary }]}
                >
                  {stamp + ' · ' + detail()}
                </Text>
                {!!status && (
                  <Text numberOfLines={1} style={[styles.info, { color: c.recordSecondary }]}>
                    {status}
                  </Text>
                )}
              </View>
            </Pressable>
            {renderTags()}
            <View style={[styles.divider, { backgroundColor: c.recordLine }]} />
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
  menuPoint: { position: 'absolute', width: 1, height: 1 },
  infoRow: {
    marginTop: 5,
    flexDirection: 'row',
    alignItems: 'center',
    columnGap: 8,
  },
  info: {
    fontSize: 12,
    lineHeight: 17,
    maxWidth: '100%',
    fontVariant: ['tabular-nums'],
  },
  detail: { flexShrink: 1 },
  starred: { paddingEnd: 19 },
  favorite: { position: 'absolute', end: 0, top: 4 },
  pressed: { opacity: 0.65 },
  square: {
    aspectRatio: 1,
    borderRadius: 10,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  landscape: { aspectRatio: 4 / 3 },
  caption: { marginTop: 7, gap: 2, paddingHorizontal: 1 },
  photoTitle: { fontSize: 15, lineHeight: 20 },
  check: { position: 'absolute', top: 7, right: 7, borderRadius: 12 },
  photoOverlay: { position: 'absolute', top: 0, left: 0, right: 0 },
  cloudButton: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: 44,
    height: 44,
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    paddingRight: 9,
    paddingBottom: 8,
  },
  cornerStatus: {
    position: 'absolute',
    bottom: 8,
    right: 9,
    maxWidth: '85%',
    minHeight: 19,
    justifyContent: 'center',
  },
  onPhoto: { borderRadius: 6, paddingHorizontal: 5, paddingVertical: 2 },
  progressText: { fontVariant: ['tabular-nums'], fontSize: 13, fontWeight: '600' },
  starBadge: { position: 'absolute', left: 6, top: 6, borderRadius: 12, padding: 4 },
  line: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    flex: 1,
    minHeight: 56,
  },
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
    paddingTop: 12,
    minHeight: 56,
    justifyContent: 'center',
  },
  // FlashList 相邻行取整后可能重叠一个像素，分割线向内留出这一像素。
  divider: {
    marginTop: 12 - StyleSheet.hairlineWidth,
    height: StyleSheet.hairlineWidth,
    marginBottom: StyleSheet.hairlineWidth,
  },
  photoContent: { minHeight: 54, justifyContent: 'center' },
  tags: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: tagGap,
  },
  // 窄窗口初次测量也要拿到标签的自然宽度，窗口变宽时才能复用。
  measuring: { minWidth: maxTagWidth, opacity: 0, overflow: 'hidden' },
  sample: { position: 'absolute' },
  more: { borderRadius: 7, overflow: 'hidden', paddingVertical: 3, paddingHorizontal: 6 },
  tag: {
    maxWidth: maxTagWidth,
    borderWidth: 1,
    borderRadius: Platform.OS === 'android' ? 5 : 8,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  small: { fontSize: 12, fontVariant: ['tabular-nums'] },
  trailing: { marginTop: 3 },
  action: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
});

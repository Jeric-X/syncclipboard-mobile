/**
 * Current Clipboard Card Component
 * 当前剪贴板内容卡片
 */

import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  type ViewInstance,
  type LayoutChangeEvent,
  useWindowDimensions,
  Text,
  StyleSheet,
  TouchableOpacity,
  Pressable,
  Platform,
  Share,
  Image,
  Linking,
} from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { MoreHorizontal, Smartphone } from 'react-native-feather';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useClipboardTime } from '@/hooks/useClipboardTime';
import { useTranslation } from 'react-i18next';
import { ClipboardBadge } from './ClipboardBadge';
import { StarIcon } from './StarIcon';
import { TopRightMenu } from './TopRightMenu';
import { historyContentActions, type HistoryActionId } from './historyContentActions';
import { historyService } from '@/services/history/HistoryService';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { clipboardContentToItem } from '@/utils/clipboard/convert';
import { extractLink } from './historyBrowse';
import { ClipboardContent, type HistoryItem } from '@/types/clipboard';
import { useSettingsStore } from '@/stores';
import { useMessageStore } from '@/stores/messageStore';
import { openFile, shareFile, saveToGallery, pickSaveDirectory } from '@/utils/fileActions';
import { formatFileSize, formatSizeWithType } from '@/utils';
import { saveContentDataToDirectory } from '@/utils/clipboard/clipboardContentUtils';
import type { ProgressInfo } from 'native-util';
import type { ProgressDetail } from '@/types/progress';
import { ClipboardTypeIcon } from './ClipboardTypeIcon';

export interface ClipboardImagePreview {
  content: ClipboardContent;
  thumbnail: ViewInstance;
  onSave: (content: ClipboardContent) => void;
  onShare: (content: ClipboardContent) => void;
  onCopy?: (content: ClipboardContent) => void;
}

/** 主按钮使用主题底色，传输中保留原按钮位置。 */
function CardAction({
  label,
  onPress,
  onLayout,
  icon,
  starred,
  primary = false,
  disabled = false,
  transfer,
  progress,
}: {
  label: string;
  onPress?: () => void;
  onLayout?: (event: LayoutChangeEvent) => void;
  transfer?: { cancelLabel: string; details: string };
  icon: React.ComponentProps<typeof Ionicons>['name'] | 'favorite';
  starred?: boolean;
  primary?: boolean;
  disabled?: boolean;
  progress?: number;
}) {
  const {
    theme: { colors },
  } = useTheme();
  const { t } = useTranslation();
  const color = primary ? colors.remoteActionText : colors.textSecondary;
  return (
    <TouchableOpacity
      accessibilityRole="button"
      onLayout={onLayout}
      accessibilityLabel={transfer?.cancelLabel ?? label}
      accessibilityState={icon === 'favorite' ? { selected: starred } : undefined}
      accessibilityValue={transfer ? { text: transfer.details } : undefined}
      style={[
        styles.actionButton,
        // 参与折叠的按钮按文字原宽测量，不能先压缩到剩余宽度。
        !onLayout && styles.constrainedAction,
        primary && styles.primaryAction,
        primary && { backgroundColor: colors.remoteActionFill },
        disabled && styles.actionButtonDisabled,
      ]}
      onPress={onPress}
      disabled={disabled}
    >
      {progress !== undefined && (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <View
            style={[
              styles.progressFill,
              { backgroundColor: color, width: `${Math.min(progress * 100, 100)}%` },
            ]}
          />
        </View>
      )}
      {icon === 'favorite' ? (
        <StarIcon
          size={18}
          color={starred ? colors.recordFavorite : color}
          fill={starred ? colors.recordFavorite : 'none'}
        />
      ) : (
        <Ionicons name={icon} size={18} color={color} />
      )}
      {transfer ? (
        <View style={styles.transferLabel}>
          {/* 保留原按钮文案的宽度，进度变化不挤动其他按钮。 */}
          <Text style={[styles.actionButtonText, styles.placeholder]} numberOfLines={1}>
            {label}
          </Text>
          <Text
            style={[styles.actionButtonText, styles.transferValue, { color }]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {progress === undefined ? t('common.cancel') : `${Math.round(progress * 100)}%`}
          </Text>
        </View>
      ) : (
        <Text style={[styles.actionButtonText, { color }]} numberOfLines={1} adjustsFontSizeToFit>
          {label}
        </Text>
      )}
    </TouchableOpacity>
  );
}

const actionGap = 4;
// 标题和标签稍向内收，补偿预览框圆角的视觉偏移。
const recordInset = 4;
export const clipboardActionHeight = 43;
const moreWidth = clipboardActionHeight;
const textActionOrder: HistoryActionId[] = ['copy', 'openLink', 'share', 'wordPick'];

/** 收藏和右侧主按钮先占位，只把剩余宽度放不下的尾部操作收进文字菜单。 */
function ContentActions({ actions }: { actions: ReturnType<typeof historyContentActions> }) {
  const { theme } = useTheme();
  const widths = useRef<number[]>([]);
  const available = useRef(0);
  const [visible, setVisible] = useState(actions.length);
  const measure =
    (index: number) =>
    ({ nativeEvent: { layout } }: LayoutChangeEvent) => {
      if (index < 0) {
        available.current = layout.width;
      } else {
        widths.current[index] = layout.width;
      }
      if (!available.current || actions.some((_, i) => !widths.current[i])) {
        return;
      }
      let used = 0;
      for (let i = 0; i < actions.length; i++) {
        used += widths.current[i] + (i ? actionGap : 0);
        const reserve = i < actions.length - 1 ? actionGap + moreWidth : 0;
        if (used + reserve > available.current) {
          setVisible(i);
          return;
        }
      }
      setVisible(actions.length);
    };
  return (
    <View style={styles.contentActions} onLayout={measure(-1)}>
      {actions.slice(0, visible).map(({ id, icon, label, onPress }, index) => (
        <CardAction
          key={id}
          icon={icon}
          label={label}
          onPress={onPress}
          onLayout={measure(index)}
        />
      ))}
      {visible < actions.length && (
        <TopRightMenu
          items={actions.slice(visible)}
          keepIconMounted
          horizontalHitSlop={4}
          icon={
            <View style={styles.moreButton} pointerEvents="none">
              <MoreHorizontal width={21} height={21} stroke={theme.colors.textSecondary} />
            </View>
          }
        />
      )}
    </View>
  );
}

// 比例随外层 Pressable 的 URI 和内容哈希一起重置。
function ClipboardThumbnail({ uri, hash }: { uri: string; hash?: string }) {
  const [aspectRatio, setAspectRatio] = useState(1);

  return (
    <Image
      source={{ uri, cache: 'force-cache' }}
      style={[styles.imagePreview, { aspectRatio }]}
      resizeMode="contain"
      onError={(error) => {
        console.error('[CurrentClipboardCard] Image load error:', error.nativeEvent);
        console.error('[CurrentClipboardCard] File URI:', uri);
        console.error('[CurrentClipboardCard] Content Hash:', hash?.substring(0, 8));
      }}
      onLoad={({ nativeEvent: { source } }) => {
        const ratio = source.width / source.height;
        if (ratio > 0 && Number.isFinite(ratio)) {
          setAspectRatio(ratio);
        }
      }}
    />
  );
}

const typeLabels = {
  Text: 'common.typeText',
  Image: 'common.typeImage',
  File: 'common.typeFile',
  Group: 'common.typeFile',
} as const;

interface CurrentClipboardCardProps {
  loading?: boolean;
  record?: HistoryItem;
  onPreviewImage: (preview: ClipboardImagePreview) => void;
  clipboard: ClipboardContent | null;
  isRemote?: boolean;
  onActionsLayout?: (event: LayoutChangeEvent) => void;
  onAction?: () => void;
  acting?: boolean;
  actionProgress?: ProgressDetail | null;
  onCancelAction?: () => void;
  hideCopy?: boolean;
  onCopy?: (content: ClipboardContent) => Promise<void>;
  onWordPick?: (text: string) => void;
}

export const CurrentClipboardCard: React.FC<CurrentClipboardCardProps> = ({
  loading = false,
  clipboard,
  record,
  isRemote = false,
  onActionsLayout,
  onAction,
  acting = false,
  actionProgress,
  onCancelAction,
  hideCopy = false,
  onCopy,
  onWordPick,
  onPreviewImage,
}) => {
  const { theme, selectedTemplate } = useTheme();
  const { fontScale } = useWindowDimensions();
  const { t } = useTranslation();
  const { config } = useSettingsStore();
  const { showMessage } = useMessageStore();
  const thumbnailRef = useRef<ViewInstance>(null);
  const isDebugMode = config?.debugMode ?? false;
  const stamp = useClipboardTime(t, clipboard?.timestamp || undefined, 'home');
  const [, setUpdateTrigger] = useState(0);

  // 保存操作状态
  const [isSaving, setIsSaving] = useState(false);
  const [saveProgress, setSaveProgress] = useState<ProgressInfo | null>(null);
  const saveAbortControllerRef = useRef<AbortController | null>(null);

  // 监控 clipboard 变化并强制更新
  useEffect(() => {
    if (clipboard?.localClipboardHash) {
      console.log('[CurrentClipboardCard] ✓ Received clipboard update:', {
        type: clipboard.type,
        contentHash: clipboard.localClipboardHash.substring(0, 8),
        imageUri: clipboard.fileUri?.substring(clipboard.fileUri.lastIndexOf('/') + 1),
        timestamp: clipboard.timestamp,
      });
      setUpdateTrigger((prev) => prev + 1);
    }
  }, [clipboard?.localClipboardHash, clipboard?.fileUri]);

  // 分享内容
  const handleShare = async (content: ClipboardContent) => {
    try {
      if (content.type === 'Text' && !content.hasData) {
        await Share.share({ message: content.text });
      } else if (content.type === 'Text' && content.fileUri) {
        await shareFile(content.fileUri, t('history.shareTextTitle'), {
          mimeType: 'text/plain',
          UTI: 'public.plain-text',
        });
      } else if (content.fileUri) {
        await shareFile(content.fileUri, content.fileName);
      }
    } catch (error) {
      console.error('[CurrentClipboardCard] Failed to share:', error);
      showMessage(t('history.shareFailed'), 'error');
    }
  };

  const progress = acting ? actionProgress : null;
  const knownTotal = progress != null && progress.totalBytes > 0;
  const fraction =
    knownTotal && progress.progress >= 0 ? Math.min(progress.progress, 1) : undefined;
  let sizeLabel = '';
  if (knownTotal) {
    sizeLabel = `${formatFileSize(progress.bytesTransferred)} / ${formatFileSize(progress.totalBytes)}`;
  } else if (progress && progress.bytesTransferred > 0) {
    sizeLabel = formatFileSize(progress.bytesTransferred);
  } else if (clipboard?.fileSize) {
    sizeLabel =
      clipboard.type === 'Text'
        ? t('history.characters', { count: clipboard.fileSize })
        : formatSizeWithType(clipboard.fileSize, clipboard.type);
  }
  const sourceColor = theme.colors.primaryMuted;
  const showTextPreview = clipboard?.type === 'Text' && !loading;
  const heading = (
    <View style={[styles.header, showTextPreview && styles.textHeader]}>
      <View style={styles.source}>
        {isRemote ? (
          <Ionicons name="cloud-outline" size={16} color={sourceColor} />
        ) : (
          <Smartphone width={16} height={16} stroke={sourceColor} />
        )}
        <Text accessibilityRole="header" style={[styles.heading, { color: sourceColor }]}>
          {t(isRemote ? 'home.remoteClipboard' : 'home.localClipboard')}
        </Text>
      </View>
      {clipboard && !loading && (
        <Text
          style={[styles.metadata, { color: theme.colors.recordSecondary }]}
          adjustsFontSizeToFit
          numberOfLines={1}
        >
          {[t(typeLabels[clipboard.type]), sizeLabel, stamp].filter(Boolean).join(' · ')}
        </Text>
      )}
    </View>
  );
  if (!clipboard || loading) {
    return (
      <>
        {heading}
        <View style={styles.emptyContent}>
          {loading ? (
            <Text style={[styles.emptyDescription, { color: theme.colors.textSecondary }]}>
              {t('common.loading')}
            </Text>
          ) : (
            <>
              <ClipboardTypeIcon type="Text" size={26} color={theme.colors.textTertiary} />
              <Text style={[styles.emptyTitle, { color: theme.colors.textSecondary }]}>
                {t('clipboard.empty')}
              </Text>
              <Text style={[styles.emptyDescription, { color: theme.colors.textTertiary }]}>
                {t('clipboard.emptyHint')}
              </Text>
            </>
          )}
        </View>
      </>
    );
  }

  // 获取预览文本
  const getPreviewText = (): string => {
    if (clipboard.type === 'Text') {
      return clipboard.text;
    }
    if (clipboard.type === 'File') {
      return clipboard.fileName || t('clipboard.fileFallback');
    }
    if (clipboard.type === 'Group') {
      return clipboard.text || clipboard.fileName || t('clipboard.fileFallback');
    }
    return '';
  };

  const previewText = getPreviewText();
  const groupNames = clipboard.type === 'Group' ? previewText.split(/\r?\n/).filter(Boolean) : null;
  const isLongText = clipboard.hasData || previewText.length > 200;

  // 判断是否需要下载额外文件
  const needsFileDownload = (): boolean => {
    if (!isRemote || !clipboard) return false;

    // 文本类型：当 hasData 为 true 且有 fileName 但没有 fileUri 时，需要下载完整文本
    if (clipboard.type === 'Text') {
      const needsDownload = !!(clipboard.hasData && clipboard.fileName && !clipboard.fileUri);
      return needsDownload;
    }

    // 图片类型：有 fileName 但没有 fileUri 或 fileData
    if (clipboard.type === 'Image') {
      return !!(clipboard.fileName && !clipboard.fileUri && !clipboard.fileData);
    }

    // 文件类型：有 fileName 但没有 fileUri 或 fileData
    if (clipboard.type === 'File') {
      return !!(clipboard.fileName && !clipboard.fileUri && !clipboard.fileData);
    }

    // Group类型：有 fileName 但没有 fileUri 或 fileData
    if (clipboard.type === 'Group') {
      return !!(clipboard.fileName && !clipboard.fileUri && !clipboard.fileData);
    }

    return false;
  };

  const needsDownload = needsFileDownload();
  const showTransferButton = !isRemote || needsDownload || acting;
  const getTransferDetails = () => {
    if (fraction !== undefined) {
      return `${Math.round(fraction * 100)}%  ${sizeLabel}`;
    }
    if (progress && progress.bytesTransferred > 0) {
      return `${sizeLabel} · ${t('common.cancel')}`;
    }
    return t('common.cancel');
  };

  const imageUri = clipboard.type === 'Image' ? clipboard.fileUri : undefined;
  const canCopy = isRemote && !hideCopy && (clipboard.type === 'Text' || !!imageUri);

  const handleFavorite = async (item: HistoryItem) => {
    try {
      const updated = await historyService.setStarred([item.profileHash], !item.starred);
      if (!updated) {
        showMessage(t('history.changed'), 'error');
      }
    } catch (error) {
      showMessage(error instanceof Error ? error.message : t('common.operationFailed'), 'error');
    }
  };

  const handleOpenLink = async (url: string) => {
    try {
      // 附件预览可能在链接中间截断，和历史详情一样从原文打开链接。
      if (clipboard.hasData && clipboard.fileUri) {
        const fullText = await localClipboard.readTextFromFileUri(clipboard.fileUri);
        const link = extractLink(fullText);
        if (!link) {
          showMessage(t('history.openFailed'), 'error');
          return;
        }
        url = link;
      }
      await Linking.openURL(url);
    } catch {
      showMessage(t('history.openFailed'), 'error');
    }
  };

  // 打开文件
  const handleOpenFile = async () => {
    if (!clipboard.fileUri) return;
    try {
      await openFile(clipboard.fileUri);
    } catch (error) {
      console.error('[CurrentClipboardCard] Failed to open file:', error);
    }
  };

  // 取消保存
  const handleCancelSave = () => {
    saveAbortControllerRef.current?.abort();
  };

  const canCancelSave = !!saveAbortControllerRef.current;
  const showSaveProgress =
    isSaving && saveProgress != null && saveProgress.totalBytes > 0 && saveProgress.progress >= 0;

  // 保存文件到用户选择的目录（图片类型保存到相册）
  const handleSaveFile = async (content: ClipboardContent) => {
    if (!content.fileUri) {
      return;
    }
    try {
      // 图片类型直接保存到相册
      if (content.type === 'Image') {
        setIsSaving(true);
        await saveToGallery(content.fileUri);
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

      // 创建 AbortController 用于取消
      const abortController = new AbortController();
      saveAbortControllerRef.current = abortController;
      setIsSaving(true);
      setSaveProgress(null);

      await saveContentDataToDirectory(content, directoryUri, abortController.signal, (info) =>
        setSaveProgress(info)
      );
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
      console.error('[CurrentClipboardCard] Failed to save file:', error);
      showMessage(t('clipboard.saveFailed'), 'error');
    } finally {
      setIsSaving(false);
      setSaveProgress(null);
      saveAbortControllerRef.current = null;
    }
  };

  const emptyText = clipboard.type === 'Text' && !clipboard.hasData && !clipboard.text;
  const actions = historyContentActions(t, clipboardContentToItem(clipboard), {
    onWordPick,
    onCopy: canCopy && onCopy ? () => onCopy(clipboard) : undefined,
    onOpenLink: clipboard.hasData && !clipboard.fileUri ? undefined : handleOpenLink,
    onShare: () => handleShare(clipboard),
    onOpen: handleOpenFile,
    onSave: () => handleSaveFile(clipboard),
  });
  const primaryCopy =
    clipboard.type === 'Text' && !showTransferButton
      ? actions.find(({ id }) => id === 'copy')
      : undefined;
  const inlineActions = actions.filter(
    (action) =>
      action !== primaryCopy &&
      !(emptyText && action.id === 'share') &&
      !(isSaving && action.id === 'save')
  );
  if (clipboard.type === 'Text') {
    inlineActions.sort((a, b) => textActionOrder.indexOf(a.id) - textActionOrder.indexOf(b.id));
  }
  // 内容切换时重建菜单和主复制按钮，避免旧菜单或未松开的按压作用于新内容。
  const actionKey = [
    clipboard.type,
    clipboard.profileHash ||
      clipboard.localClipboardHash ||
      clipboard.fileUri ||
      clipboard.timestamp,
    selectedTemplate.id,
    fontScale,
    ...inlineActions.map(({ label }) => label),
  ].join('|');
  return (
    <View style={styles.card}>
      {heading}
      {!!record?.title && (
        <Text style={[styles.recordTitle, { color: theme.colors.text }]} numberOfLines={2}>
          {record.title}
        </Text>
      )}
      {imageUri && (
        <Pressable
          key={`${imageUri}-${clipboard.localClipboardHash ?? ''}`}
          ref={thumbnailRef}
          style={styles.imageButton}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={clipboard.fileName || t('clipboard.imageFallback')}
          accessibilityHint={t('common.view')}
          onPress={() => {
            if (thumbnailRef.current) {
              onPreviewImage({
                content: clipboard,
                thumbnail: thumbnailRef.current,
                onSave: handleSaveFile,
                onShare: handleShare,
                onCopy: isRemote ? onCopy : undefined,
              });
            }
          }}
        >
          <ClipboardThumbnail uri={imageUri} hash={clipboard.localClipboardHash} />
        </Pressable>
      )}
      {clipboard.type !== 'Image' && (
        <View
          style={[
            styles.content,
            showTextPreview && styles.textContent,
            { backgroundColor: theme.colors.recordGlass },
          ]}
        >
          {showTextPreview && (
            <Text
              style={[styles.previewText, { color: theme.colors.text }]}
              numberOfLines={isLongText ? 8 : undefined}
            >
              {previewText}
            </Text>
          )}

          {groupNames && (
            <View style={styles.groupPreview}>
              {groupNames.slice(0, 3).map((name, index) => (
                <Text
                  key={index}
                  style={[styles.fileName, { color: theme.colors.text }]}
                  numberOfLines={1}
                  ellipsizeMode="middle"
                >
                  {name}
                </Text>
              ))}
              {groupNames.length > 3 && (
                <Text style={{ color: theme.colors.recordSecondary }}>
                  +{groupNames.length - 3}
                </Text>
              )}
            </View>
          )}
          {clipboard.type === 'File' && (
            <View style={styles.mediaPreview}>
              <ClipboardBadge item={clipboard} compact />
              <Text
                style={[styles.fileName, styles.mediaLabel, { color: theme.colors.text }]}
                numberOfLines={3}
              >
                {previewText}
              </Text>
            </View>
          )}
        </View>
      )}

      {!!record?.tags?.length && (
        <View style={styles.tags}>
          {record.tags.map((tag) => (
            <View style={[styles.tag, { backgroundColor: theme.colors.recordTagFill }]} key={tag}>
              <Text style={[styles.tagName, { color: theme.colors.recordTag }]}>{tag}</Text>
            </View>
          ))}
        </View>
      )}
      {/* 调试信息也占据操作栏下方的空间，提示条需要一起避让。 */}
      <View style={styles.actionArea} onLayout={onActionsLayout}>
        <View style={styles.actionButtons}>
          {record && (
            <CardAction
              icon="favorite"
              starred={record.starred}
              label={t('history.tabStarred')}
              onPress={() => handleFavorite(record)}
            />
          )}
          {inlineActions.length > 0 && <ContentActions key={actionKey} actions={inlineActions} />}
          {isSaving && (
            <CardAction
              icon={canCancelSave ? 'close-outline' : 'download-outline'}
              label={
                showSaveProgress
                  ? `${(saveProgress.progress * 100).toFixed(0)}% ${formatFileSize(
                      saveProgress.bytesTransferred
                    )} / ${formatFileSize(saveProgress.totalBytes)}`
                  : t('clipboard.saving')
              }
              progress={showSaveProgress ? saveProgress.progress : undefined}
              onPress={canCancelSave ? handleCancelSave : undefined}
              disabled={!canCancelSave}
            />
          )}
          {showTransferButton && onAction && (
            <CardAction
              primary
              icon={
                acting
                  ? 'close-outline'
                  : isRemote
                    ? 'cloud-download-outline'
                    : 'cloud-upload-outline'
              }
              label={isRemote ? t('clipboard.download') : t('clipboard.upload')}
              progress={fraction}
              onPress={acting ? onCancelAction : onAction}
              disabled={acting && !onCancelAction}
              transfer={
                acting
                  ? {
                      cancelLabel: t(isRemote ? 'common.cancel' : 'history.cancelUpload'),
                      details: getTransferDetails(),
                    }
                  : undefined
              }
            />
          )}
          {primaryCopy && (
            <CardAction
              key={`copy:${actionKey}`}
              primary
              icon={primaryCopy.icon}
              label={primaryCopy.label}
              onPress={primaryCopy.onPress}
            />
          )}
        </View>

        {/* Hash 信息 */}
        {isDebugMode && clipboard.profileHash && (
          <View style={[styles.footer, { borderTopColor: theme.colors.recordLine }]}>
            <Text style={[styles.hashLabel, { color: theme.colors.textTertiary }]}>
              Hash: {clipboard.profileHash.substring(0, 16)}...
            </Text>
          </View>
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    flexGrow: 1,
  },
  emptyContent: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 132,
    gap: 6,
  },

  emptyTitle: {
    fontSize: 18,
    fontWeight: '600',
    marginBottom: 4,
  },
  emptyDescription: {
    fontSize: 14,
  },
  recordTitle: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '500',
    marginHorizontal: recordInset,
    marginBottom: 8,
  },
  tags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginHorizontal: recordInset,
    marginBottom: 14,
  },
  tag: {
    borderRadius: Platform.OS === 'android' ? 5 : 8,
    paddingHorizontal: 9,
    paddingVertical: 5,
    maxWidth: '100%',
  },
  tagName: { fontSize: 13, fontWeight: '500' },
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 9,
    rowGap: 4,
    alignItems: 'center',
    paddingBottom: 12,
  },
  textHeader: {
    // 与操作栏的自动上边距平分剩余空间，标题、正文和标签一起居中。
    marginBottom: 'auto',
  },
  source: {
    flexDirection: 'row',
    gap: 9,
    alignItems: 'center',
    maxWidth: '100%',
  },
  heading: {
    fontSize: 16,
    fontWeight: '500',
    flexShrink: 1,
  },
  metadata: {
    fontSize: 13,
    flexBasis: 136,
    flexGrow: 1,
    textAlign: 'right',
    maxWidth: '100%',
  },
  content: {
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 12,
  },
  textContent: {
    paddingVertical: 17,
  },
  actionArea: {
    marginTop: 'auto',
  },
  actionButtons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: actionGap,
    rowGap: 6,
  },
  contentActions: {
    flex: 1,
    minWidth: moreWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: actionGap,
    overflow: 'hidden',
  },
  moreButton: {
    width: moreWidth,
    height: clipboardActionHeight,
    justifyContent: 'center',
    alignItems: 'center',
  },
  actionButton: {
    flexDirection: 'row',
    gap: 4,
    paddingHorizontal: 10,
    minWidth: 44,
    height: clipboardActionHeight,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  constrainedAction: { maxWidth: '100%' },
  primaryAction: { marginLeft: 'auto', minWidth: 82, paddingHorizontal: 12 },
  transferLabel: { flexShrink: 1, justifyContent: 'center' },
  placeholder: { opacity: 0 },
  transferValue: { position: 'absolute', left: -4, right: -4, textAlign: 'center' },
  actionButtonDisabled: {
    opacity: 0.7,
  },
  actionButtonText: {
    flexShrink: 1,
    fontSize: 14,
    fontWeight: '500',
  },
  previewText: {
    fontSize: 16,
    lineHeight: 24,
  },
  mediaPreview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  imageButton: {
    // 加上上下各 8 的可点击留白，超宽图也保留至少 44 的点击高度。
    minHeight: 28,
    marginBottom: 12,
    justifyContent: 'center',
  },
  imagePreview: {
    alignSelf: 'center',
    width: '100%',
    minWidth: 1,
    maxWidth: '100%',
    minHeight: 1,
    maxHeight: 210,
    borderRadius: 14,
  },
  groupPreview: { gap: 6 },
  mediaLabel: { flex: 1 },
  fileName: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '500',
  },
  footer: {
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  hashLabel: {
    fontSize: 11,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  progressFill: {
    height: '100%',
    opacity: 0.15,
  },
});

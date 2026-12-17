import { compareHash } from '@/utils/clipboard/profileId';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, {
  clamp,
  SensorType,
  useAnimatedReaction,
  useAnimatedSensor,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { nearestQuarterTurn, imageQuarterTurn } from './historyImageRotation';
import { hasImageAttachment } from './HistoryImageTile';
import { HistoryImagePage } from './HistoryImagePage';
import { useHistoryImagePager } from './useHistoryImagePager';
import {
  scrolledPreviewSource,
  type PreviewOffset,
  type PreviewSource,
} from './historyImagePreviewSource';
import { NavigationOverlay } from './NavigationOverlay';
import { StarIcon } from './StarIcon';
import { MessageToast } from './MessageToast';
import { useTheme } from '@/hooks/useTheme';
import { darkColors } from '@/theme/colors';
import { useMessageStore } from '@/stores/messageStore';
import { useTransferQueueStore } from '@/stores/transferQueueStore';
import { getHistoryTransferQueue } from '@/services/history/HistoryTransferQueue';
import { formatFileSize, getProfileId } from '@/utils';
import { HistorySyncStatus, type HistoryItem } from '@/types/clipboard';

type ItemAction = (item: HistoryItem) => void;
interface Props {
  images: HistoryItem[];
  initialHash: string;
  initialSource: PreviewSource | null;
  previewOffset?: PreviewOffset;
  measureSource: (hash: string, offset?: number) => PreviewSource | null;
  onClose: () => void;
  onDelete?: ItemAction;
  onStar?: ItemAction;
  onSave: ItemAction;
  onShare: ItemAction;
  onCopy?: ItemAction;
  onUpload?: ItemAction;
  onDownload?: ItemAction;
}

function ImageDownloadProgress({ profileId }: { profileId: string }) {
  const { t } = useTranslation();
  const { theme } = useTheme();
  const progress = useTransferQueueStore((state) => {
    const task = state.tasks.find(
      (entry) =>
        compareHash(entry.profileId, profileId) &&
        entry.type === 'download' &&
        entry.status === 'running'
    );
    if (!task) {
      return null;
    }
    return task.progress >= 0
      ? `${Math.round(task.progress)}%`
      : formatFileSize(task.bytesTransferred);
  });
  if (progress === null) {
    return null;
  }
  return (
    <Text style={[styles.downloadProgress, { color: theme.colors.textSecondary }]}>
      {t('history.downloadingProgress', { progress })}
    </Text>
  );
}

/** 当前历史分类中的图片浏览器。底栏操作始终作用于当前可见图片。 */
export function HistoryImageViewer({
  images,
  initialHash,
  initialSource,
  measureSource,
  previewOffset,
  onClose,
  onDelete,
  onStar,
  onSave,
  onShare,
  onCopy,
  onUpload,
  onDownload,
}: Props) {
  const [controlsVisible, setControlsVisible] = useState(true);
  const toggleControls = useCallback(() => setControlsVisible((visible) => !visible), []);
  const [{ width, height: pageHeight }, setViewport] = useState({ width: 0, height: 0 });
  const dismissY = useSharedValue(0);
  const progress = useSharedValue(0);
  const source = useSharedValue(initialSource);
  const returnTarget = useSharedValue<PreviewSource | null>(null);
  const fadeStart = useSharedValue(0);
  const pageStyle = useAnimatedStyle(() => ({
    opacity: fadeStart.value > 0 ? progress.value / fadeStart.value : 1,
  }));
  const closing = useRef(false);
  const fadeReturn = useCallback(() => {
    'worklet';
    if (returnTarget.value) {
      // 保留最后可见的裁切框。直接清空 source 会让图片跳回全屏。
      returnTarget.value = null;
      fadeStart.value = progress.value;
    }
  }, [returnTarget, fadeStart, progress]);
  useLayoutEffect(() => {
    // 历史数据变化可能引起列表锚点补偿，旧位置和滚动量已不能推算新落点。
    if (closing.current && previewOffset) {
      scheduleOnUI(fadeReturn);
    }
  }, [images, previewOffset, fadeReturn]);
  useAnimatedReaction(
    () => previewOffset?.value,
    (offset) => {
      const target = returnTarget.value;
      if (!target || offset === undefined) {
        return;
      }
      const next = offset === null ? null : scrolledPreviewSource(target, offset);
      if (next) {
        source.value = next;
      } else {
        fadeReturn();
      }
    }
  );
  const started = useRef(false);
  const [phase, setPhase] = useState<'opening' | 'open' | 'closing'>('opening');
  const markOpen = useCallback(() => {
    if (!closing.current) {
      setPhase('open');
    }
  }, []);
  useEffect(() => {
    if (pageHeight > 0 && !started.current && !closing.current) {
      started.current = true;
      progress.value = withTiming(1, { duration: 300 }, (finished) => {
        if (finished) {
          scheduleOnRN(markOpen);
        }
      });
    }
  }, [pageHeight, progress, markOpen]);

  const fadeStyle = useAnimatedStyle(() => ({
    opacity:
      progress.value * (1 - clamp(Math.abs(dismissY.value) / Math.max(1, pageHeight * 0.5), 0, 1)),
  }));
  const {
    list,
    item,
    activeIndex,
    trackPageScroll,
    onContentSizeChange,
    isCurrentPageSettled,
    pageGestures,
  } = useHistoryImagePager(images, initialHash, width);
  const { sensor } = useAnimatedSensor(SensorType.GRAVITY, { interval: 100 });
  const turns = useSharedValue(0);
  const orientation = useSharedValue(0);
  const thumbnailTurns = useSharedValue(0);
  useAnimatedReaction(
    () => sensor.value,
    ({ x, y }) => {
      const next = imageQuarterTurn(x, y, orientation.value);
      if (next !== orientation.value) {
        orientation.value = next;
        turns.value = withTiming(nearestQuarterTurn(turns.value, next), { duration: 300 });
      }
    }
  );
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const backgroundColor = controlsVisible ? theme.colors.background : darkColors.background;
  const { t } = useTranslation();
  const { message, clearMessage } = useMessageStore();
  const [missingImages, setMissingImages] = useState(() => new Set<HistoryItem>());
  const deleteVisibleImage = () => {
    if (item && isCurrentPageSettled()) {
      onDelete?.(item);
    }
  };
  const available = !!item?.fileUri && !missingImages.has(item);
  const canDownload =
    !!onDownload &&
    !!item?.hasData &&
    item.syncStatus !== HistorySyncStatus.LocalOnly &&
    !available;
  const pendingSaves = useRef(new Set<string>());
  const [savingFiles, setSavingFiles] = useState<ReadonlySet<string>>(() => new Set());
  const saveDisabled = !!item?.fileUri && savingFiles.has(item.fileUri);
  const saveImage = async () => {
    const uri = item?.fileUri;
    if (!uri || pendingSaves.current.has(uri)) {
      return;
    }
    pendingSaves.current.add(uri);
    setSavingFiles(new Set(pendingSaves.current));
    try {
      await onSave(item);
    } finally {
      pendingSaves.current.delete(uri);
      setSavingFiles(new Set(pendingSaves.current));
    }
  };
  const closePreview = () => {
    if (closing.current) {
      return;
    }
    closing.current = true;
    setPhase('closing');
    thumbnailTurns.value = nearestQuarterTurn(turns.value, 0);
    const offset = previewOffset?.value;
    const target = item && offset !== null ? measureSource(item.profileHash, offset) : null;
    source.value = target;
    returnTarget.value = target;
    progress.value = withTiming(0, { duration: 260 }, (finished) => {
      if (finished) {
        scheduleOnRN(onClose);
      }
    });
  };
  const profileId = item && getProfileId(item.type, item.profileHash);
  const transferType = useTransferQueueStore(
    (state) =>
      state.tasks.find(
        (task) =>
          compareHash(task.profileId, profileId) &&
          (task.status === 'running' || task.status === 'pending')
      )?.type
  );
  const attemptedDownload = useRef<string | null>(null);
  useEffect(() => {
    if (!compareHash(attemptedDownload.current, profileId)) {
      attemptedDownload.current = null;
    }
    if (!item || !profileId || !canDownload || !onDownload || closing.current) {
      return;
    }
    if (compareHash(attemptedDownload.current, profileId)) {
      return;
    }
    // 点开或翻到缺图即请求附件；网络偏好只控制列表预取。取消后由用户决定是否重试。
    attemptedDownload.current = profileId;
    const alreadyQueued = useTransferQueueStore
      .getState()
      .tasks.some(
        (task) =>
          compareHash(task.profileId, profileId) &&
          task.type === 'download' &&
          (task.status === 'pending' || task.status === 'running' || task.status === 'waitForRetry')
      );
    if (!alreadyQueued) {
      onDownload(item);
    }
  }, [item, profileId, canDownload, onDownload]);
  const button = (
    label: string,
    icon: React.ComponentProps<typeof Ionicons>['name'] | React.ReactElement,
    press: () => void,
    selected?: boolean,
    disabled = false
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={press}
      style={[styles.button, disabled && styles.disabledButton]}
    >
      {typeof icon === 'string' ? (
        <Ionicons name={icon} size={24} color={theme.colors.primary} />
      ) : (
        icon
      )}
    </Pressable>
  );

  return (
    <NavigationOverlay
      onRequestClose={closePreview}
      allowBackgroundInteraction={phase === 'closing'}
    >
      <GestureHandlerRootView
        pointerEvents={phase === 'open' ? 'auto' : 'none'}
        onAccessibilityEscape={closePreview}
        style={styles.screen}
      >
        {phase !== 'closing' && (
          <StatusBar
            hidden={!controlsVisible}
            barStyle={theme.isDark ? 'light-content' : 'dark-content'}
          />
        )}
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor }, fadeStyle]}
        />
        <View
          style={styles.screen}
          onLayout={({ nativeEvent: { layout } }) =>
            setViewport({ width: layout.width, height: layout.height })
          }
        >
          {width > 0 && pageHeight > 0 && (
            <GestureDetector gesture={pageGestures.pager}>
              <Animated.FlatList
                style={pageStyle}
                onScroll={trackPageScroll}
                scrollEventThrottle={16}
                ref={list}
                contentInsetAdjustmentBehavior="never"
                automaticallyAdjustContentInsets={false}
                key={width}
                data={images}
                horizontal
                pagingEnabled
                directionalLockEnabled
                showsHorizontalScrollIndicator={false}
                initialScrollIndex={Math.max(0, activeIndex)}
                initialNumToRender={1}
                windowSize={3}
                keyExtractor={(image) => image.profileHash}
                getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
                onContentSizeChange={onContentSizeChange}
                renderItem={({ item: image, index }) => (
                  <HistoryImagePage
                    gestures={pageGestures}
                    item={image}
                    width={width}
                    height={pageHeight}
                    dismissY={dismissY}
                    progress={progress}
                    source={source}
                    onClose={closePreview}
                    turns={turns}
                    thumbnailTurns={thumbnailTurns}
                    pageIndex={index}
                    onToggleControls={toggleControls}
                    onError={(failed) => {
                      if (!hasImageAttachment(failed)) {
                        setMissingImages((previous) => new Set(previous).add(failed));
                      }
                    }}
                  />
                )}
              />
            </GestureDetector>
          )}
        </View>
        {controlsVisible && (
          <>
            <Animated.View
              pointerEvents="none"
              style={[styles.statusBackdrop, { height: insets.top, backgroundColor }, fadeStyle]}
            />
            <Animated.View pointerEvents="box-none" style={[styles.bottomOverlay, fadeStyle]}>
              <MessageToast message={message} onMessageShown={clearMessage} />
              <View
                style={[
                  styles.toolbar,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.divider,
                    paddingBottom: insets.bottom,
                  },
                ]}
              >
                {button(t('common.close'), 'arrow-back', closePreview)}
                {item && (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.actions}
                  >
                    {onDelete && button(t('common.delete'), 'trash-outline', deleteVisibleImage)}
                    {onStar &&
                      button(
                        t('history.tabStarred'),
                        <StarIcon size={24} color={theme.colors.primary} filled={!!item.starred} />,
                        () => onStar(item),
                        item.starred
                      )}
                    {profileId && transferType && (onDownload || onUpload) ? (
                      <>
                        {transferType === 'download' && (
                          <ImageDownloadProgress profileId={profileId} />
                        )}
                        {button(
                          t(
                            transferType === 'upload'
                              ? 'history.cancelUpload'
                              : 'history.cancelDownload'
                          ),
                          'close-circle-outline',
                          () => getHistoryTransferQueue().cancelTask(profileId, transferType)
                        )}
                      </>
                    ) : (
                      <>
                        {available &&
                          onUpload &&
                          item.syncStatus !== 1 &&
                          button(t('clipboard.upload'), 'cloud-upload-outline', () =>
                            onUpload(item)
                          )}
                        {canDownload &&
                          onDownload &&
                          button(t('clipboard.download'), 'cloud-download-outline', () =>
                            onDownload(item)
                          )}
                      </>
                    )}
                    {available && (
                      <>
                        {button(
                          t('clipboard.save'),
                          'download-outline',
                          saveImage,
                          undefined,
                          saveDisabled
                        )}
                        {button(t('clipboard.share'), 'share-outline', () => onShare(item))}
                        {onCopy && button(t('common.copy'), 'copy-outline', () => onCopy(item))}
                      </>
                    )}
                  </ScrollView>
                )}
              </View>
            </Animated.View>
          </>
        )}
      </GestureHandlerRootView>
    </NavigationOverlay>
  );
}
const styles = StyleSheet.create({
  screen: { flex: 1 },
  statusBackdrop: { position: 'absolute', top: 0, left: 0, right: 0 },
  bottomOverlay: { position: 'absolute', bottom: 0, left: 0, right: 0 },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  actions: { flexGrow: 1, justifyContent: 'flex-end' },
  downloadProgress: { alignSelf: 'center', fontSize: 14, fontVariant: ['tabular-nums'] },
  disabledButton: { opacity: 0.5 },
  button: { minWidth: 48, height: 52, alignItems: 'center', justifyContent: 'center' },
});

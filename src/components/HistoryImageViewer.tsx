import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Image,
  PixelRatio,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type ViewToken,
} from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  clamp,
  SensorType,
  scrollTo,
  useAnimatedRef,
  useAnimatedReaction,
  useAnimatedSensor,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDecay,
  withTiming,
  type SharedValue,
  type AnimatedRef,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { getImageDragTarget } from './historyImageDrag';
import { DOUBLE_TAP_SCALE, fitRotatedImage, nearestQuarterTurn } from './historyImageRotation';
import { hasImageAttachment, HistoryImage } from './HistoryImageTile';
import type { PreviewSource } from './historyImagePreviewSource';
import { ImagePreviewModal } from './ImagePreviewModal';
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
  measureSource: (hash: string) => PreviewSource | null;
  onClose: () => void;
  onStar?: ItemAction;
  onSave: ItemAction;
  onShare: ItemAction;
  onCopy?: ItemAction;
  onUpload?: ItemAction;
  onDownload?: ItemAction;
}

const viewabilityConfig = { itemVisiblePercentThreshold: 51 };
const DISMISS_DISTANCE = 64;

function ImageDownloadProgress({ profileId }: { profileId: string }) {
  const { t } = useTranslation();
  const { theme } = useTheme();
  const progress = useTransferQueueStore((state) => {
    const task = state.tasks.find(
      (entry) =>
        entry.profileId === profileId && entry.type === 'download' && entry.status === 'running'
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

/** 重力在屏幕平面上的投影决定照片朝向。平放或接近对角线时保留上一次方向。 */
function imageQuarterTurn(x: number, y: number, previous: number): number {
  'worklet';
  if (Math.hypot(x, y) < 4) {
    return previous;
  }
  if (Math.abs(x) > Math.abs(y) * 1.25) {
    return x > 0 ? -1 : 1;
  }
  if (Math.abs(y) > Math.abs(x) * 1.25) {
    return y > 0 ? 2 : 0;
  }
  return previous;
}

interface ImagePageProps {
  item: HistoryItem;
  width: number;
  height: number;
  turns: SharedValue<number>;
  thumbnailTurns: SharedValue<number>;
  dismissY: SharedValue<number>;
  progress: SharedValue<number>;
  source: SharedValue<PreviewSource | null>;
  onClose: () => void;
  pageIndex: number;
  pageCount: number;
  list: AnimatedRef<FlatList<HistoryItem>>;
  onToggleControls: () => void;
  onError: ItemAction;
}

function ImagePage({
  item,
  width,
  height,
  turns,
  thumbnailTurns,
  dismissY,
  progress,
  source,
  onClose,
  pageIndex,
  pageCount,
  list,
  onError,
  onToggleControls,
}: ImagePageProps) {
  const [pixels, setPixels] = useState<{ width: number; height: number } | null>();
  const uri = item.fileUri;
  const needsDimensions = !pixels;
  useEffect(() => {
    // Android 从限尺寸的预览加载事件取像素大小，避免为了测量再解码一次原图。
    if (Platform.OS === 'android' || !uri || !needsDimensions) {
      return;
    }
    let active = true;
    const setSize = (size: { width: number; height: number } | null) => {
      if (active) {
        setPixels(size);
      }
    };
    Image.getSize(uri).then(setSize, () => setSize(null));
    return () => {
      active = false;
    };
  }, [uri, item, needsDimensions]);
  const scale = useSharedValue(1);
  const offsetX = useSharedValue(0);
  const offsetY = useSharedValue(0);
  const start = useSharedValue({ scale: 1, x: 0, y: 0 });
  const panStart = useSharedValue({ origin: { x: 0, y: 0 }, limit: { x: 0, y: 0 } });
  const dragTarget = useSharedValue<ReturnType<typeof getImageDragTarget> | null>(null);
  const pageDrag = useSharedValue(0);
  // 图片视图的布局大小在旋转期间保持固定，只更新变换矩阵。
  const longSide = Math.max(width, height);
  // 一个原图像素对应一个屏幕像素。限制底层视图的长边，避免为大图创建超大视图。
  const hasSize = pixels && pixels.width > 0 && pixels.height > 0;
  const screenDensity = PixelRatio.get();
  const pixelsPerPoint = hasSize
    ? Math.max(screenDensity, Math.max(pixels.width, pixels.height) / longSide)
    : screenDensity;
  const originalScale = pixelsPerPoint / screenDensity;
  const imageWidth = hasSize
    ? pixels.width / pixelsPerPoint
    : Platform.OS === 'android'
      ? longSide
      : width;
  const imageHeight = hasSize
    ? pixels.height / pixelsPerPoint
    : Platform.OS === 'android'
      ? longSide
      : height;
  const fitted = useDerivedValue(() => {
    if (!imageWidth || !imageHeight || !width || !height) {
      return { width, height, scale: 1, doubleTapScale: DOUBLE_TAP_SCALE };
    }
    return fitRotatedImage(imageWidth, imageHeight, width, height, turns.value, originalScale);
  });

  function panLimit(zoom: number) {
    'worklet';
    return {
      x: Math.max(0, (fitted.value.width * zoom - width) / 2),
      y: Math.max(0, (fitted.value.height * zoom - height) / 2),
    };
  }

  function boundedOffset(x: number, y: number, zoom: number) {
    'worklet';
    const limit = panLimit(zoom);
    return { x: clamp(x, -limit.x, limit.x), y: clamp(y, -limit.y, limit.y) };
  }

  function stopImageMotion() {
    'worklet';
    cancelAnimation(scale);
    cancelAnimation(offsetX);
    cancelAnimation(offsetY);
  }

  function moveImage(x: number, y: number, zoom: number) {
    'worklet';
    const position = boundedOffset(x, y, zoom);
    offsetX.value = position.x;
    offsetY.value = position.y;
  }

  const pinch = Gesture.Pinch()
    .enabled(!!item.fileUri)
    .onStart((event) => {
      stopImageMotion();
      const origin = boundedOffset(offsetX.value, offsetY.value, scale.value);
      start.value = {
        scale: scale.value,
        x: event.focalX - width / 2 - origin.x,
        y: event.focalY - height / 2 - origin.y,
      };
    })
    .onUpdate((event) => {
      const maxScale = Math.max(5, fitted.value.doubleTapScale, start.value.scale);
      const next = clamp(start.value.scale * event.scale, 1, maxScale);
      const factor = next / start.value.scale;
      moveImage(
        event.focalX - width / 2 - start.value.x * factor,
        event.focalY - height / 2 - start.value.y * factor,
        next
      );
      scale.value = next;
    });

  function movePager(distance: number, animated: boolean) {
    'worklet';
    scrollTo(list, pageIndex * width - distance, 0, animated);
  }

  const pan = Gesture.Pan()
    .onTouchesDown((event) => {
      if (event.numberOfTouches > 1) {
        // 双指接管后，即使先抬起一指，也不再恢复本次触摸的翻页或退出。
        dragTarget.value = null;
        if (pageDrag.value !== 0) {
          movePager(0, false);
          pageDrag.value = 0;
        }
        dismissY.value = 0;
        return;
      }
      stopImageMotion();
      panStart.value = {
        origin: boundedOffset(offsetX.value, offsetY.value, scale.value),
        limit: panLimit(scale.value),
      };
      dragTarget.value = 'pending';
    })
    .onUpdate((event) => {
      if (dragTarget.value === null || event.numberOfPointers !== 1) {
        return;
      }
      const { translationX, translationY } = event;
      const { origin, limit } = panStart.value;
      if (dragTarget.value === 'pending') {
        dragTarget.value = getImageDragTarget(origin, limit, translationX, translationY);
      }
      switch (dragTarget.value) {
        case 'image':
          moveImage(origin.x + translationX, origin.y + translationY, scale.value);
          break;
        case 'previous':
        case 'next': {
          const previous = dragTarget.value === 'previous' && pageIndex > 0;
          const next = dragTarget.value === 'next' && pageIndex < pageCount - 1;
          const distance = clamp(translationX, next ? -width : 0, previous ? width : 0);
          if (distance !== pageDrag.value) {
            pageDrag.value = distance;
            movePager(distance, false);
          }
          break;
        }
        case 'dismissUp':
          dismissY.value = Math.min(0, translationY);
          break;
        case 'dismissDown':
          dismissY.value = Math.max(0, translationY);
          break;
      }
    })
    .onFinalize((event, success) => {
      const target = dragTarget.value;
      dragTarget.value = null;
      if (success && target === 'image') {
        const limit = panLimit(scale.value);
        offsetX.value = withDecay({ velocity: event.velocityX, clamp: [-limit.x, limit.x] });
        offsetY.value = withDecay({ velocity: event.velocityY, clamp: [-limit.y, limit.y] });
        return;
      }
      if (pageDrag.value !== 0) {
        const distance = pageDrag.value;
        const flick = Math.abs(distance) > 12 && Math.sign(distance) * event.velocityX > 600;
        const turn = success && (Math.abs(distance) >= width / 4 || flick);
        movePager(turn ? Math.sign(distance) * width : 0, true);
        pageDrag.value = 0;
      } else if (target === 'dismissUp' || target === 'dismissDown') {
        if (success && Math.abs(dismissY.value) >= DISMISS_DISTANCE) {
          scheduleOnRN(onClose);
        } else {
          dismissY.value = withTiming(0, { duration: 180 });
        }
      }
    });
  const doubleTap = Gesture.Tap()
    .enabled(!!uri)
    .numberOfTaps(2)
    .maxDelay(350)
    // 原生双击以第一次落点为基准，给第二次落点留出指腹偏移的空间。
    .maxDistance(48)
    .onTouchesDown((event, manager) => {
      if (event.numberOfTouches > 1) {
        manager.fail();
      }
    })
    .onEnd((event, success) => {
      if (!success) {
        return;
      }
      const next = scale.value > 1 ? 1 : fitted.value.doubleTapScale;
      const target = boundedOffset(
        (width / 2 - event.x) * (next - 1),
        (height / 2 - event.y) * (next - 1),
        next
      );
      offsetX.value = withTiming(target.x, { duration: 200 });
      offsetY.value = withTiming(target.y, { duration: 200 });
      scale.value = withTiming(next, { duration: 200 });
    });
  const tap = Gesture.Tap()
    .maxDistance(8)
    .onTouchesDown((event, manager) => {
      if (event.numberOfTouches > 1) {
        manager.fail();
      }
    })
    .onEnd((_event, success) => {
      if (success) {
        scheduleOnRN(onToggleControls);
      }
    });
  const cropStyle = useAnimatedStyle(() => {
    const from = source.value;
    const remaining = 1 - progress.value;
    if (!from) {
      return { left: 0, top: 0, width, height, borderRadius: 0, opacity: progress.value };
    }
    return {
      left: from.x * remaining,
      top: from.y * remaining,
      width: width + (from.width - width) * remaining,
      height: height + (from.height - height) * remaining,
      borderRadius: from.radius * remaining,
      opacity: 1,
    };
  });
  const imageStyle = useAnimatedStyle(() => {
    const position = boundedOffset(offsetX.value, offsetY.value, scale.value);
    const p = progress.value;
    const from = source.value;
    // 按来源卡片的图片显示方式匹配缩略图，再展开到预览页。
    const fitSource = from?.resizeMode === 'contain' ? Math.min : Math.max;
    const initialScale =
      from && imageWidth > 0 && imageHeight > 0
        ? fitSource(from.imageWidth / imageWidth, from.imageHeight / imageHeight)
        : fitted.value.scale;
    const previewScale = fitted.value.scale * scale.value;
    const shiftX = from ? from.centerX - (from.x + from.width / 2) : 0;
    const shiftY = from ? from.centerY - (from.y + from.height / 2) : 0;
    return {
      transform: [
        { translateX: position.x * p + shiftX * (1 - p) },
        { translateY: (position.y + dismissY.value) * p + shiftY * (1 - p) },
        { rotate: `${(thumbnailTurns.value * (1 - p) + turns.value * p) * 90}deg` },
        { scale: initialScale + (previewScale - initialScale) * p },
      ],
    };
  });
  return (
    <GestureDetector
      gesture={Gesture.Race(Gesture.Exclusive(doubleTap, tap), Gesture.Simultaneous(pinch, pan))}
    >
      <View style={[styles.page, { width, height }]} collapsable={false}>
        <Animated.View style={[styles.crop, cropStyle]}>
          <Animated.View
            style={[styles.image, { width: imageWidth, height: imageHeight }, imageStyle]}
          >
            {height > 0 && (!uri || pixels !== undefined || Platform.OS === 'android') && (
              <HistoryImage
                item={item}
                fullSize
                onError={onError}
                onLoad={
                  Platform.OS === 'android' && needsDimensions
                    ? (event) => {
                        const { width, height } = event.nativeEvent.source;
                        if (width > 0 && height > 0) {
                          setPixels({ width, height });
                        }
                      }
                    : undefined
                }
              />
            )}
          </Animated.View>
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

/** 当前历史分类中的图片浏览器。底栏操作始终作用于当前可见图片。 */
export function HistoryImageViewer({
  images,
  initialHash,
  initialSource,
  measureSource,
  onClose,
  onStar,
  onSave,
  onShare,
  onCopy,
  onUpload,
  onDownload,
}: Props) {
  const { width } = useWindowDimensions();
  const [controlsVisible, setControlsVisible] = useState(true);
  const toggleControls = useCallback(() => setControlsVisible((visible) => !visible), []);
  const [pageHeight, setPageHeight] = useState(0);
  const dismissY = useSharedValue(0);
  const progress = useSharedValue(0);
  const source = useSharedValue(initialSource);
  const closing = useRef(false);
  const started = useRef(false);
  const [interactive, setInteractive] = useState(false);
  useEffect(() => {
    if (pageHeight > 0 && !started.current && !closing.current) {
      started.current = true;
      progress.value = withTiming(1, { duration: 300 }, (finished) => {
        if (finished) {
          scheduleOnRN(setInteractive, true);
        }
      });
    }
  }, [pageHeight, progress]);

  const fadeStyle = useAnimatedStyle(() => ({
    opacity:
      progress.value * (1 - clamp(Math.abs(dismissY.value) / Math.max(1, pageHeight * 0.5), 0, 1)),
  }));
  const list = useAnimatedRef<FlatList<HistoryItem>>();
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
  const [activeHash, setActiveHash] = useState(initialHash);
  const [missingImages, setMissingImages] = useState(() => new Set<HistoryItem>());
  const initialIndex = Math.max(
    0,
    images.findIndex((image) => image.profileHash === activeHash)
  );
  const item = images[initialIndex];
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
    setInteractive(false);
    thumbnailTurns.value = nearestQuarterTurn(turns.value, 0);
    source.value = item ? measureSource(item.profileHash) : null;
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
          task.profileId === profileId && (task.status === 'running' || task.status === 'pending')
      )?.type
  );
  const attemptedDownload = useRef<string | null>(null);
  useEffect(() => {
    if (attemptedDownload.current !== profileId) {
      attemptedDownload.current = null;
    }
    if (!item || !profileId || !canDownload || !onDownload || closing.current) {
      return;
    }
    if (attemptedDownload.current === profileId) {
      return;
    }
    // 点开或翻到缺图即请求附件；网络偏好只控制列表预取。取消后由用户决定是否重试。
    attemptedDownload.current = profileId;
    const alreadyQueued = useTransferQueueStore
      .getState()
      .tasks.some(
        (task) =>
          task.profileId === profileId &&
          task.type === 'download' &&
          (task.status === 'pending' || task.status === 'running' || task.status === 'waitForRetry')
      );
    if (!alreadyQueued) {
      onDownload(item);
    }
  }, [item, profileId, canDownload, onDownload]);
  const onPageChanged = useRef(({ viewableItems }: { viewableItems: ViewToken<HistoryItem>[] }) => {
    const visible = viewableItems[0];
    if (visible) {
      setActiveHash(visible.item.profileHash);
    }
  }).current;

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
    <ImagePreviewModal onRequestClose={closePreview} statusBarHidden={!controlsVisible}>
      <GestureHandlerRootView
        pointerEvents={interactive ? 'auto' : 'none'}
        onAccessibilityEscape={closePreview}
        style={styles.screen}
      >
        <StatusBar
          hidden={!controlsVisible}
          barStyle={theme.isDark ? 'light-content' : 'dark-content'}
          backgroundColor="transparent"
        />
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor }, fadeStyle]}
        />
        <FlatList
          ref={list}
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustContentInsets={false}
          onLayout={(event) => setPageHeight(event.nativeEvent.layout.height)}
          key={width}
          data={images}
          horizontal
          scrollEnabled={false}
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={initialIndex}
          initialNumToRender={1}
          windowSize={3}
          keyExtractor={(image) => image.profileHash}
          getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
          viewabilityConfig={viewabilityConfig}
          onViewableItemsChanged={onPageChanged}
          renderItem={({ item: image, index }) => (
            <ImagePage
              key={image.fileUri ?? image.profileHash}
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
              pageCount={images.length}
              list={list}
              onToggleControls={toggleControls}
              onError={(failed) => {
                if (!hasImageAttachment(failed)) {
                  setMissingImages((previous) => new Set(previous).add(failed));
                }
              }}
            />
          )}
        />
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
                {button(t('common.back'), 'arrow-back', closePreview)}
                {item && (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.actions}
                  >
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
    </ImagePreviewModal>
  );
}
const styles = StyleSheet.create({
  screen: { flex: 1 },
  statusBackdrop: { position: 'absolute', top: 0, left: 0, right: 0 },
  bottomOverlay: { position: 'absolute', bottom: 0, left: 0, right: 0 },
  crop: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  image: { alignItems: 'center', justifyContent: 'center' },
  page: { overflow: 'hidden', justifyContent: 'center', alignItems: 'center' },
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

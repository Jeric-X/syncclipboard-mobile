import { hashKey } from '@/utils/clipboard/profileId';
import { useEffect, useState } from 'react';
import { Image, I18nManager, PixelRatio, Platform, StyleSheet, View } from 'react-native';
import {
  GestureDetector,
  GestureStateManager,
  useCompetingGestures,
  useExclusiveGestures,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
  type GestureTouchEvent,
} from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  clamp,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDecay,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import {
  getDismissOffset,
  getImageDragTarget,
  getPageDragTravel,
  releaseImagePagingOwner,
} from './historyImageDrag';
import { pageCoordinate } from './historyImagePagination';
import { DOUBLE_TAP_SCALE, fitRotatedImage } from './historyImageRotation';
import { HistoryImage } from './HistoryImageTile';
import type { ImagePageGestures } from './useHistoryImagePager';
import type { PreviewSource } from './historyImagePreviewSource';
import type { HistoryItem } from '@/types/clipboard';

const DISMISS_DISTANCE = 64;
const PAGE_TURN_WIDTH_FRACTION = 3 / 16;
const PAGE_FLICK_MIN_DISTANCE = 9;
const PAGE_FLICK_MIN_VELOCITY = 450;

type ZoomAnchor = { scale: number; x: number; y: number };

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
  gestures: ImagePageGestures;
  onToggleControls: () => void;
  onError: (item: HistoryItem) => void;
}

export function HistoryImagePage({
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
  gestures: {
    pageKeys,
    displayedLayout,
    pager,
    scrollX,
    pageDrag,
    visibleKey,
    snapTarget,
    scrollPager,
    pagingOwner,
    isSettledPage,
  },
  onError,
  onToggleControls,
}: ImagePageProps) {
  const uri = item.fileUri;
  type Measurement = { uri: string; size: { width: number; height: number } | null };
  const [measurement, setMeasurement] = useState<Measurement>();
  const pixels = measurement?.uri === uri ? measurement?.size : undefined;
  useEffect(() => {
    if (!uri || Platform.OS === 'android') {
      return;
    }
    let active = true;
    const setSize = (size: { width: number; height: number } | null) => {
      if (active) {
        setMeasurement({ uri, size });
      }
    };
    Image.getSize(uri).then(setSize, () => setSize(null));
    return () => {
      active = false;
    };
  }, [uri]);
  const scale = useSharedValue(1);
  const offsetX = useSharedValue(0);
  const offsetY = useSharedValue(0);
  const zoomAnchor = useSharedValue<ZoomAnchor | null>(null);
  const settlingOffset = useSharedValue({ x: 0, y: 0 });
  const start = useSharedValue({ scale: 1, x: 0, y: 0, extra: { x: 0, y: 0 } });
  const panStart = useSharedValue({ origin: { x: 0, y: 0 }, limit: { x: 0, y: 0 } });
  const dragTarget = useSharedValue<ReturnType<typeof getImageDragTarget> | null>(null);
  const dismissStart = useSharedValue(0);
  const coasting = useSharedValue(false);
  // 图片视图的布局大小在旋转期间保持固定，只更新变换矩阵。
  const longSide = Math.max(width, height);
  // 一个原图像素对应一个屏幕像素。限制底层视图的长边，避免为大图创建超大视图。
  const hasSize = pixels && pixels.width > 0 && pixels.height > 0;
  const screenDensity = PixelRatio.get();
  const pixelsPerPoint = hasSize
    ? Math.max(screenDensity, Math.max(pixels.width, pixels.height) / longSide)
    : screenDensity;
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
    return fitRotatedImage(imageWidth, imageHeight, width, height, turns.value);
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

  function zoomPosition(anchor: ZoomAnchor, zoom: number) {
    'worklet';
    // 只约束放大端的位置，沿同一条路径缩放和平移，避免中途碰到逐帧变化的边界。
    const end = boundedOffset(anchor.x, anchor.y, anchor.scale);
    const fraction = (zoom - 1) / (anchor.scale - 1);
    return { x: end.x * fraction, y: end.y * fraction };
  }

  function settleImage() {
    'worklet';
    const extra = settlingOffset.value;
    if (extra.x || extra.y) {
      settlingOffset.value = withTiming({ x: 0, y: 0 }, { duration: 120 });
    }
  }

  function stopImageMotion() {
    'worklet';
    cancelAnimation(scale);
    cancelAnimation(offsetX);
    cancelAnimation(offsetY);
    const anchor = zoomAnchor.value;
    if (anchor) {
      const position = zoomPosition(anchor, scale.value);
      const origin = boundedOffset(position.x, position.y, scale.value);
      zoomAnchor.value = null;
      offsetX.value = origin.x;
      offsetY.value = origin.y;
      // 回弹只影响显示，拖动、翻页和退出仍从正常边界内开始。
      settlingOffset.value = { x: position.x - origin.x, y: position.y - origin.y };
    }
  }

  function moveImage(x: number, y: number, zoom: number) {
    'worklet';
    const position = boundedOffset(x, y, zoom);
    offsetX.value = position.x;
    offsetY.value = position.y;
    return position;
  }

  // 与横向 FlatList 的 scrollToIndex 使用同一个从左起算的页偏移。
  const pageCount = pageKeys.length;
  const rtl = I18nManager.isRTL;
  const pageFromLeft = pageCoordinate(pageIndex, pageCount, rtl);
  const pageKey = hashKey(item.profileHash);
  useEffect(() => {
    return () => scheduleOnUI(releaseImagePagingOwner, pagingOwner, pageKey);
  }, [pageKey, pagingOwner]);
  function otherPageIsDragging() {
    'worklet';
    return pagingOwner.value !== null && pagingOwner.value !== pageKey;
  }

  const pinch = usePinchGesture({
    enabled: !!uri,
    block: pager,
    onTouchesDown: (event) => {
      if (otherPageIsDragging()) {
        GestureStateManager.fail(event.handlerTag);
        return;
      }
      // 手指落在翻页途中露出的图片上时，这次捏合不能接管翻页。
      if (event.numberOfTouches === 2 && !isSettledPage(pageKey)) {
        GestureStateManager.fail(event.handlerTag);
      }
    },
    onActivate: (event) => {
      stopImageMotion();
      // 捏合时固定手指下的内容，松手后再收回剩余越界量。
      cancelAnimation(settlingOffset);
      const origin = boundedOffset(offsetX.value, offsetY.value, scale.value);
      start.value = {
        scale: scale.value,
        extra: settlingOffset.value,
        x: event.focalX - width / 2 - origin.x - settlingOffset.value.x,
        y: event.focalY - height / 2 - origin.y - settlingOffset.value.y,
      };
    },
    onUpdate: (event) => {
      const maxScale = Math.max(5, fitted.value.doubleTapScale, start.value.scale);
      const next = clamp(start.value.scale * event.scale, 1, maxScale);
      const factor = next / start.value.scale;
      const x = event.focalX - width / 2 - start.value.x * factor;
      const y = event.focalY - height / 2 - start.value.y * factor;
      const position = moveImage(x, y, next);
      // 以接管时的越界量为限，焦点往返移动时能沿原路返回。
      const extra = start.value.extra;
      if (extra.x || extra.y) {
        settlingOffset.value = {
          x: clamp(x - position.x, Math.min(0, extra.x), Math.max(0, extra.x)),
          y: clamp(y - position.y, Math.min(0, extra.y), Math.max(0, extra.y)),
        };
      }
      scale.value = next;
    },
    onDeactivate: settleImage,
  });

  // 手指从当前画面续拖，但每次有效滑动都从上次已选的目标图推进一页。
  function dragOffset(originX: number, travel: number) {
    'worklet';
    const layout = displayedLayout.value;
    const lastOffset = (layout.keys.length - 1) * layout.width;
    return clamp(originX - clamp(travel, -layout.width, layout.width), 0, lastOffset);
  }

  function finishPageDrag(step: number, animated: boolean) {
    'worklet';
    const drag = pageDrag.value;
    if (!drag || pagingOwner.value !== pageKey) {
      return;
    }
    const { keys, width: pageWidth } = displayedLayout.value;
    const count = keys.length;
    const index = keys.indexOf(drag.baseKey);
    const from = scrollX.value ?? dragOffset(drag.originX, drag.travel);
    const destination =
      index < 0 ? Math.round(from / pageWidth) : pageCoordinate(index, count, rtl) + step;
    const page = clamp(destination, 0, count - 1);
    const hash = keys[pageCoordinate(page, count, rtl)];
    const settled =
      from === page * pageWidth && snapTarget.value === null && visibleKey.value === hash;
    if (!settled) {
      scrollPager(page * pageWidth, from, animated ? hash : null);
    }
    pageDrag.value = null;
  }

  function updateDrag(translationX: number, translationY: number) {
    'worklet';
    const { origin, limit } = panStart.value;
    if (dragTarget.value === 'pending') {
      dragTarget.value = getImageDragTarget(origin, limit, translationX, translationY);
      if (dragTarget.value === 'previous' || dragTarget.value === 'next') {
        if (!displayedLayout.value.keys.length) {
          dragTarget.value = null;
          return;
        }
        pagingOwner.value = pageKey;
        pageDrag.value = {
          baseKey: snapTarget.value?.hash ?? visibleKey.value,
          originX: scrollX.value ?? pageFromLeft * width,
          travel: 0,
          turnOrigin: 0,
        };
      }
      if (dragTarget.value === 'dismissUp' || dragTarget.value === 'dismissDown') {
        cancelAnimation(dismissY);
        dismissStart.value = dismissY.value;
      }
    }
    switch (dragTarget.value) {
      case 'image':
        moveImage(origin.x + translationX, origin.y + translationY, scale.value);
        break;
      case 'previous':
      case 'next': {
        const travel = getPageDragTravel(dragTarget.value, translationX, limit.x);
        const drag = pageDrag.value;
        if (drag && travel !== drag.travel && pagingOwner.value === pageKey) {
          const previous = dragOffset(drag.originX, drag.travel);
          const offset = dragOffset(drag.originX, travel);
          pageDrag.value = { ...drag, travel };
          if (offset !== previous || snapTarget.value !== null) {
            scrollPager(offset, scrollX.value ?? previous, null);
          }
        }
        break;
      }
      case 'dismissUp':
      case 'dismissDown':
        dismissY.value = getDismissOffset(
          dragTarget.value,
          dismissStart.value,
          translationY,
          limit.y
        );
        break;
    }
  }

  const pan = usePanGesture({
    block: pager,
    onTouchesDown: (event) => {
      if (otherPageIsDragging()) {
        GestureStateManager.fail(event.handlerTag);
        return;
      }
      if (event.numberOfTouches > 1) {
        // 双指接管后，即使先抬起一指，也不再恢复本次触摸的翻页或退出。
        dragTarget.value = null;
        if (pageDrag.value && isSettledPage(pageKey)) {
          pageDrag.value = { ...pageDrag.value, baseKey: pageKey };
        }
        finishPageDrag(0, false);
        dismissY.value = 0;
        return;
      }
      if (coasting.value) {
        cancelAnimation(offsetX);
        cancelAnimation(offsetY);
        coasting.value = false;
      }
      dragTarget.value = 'pending';
    },
    onActivate: () => {
      if (dragTarget.value !== 'pending') {
        return;
      }
      stopImageMotion();
      settleImage();
      panStart.value = {
        origin: boundedOffset(offsetX.value, offsetY.value, scale.value),
        limit: panLimit(scale.value),
      };
    },
    onUpdate: (event) => {
      if (dragTarget.value !== null && event.numberOfPointers === 1) {
        updateDrag(event.translationX, event.translationY);
      }
    },
    onDeactivate: (event) => {
      if (!event.canceled && dragTarget.value !== null) {
        updateDrag(event.translationX, event.translationY);
      }
      const target = dragTarget.value;
      if (!event.canceled && target === 'image') {
        coasting.value = true;
        const limit = panLimit(scale.value);
        offsetX.value = withDecay({ velocity: event.velocityX, clamp: [-limit.x, limit.x] });
        offsetY.value = withDecay({ velocity: event.velocityY, clamp: [-limit.y, limit.y] });
        return;
      }
      const drag = pageDrag.value;
      if (drag && pagingOwner.value === pageKey) {
        const distance = drag.travel - drag.turnOrigin;
        const flick =
          Math.abs(distance) > PAGE_FLICK_MIN_DISTANCE &&
          Math.sign(distance) * event.velocityX > PAGE_FLICK_MIN_VELOCITY;
        const farEnough = Math.abs(distance) >= width * PAGE_TURN_WIDTH_FRACTION;
        const turn = !event.canceled && (farEnough || flick);
        finishPageDrag(turn ? -Math.sign(distance) : 0, true);
      } else if (target === 'dismissUp' || target === 'dismissDown') {
        if (!event.canceled && Math.abs(dismissY.value) >= DISMISS_DISTANCE) {
          scheduleOnRN(onClose);
        } else {
          dismissY.value = withTiming(0, { duration: 180 });
        }
      }
    },
    onFinalize: () => {
      // 未激活就失败也要清理本次触摸，只有激活过的拖动才会进入 onDeactivate。
      dragTarget.value = null;
      releaseImagePagingOwner(pagingOwner, pageKey);
    },
  });

  function checkTap(event: GestureTouchEvent) {
    'worklet';
    if (otherPageIsDragging() || event.numberOfTouches > 1) {
      GestureStateManager.fail(event.handlerTag);
    }
  }

  const doubleTap = useTapGesture({
    enabled: !!uri,
    numberOfTaps: 2,
    maxDelay: 350,
    // 原生双击以第一次落点为基准，给第二次落点留出指腹偏移的空间。
    maxDistance: 48,
    onTouchesDown: checkTap,
    onDeactivate: (event) => {
      if (event.canceled || !hasSize) {
        return;
      }
      const zoomOut = scale.value > 1;
      const next = zoomOut ? 1 : fitted.value.doubleTapScale;
      const target = boundedOffset(
        (width / 2 - event.x) * (next - 1),
        (height / 2 - event.y) * (next - 1),
        next
      );
      // 放大途中再次双击，沿原路径返回，避免按中间帧的边界重新定位。
      if (!zoomOut) {
        zoomAnchor.value = { ...target, scale: next };
      } else if (!zoomAnchor.value) {
        const origin = boundedOffset(offsetX.value, offsetY.value, scale.value);
        zoomAnchor.value = { ...origin, scale: scale.value };
      }
      offsetX.value = target.x;
      offsetY.value = target.y;
      scale.value = withTiming(next, { duration: 200 }, (finished) => {
        if (finished) {
          zoomAnchor.value = null;
        }
      });
    },
  });
  const tap = useTapGesture({
    maxDistance: 8,
    onTouchesDown: checkTap,
    onDeactivate: (event) => {
      if (!event.canceled) {
        scheduleOnRN(onToggleControls);
      }
    },
  });
  const taps = useExclusiveGestures(doubleTap, tap);
  const movement = useSimultaneousGestures(pinch, pan);
  const gesture = useCompetingGestures(taps, movement);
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
    const position = zoomAnchor.value
      ? zoomPosition(zoomAnchor.value, scale.value)
      : boundedOffset(offsetX.value, offsetY.value, scale.value);
    const x = position.x + settlingOffset.value.x;
    const y = position.y + settlingOffset.value.y + dismissY.value;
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
        { translateX: x * p + shiftX * (1 - p) },
        { translateY: y * p + shiftY * (1 - p) },
        { rotate: `${(thumbnailTurns.value * (1 - p) + turns.value * p) * 90}deg` },
        { scale: initialScale + (previewScale - initialScale) * p },
      ],
    };
  });
  return (
    <GestureDetector gesture={gesture}>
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
                measureBeforeDisplay={
                  uri && !pixels ? (size) => setMeasurement({ uri, size }) : undefined
                }
              />
            )}
          </Animated.View>
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  crop: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  image: { alignItems: 'center', justifyContent: 'center' },
  page: { overflow: 'hidden', justifyContent: 'center', alignItems: 'center' },
});

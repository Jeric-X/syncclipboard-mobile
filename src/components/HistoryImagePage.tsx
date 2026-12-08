import React, { useEffect, useState } from 'react';
import { Image, I18nManager, PixelRatio, Platform, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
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
  gestures: { pageKeys, pager, scrollX, scrollPager, pagingOwner, isSettledPage },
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
  const start = useSharedValue({ scale: 1, x: 0, y: 0 });
  const panStart = useSharedValue({ origin: { x: 0, y: 0 }, limit: { x: 0, y: 0 } });
  const dragTarget = useSharedValue<ReturnType<typeof getImageDragTarget> | null>(null);
  const dismissStart = useSharedValue(0);
  const coasting = useSharedValue(false);
  const dragStartX = useSharedValue(0);
  const pageDrag = useSharedValue(0);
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

  // 与横向 FlatList 的 scrollToIndex 使用同一个从左起算的页偏移。
  const pageCount = pageKeys.length;
  const rtl = I18nManager.isRTL;
  const pageFromLeft = pageCoordinate(pageIndex, pageCount, rtl);
  const pageKey = item.profileHash;
  useEffect(() => {
    return () => scheduleOnUI(releaseImagePagingOwner, pagingOwner, pageKey);
  }, [pageKey, pagingOwner]);
  function otherPageIsDragging() {
    'worklet';
    return pagingOwner.value !== null && pagingOwner.value !== pageKey;
  }

  const pinch = Gesture.Pinch()
    .onTouchesDown((event, manager) => {
      if (otherPageIsDragging()) {
        manager.fail();
        return;
      }
      // 手指落在翻页途中露出的图片上时，这次捏合不能接管翻页。
      if (event.numberOfTouches === 2 && !isSettledPage(pageKey, pageFromLeft * width)) {
        manager.fail();
      }
    })
    .blocksExternalGesture(pager)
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
    const target = pageFromLeft * width - distance;
    const page = Math.round(target / width);
    const index = pageCoordinate(page, pageCount, rtl);
    scrollPager(target, scrollX.value ?? pageFromLeft * width, animated ? pageKeys[index] : null);
  }

  function updateDrag(translationX: number, translationY: number) {
    'worklet';
    const { origin, limit } = panStart.value;
    if (dragTarget.value === 'pending') {
      dragTarget.value = getImageDragTarget(origin, limit, translationX, translationY);
      if (dragTarget.value === 'previous' || dragTarget.value === 'next') {
        pagingOwner.value = pageKey;
        const pageX = pageFromLeft * width;
        dragStartX.value = pageX - (scrollX.value ?? pageX);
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
        const distance = clamp(
          dragStartX.value + travel,
          pageFromLeft < pageCount - 1 ? -width : 0,
          pageFromLeft > 0 ? width : 0
        );
        if (distance !== pageDrag.value) {
          pageDrag.value = distance;
          movePager(distance, false);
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

  const pan = Gesture.Pan()
    .blocksExternalGesture(pager)
    .onTouchesDown((event, manager) => {
      if (otherPageIsDragging()) {
        manager.fail();
        return;
      }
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
      if (coasting.value) {
        cancelAnimation(offsetX);
        cancelAnimation(offsetY);
        coasting.value = false;
      }
      dragTarget.value = 'pending';
    })
    .onStart(() => {
      if (dragTarget.value !== 'pending') {
        return;
      }
      stopImageMotion();
      panStart.value = {
        origin: boundedOffset(offsetX.value, offsetY.value, scale.value),
        limit: panLimit(scale.value),
      };
    })
    .onUpdate((event) => {
      if (dragTarget.value !== null && event.numberOfPointers === 1) {
        updateDrag(event.translationX, event.translationY);
      }
    })
    .onFinalize((event, success) => {
      if (success && dragTarget.value !== null) {
        updateDrag(event.translationX, event.translationY);
      }
      const target = dragTarget.value;
      releaseImagePagingOwner(pagingOwner, pageKey);
      dragTarget.value = null;
      if (success && target === 'image') {
        coasting.value = true;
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
      if (otherPageIsDragging() || event.numberOfTouches > 1) {
        manager.fail();
      }
    })
    .onEnd((event, success) => {
      if (!success || !hasSize) {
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
      if (otherPageIsDragging() || event.numberOfTouches > 1) {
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
                  uri && !pixels
                    ? (event) => {
                        const { width, height } = event.nativeEvent.source;
                        if (width > 0 && height > 0) {
                          setMeasurement({ uri, size: { width, height } });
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

import { hashKey } from '@/utils/clipboard/profileId';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FlatList, I18nManager, Platform, type NativeScrollEvent } from 'react-native';
import { useNativeGesture } from 'react-native-gesture-handler';
import {
  cancelAnimation,
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import {
  getScrolledPreviewHash,
  isPageSettled,
  pageCoordinate,
  reconcilePreviewDrag,
  resolvePreviewPosition,
  type PreviewDrag,
} from './historyImagePagination';
import type { HistoryItem } from '@/types/clipboard';

/** 按图片 ID 保存预览选择，将手势、系统滚动和列表布局映射到同一分页位置。 */
export function useHistoryImagePager(images: HistoryItem[], initialHash: string, width: number) {
  const list = useAnimatedRef<FlatList<HistoryItem>>();
  const scrollX = useSharedValue<number | null>(null);
  const pageDrag = useSharedValue<PreviewDrag | null>(null);
  const pagingOwner = useSharedValue<string | null>(null);
  const keys = useMemo(() => images.map((image) => hashKey(image.profileHash)), [images]);
  const displayedLayout = useSharedValue<{ keys: string[]; width: number }>({ keys: [], width: 0 });
  const visibleKey = useSharedValue(hashKey(initialHash));
  const [activeHash, setActiveHash] = useState(hashKey(initialHash));
  useAnimatedReaction(
    () => visibleKey.value,
    (key, previous) => {
      if (key !== previous) {
        scheduleOnRN(setActiveHash, key);
      }
    }
  );
  const rtl = I18nManager.isRTL;
  const snapTarget = useSharedValue<{ hash: string; offset: number } | null>(null);
  const androidSnapFrame = useSharedValue<number | null>(null);
  useAnimatedReaction(
    () => androidSnapFrame.value,
    (offset) => {
      if (offset !== null) {
        scrollTo(list, offset, 0, false);
      }
    }
  );
  const scrollPager = useCallback(
    (target: number, from: number, hash: string | null) => {
      'worklet';
      const shouldAnimate = hash !== null && Math.abs(target - from) >= 0.5;
      snapTarget.value = shouldAnimate ? { hash, offset: target } : null;
      if (Platform.OS === 'android') {
        // 原生 smoothScrollTo 的动画无法通过即时定位中止。由 UI 线程持有翻页动画。
        cancelAnimation(androidSnapFrame);
        if (shouldAnimate) {
          androidSnapFrame.value = from;
          androidSnapFrame.value = withTiming(target, { duration: 240 });
          return;
        }
        androidSnapFrame.value = null;
      }
      if (!shouldAnimate) {
        scrollX.value = target;
        const layout = displayedLayout.value;
        const index = pageCoordinate(Math.round(target / layout.width), layout.keys.length, rtl);
        const visible = hash ?? layout.keys[index];
        if (visible !== undefined) {
          visibleKey.value = visible;
        }
      }
      scrollTo(list, target, 0, shouldAnimate);
    },
    [androidSnapFrame, displayedLayout, list, rtl, scrollX, snapTarget, visibleKey]
  );
  const nativeDragging = useSharedValue(false);
  const readPageScroll = (event: NativeScrollEvent) => {
    'worklet';
    const offset = event.contentOffset.x;
    const layout = displayedLayout.value;
    const hash = getScrolledPreviewHash(
      layout.keys,
      layout.width,
      event.layoutMeasurement.width,
      event.contentSize.width,
      offset,
      rtl
    );
    if (hash === undefined) {
      return;
    }
    scrollX.value = offset;
    const target = snapTarget.value;
    visibleKey.value = hash;
    if (target?.hash === hash && Math.abs(offset - target.offset) < 0.5) {
      snapTarget.value = null;
    }
  };
  function beginNativeScroll() {
    'worklet';
    nativeDragging.value = true;
  }
  function endNativeScroll(event: NativeScrollEvent) {
    'worklet';
    readPageScroll(event);
    nativeDragging.value = false;
  }
  const trackPageScroll = useAnimatedScrollHandler({
    onScroll: readPageScroll,
    onBeginDrag: beginNativeScroll,
    onMomentumBegin: beginNativeScroll,
    onEndDrag: endNativeScroll,
    onMomentumEnd: endNativeScroll,
  });
  const pager = useNativeGesture({
    onFinalize: (event) => {
      if (event.canceled) {
        nativeDragging.value = false;
      }
    },
  });
  const activeIndex = keys.indexOf(activeHash);
  const item = images[activeIndex];
  const committed = useRef({ keys, width });
  const measuredWidth = useRef<number | null>(null);
  const reconcilePages = useCallback(
    (resized: boolean) => {
      const before = committed.current.keys;
      committed.current = { keys, width };
      if (width <= 0 || keys.length === 0) {
        return;
      }
      if (!resized) {
        const sameOrder =
          before.length === keys.length && before.every((key, i) => key === keys[i]);
        if (sameOrder) {
          return;
        }
      }
      scheduleOnUI(() => {
        'worklet';
        const current = visibleKey.value;
        const target = snapTarget.value;
        const previousIndex = Math.max(0, before.indexOf(current));
        const page = pageCoordinate(previousIndex, before.length, rtl);
        const offset = scrollX.value ?? page * width;
        if (resized) {
          nativeDragging.value = false;
          pagingOwner.value = null;
        }
        const moving =
          !resized && (target !== null || nativeDragging.value || pagingOwner.value !== null);
        const next = resolvePreviewPosition(before, keys, {
          visibleHash: current,
          snapHash: target?.hash ?? null,
          offset,
          width,
          rtl,
          moving,
        });
        displayedLayout.value = { keys, width };
        visibleKey.value = next.hash;
        const sameLayoutSize = !resized && before.length === keys.length;
        const alreadyPositioned =
          next.offset === scrollX.value && next.destination === (target?.offset ?? null);
        if (resized || pagingOwner.value === null) {
          pageDrag.value = null;
        } else if (pageDrag.value !== null) {
          pageDrag.value = reconcilePreviewDrag(
            pageDrag.value,
            before,
            keys,
            next,
            offset,
            width,
            rtl
          );
        }
        if (sameLayoutSize && alreadyPositioned) {
          return;
        }
        scrollPager(next.offset, offset, null);
        if (next.destination !== null) {
          scrollPager(next.destination, next.offset, target?.hash ?? null);
        }
      });
    },
    [
      displayedLayout,
      pageDrag,
      keys,
      nativeDragging,
      pagingOwner,
      rtl,
      scrollPager,
      scrollX,
      snapTarget,
      visibleKey,
      width,
    ]
  );

  useLayoutEffect(() => {
    const resized = width !== committed.current.width;
    // 等量换项不会触发 onContentSizeChange。数量改变时等原生布局完成后再定位。
    if (resized || keys.length === committed.current.keys.length) {
      reconcilePages(resized);
    }
  }, [width, keys, reconcilePages]);

  function onContentSizeChange(contentWidth: number) {
    // Android RTL 在布局时也会平移，等新内容宽度生效后再按图片对齐。
    if (width > 0 && Math.round(contentWidth / width) === keys.length) {
      const firstLayout = measuredWidth.current !== width;
      measuredWidth.current = width;
      reconcilePages(firstLayout);
    }
  }

  function isSettledPage(hash: string, expectedPage?: number) {
    'worklet';
    if (hash !== visibleKey.value || nativeDragging.value) {
      return false;
    }
    const layout = displayedLayout.value;
    const index = layout.keys.indexOf(hash);
    if (index < 0) {
      return false;
    }
    const page = pageCoordinate(index, layout.keys.length, rtl) * layout.width;
    if (expectedPage !== undefined && expectedPage !== page) {
      return false;
    }
    return isPageSettled(scrollX.value ?? page, page, snapTarget.value?.offset ?? null);
  }

  return {
    list,
    item,
    activeIndex,
    trackPageScroll,
    onContentSizeChange,
    isCurrentPageSettled: () =>
      pagingOwner.value === null &&
      !!item &&
      isSettledPage(
        hashKey(item.profileHash),
        pageCoordinate(activeIndex, keys.length, rtl) * width
      ),
    pageGestures: {
      pager,
      pageKeys: keys,
      displayedLayout,
      pageDrag,
      visibleKey,
      scrollX,
      snapTarget,
      scrollPager,
      pagingOwner,
      isSettledPage,
    },
  };
}

export type ImagePageGestures = ReturnType<typeof useHistoryImagePager>['pageGestures'];

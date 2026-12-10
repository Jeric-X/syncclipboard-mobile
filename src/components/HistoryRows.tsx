import React, { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef } from 'react';
import { FlashList, type FlashListProps, type FlashListRef } from '@shopify/flash-list';
import { createStore, useStore, type StoreApi } from 'zustand';
import { isLocalFileReady, type HistoryItem } from '@/types/clipboard';
import type { HistoryGridScrollRef } from './HistoryImageGrid';

type RenderRow = (info: { item: HistoryItem; visible: boolean }) => React.ReactElement | null;
type VisibleImages = StoreApi<ReadonlySet<string>>;

function DownloadableImageRow({
  item,
  visibility,
  renderItem,
}: {
  item: HistoryItem;
  visibility: VisibleImages;
  renderItem: RenderRow;
}) {
  const visible = useStore(visibility, (images) => images.has(item.profileHash));
  return renderItem({ item, visible });
}

/** 按图片身份订阅可见性，避免滚动时刷新整个列表和缓冲区。 */
export function HistoryRows({
  data,
  renderItem,
  activeListRef,
  trackVisibleImages,
  ...props
}: Omit<FlashListProps<HistoryItem>, 'renderItem'> & {
  activeListRef?: React.RefObject<HistoryGridScrollRef | null>;
  trackVisibleImages: boolean;
  renderItem: RenderRow;
}) {
  const list = useRef<FlashListRef<HistoryItem>>(null);
  const loaded = useRef(false);
  const frame = useRef<number | null>(null);
  // 数据或开关改变时，等待新布局确认可见图片。
  const visibility = useMemo(
    () => createStore<ReadonlySet<string>>(() => new Set()),
    [data, trackVisibleImages]
  );
  useImperativeHandle(
    activeListRef,
    () => ({
      scrollToOffset: (options) => list.current?.scrollToOffset(options),
    }),
    []
  );

  const updateVisibleImages = useCallback(() => {
    const current = list.current;
    if (!trackVisibleImages || !loaded.current || !current || !data?.length) {
      return;
    }
    const { startIndex, endIndex } = current.computeVisibleIndices();
    const top = current.getAbsoluteLastScrollOffset() - current.getFirstItemOffset();
    const bottom = top + current.getWindowSize().height;
    const images = new Set<string>();
    for (let i = startIndex; i <= endIndex; i++) {
      const item = data[i];
      if (item?.type !== 'Image' || isLocalFileReady(item)) {
        continue;
      }
      const layout = current.getLayout(i);
      if (layout?.isHeightMeasured && layout.y < bottom && layout.y + layout.height > top) {
        images.add(item.profileHash);
      }
    }
    const previous = visibility.getState();
    if (previous.size !== images.size || [...images].some((id) => !previous.has(id))) {
      visibility.setState(images, true);
    }
  }, [data, trackVisibleImages, visibility]);

  const afterLayout = useCallback(() => {
    if (frame.current === null) {
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        updateVisibleImages();
      });
    }
  }, [updateVisibleImages]);
  useLayoutEffect(() => {
    if (trackVisibleImages) {
      afterLayout();
    }
    return () => {
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current);
        frame.current = null;
      }
    };
  }, [afterLayout, trackVisibleImages]);

  return (
    <FlashList
      {...props}
      ref={list}
      data={data}
      onLoad={() => {
        loaded.current = true;
        updateVisibleImages();
      }}
      onCommitLayoutEffect={trackVisibleImages ? afterLayout : undefined}
      onScroll={trackVisibleImages ? updateVisibleImages : undefined}
      renderItem={({ item, target }) => {
        if (target === 'Cell' && item.type === 'Image' && !isLocalFileReady(item)) {
          return (
            <DownloadableImageRow item={item} renderItem={renderItem} visibility={visibility} />
          );
        }
        return renderItem({ item, visible: false });
      }}
    />
  );
}

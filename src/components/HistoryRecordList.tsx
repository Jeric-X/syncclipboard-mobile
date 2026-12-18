import { compareHash } from '@/utils/clipboard/profileId';
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  type ScrollViewInstance,
  Text,
  Pressable,
  AccessibilityInfo,
  AppState,
  ActivityIndicator,
  StyleSheet,
  View,
  type ViewStyle,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useAnimatedReaction,
  type SharedValue,
  useAnimatedProps,
  useReducedMotion,
  useAnimatedRef,
  useScrollOffset,
  ReduceMotion,
  useSharedValue,
  withTiming,
  withDelay,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { FlashList, type FlashListProps, type FlashListRef } from '@shopify/flash-list';
import type { PreviewOffset } from './historyImagePreviewSource';
import type { HistoryImageLayout } from '@/hooks/useHistoryDisplaySettings';
import type { HistoryItem } from '@/types/clipboard';

import { useTheme } from '@/hooks/useTheme';
import { useTranslation } from 'react-i18next';
import { AlbumDisplay } from './HistoryImageTile';
import { GridThumbnails } from './historyGridThumbnails';
import { startOfDay } from './historyBrowse';

export interface HistoryListRef {
  previewOffset: PreviewOffset;
  scrollToOffset: (options: { offset: number; animated?: boolean }) => void;
}

type DayRow = { day: number; count: number; key: string };
const dayPadding = 17;
const indicatorWidth = 8;
// 6 同时是两列和三列的整行数。切换布局时只换宽度，图片留在同一个回收单元内。
const photosPerBlock = 6;
type ImageRow = { photos: HistoryItem[]; profileHash: string };
type HistoryListRow = HistoryItem | DayRow | ImageRow;
type HistoryRecordListProps = Pick<
  FlashListProps<HistoryListRow>,
  | 'contentInsetAdjustmentBehavior'
  | 'onEndReached'
  | 'onEndReachedThreshold'
  | 'ListEmptyComponent'
  | 'refreshing'
  | 'onRefresh'
> & {
  data: HistoryItem[];
  imageLayout?: HistoryImageLayout;
  syncing?: boolean;
  bottomSpace: number;
  onDate: () => void;
  sortField: 'timestamp' | 'lastAccessed';
  jumpRef?: React.Ref<(day: number) => void>;
  renderItem: (info: { item: HistoryItem }) => React.ReactElement;
  ref?: React.Ref<HistoryListRef>;
};

const duration = 210;
const slide = { duration, reduceMotion: ReduceMotion.Never };
const fade = { duration: 100, reduceMotion: ReduceMotion.Never };
type Presentation = { data: HistoryItem[]; added: number; until: number };
const RowIndex = React.createContext<number[]>([]);
const Motion = React.createContext<Presentation>({ data: [], added: 0, until: 0 });

const BlockTop = React.createContext<SharedValue<number> | null>(null);
type AlbumViewport = {
  offset: SharedValue<number>;
  height: SharedValue<number>;
  header: SharedValue<number>;
};

/** 保留六张一组的回收结构。用行位置和图片实际高度判断可见性，只在跨越边界时通知 JS。 */
function AlbumPhoto({
  children,
  thumbnails,
  viewport,
  active,
  style,
}: {
  children: React.ReactNode;
  thumbnails: GridThumbnails;
  viewport: AlbumViewport;
  active: boolean;
  style: ViewStyle;
}) {
  const block = React.useContext(BlockTop);
  const row = useSharedValue(0);
  const imageHeight = useSharedValue(0);
  const [visible, setVisible] = useState(false);
  useAnimatedReaction(
    () => {
      if (!active || !block || !imageHeight.value || !viewport.height.value) {
        return false;
      }
      const top = block.value + row.value - viewport.offset.value;
      return top < viewport.height.value && top + imageHeight.value > viewport.header.value;
    },
    (next, previous) => {
      if (next !== previous) {
        scheduleOnRN(setVisible, next);
      }
    }
  );
  const display = useMemo(
    () => ({ thumbnails, visible: active && visible, imageHeight }),
    [thumbnails, active, visible, imageHeight]
  );
  return (
    <View
      style={style}
      onLayout={(event) => {
        row.value = event.nativeEvent.layout.y;
      }}
    >
      <AlbumDisplay.Provider value={display}>{children}</AlbumDisplay.Provider>
    </View>
  );
}

/** FlashList 分多次测量可变高度。让内容从上次可见的位置移动到每次测量的新位置。 */
function HistoryCell({
  index,
  style,
  ref,
  children,
  ...props
}: React.ComponentProps<typeof View> & {
  index: number;
  ref?: React.Ref<View>;
  style: ViewStyle & { top: number };
}) {
  const { data, added, until } = React.useContext(Motion);
  const itemIndex = React.useContext(RowIndex)[index];
  const hash = data[itemIndex]?.profileHash;
  const { top } = style;
  const position = useSharedValue(top);
  const incoming = itemIndex >= 0 && itemIndex < added;
  const animating = Date.now() < until;
  const startingOpacity = added === 1 ? 0 : 0.4;
  const opacity = useSharedValue(incoming && animating ? startingOpacity : 1);
  const previous = useRef<{ hash?: string; top: number } | null>(null);
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { hash, top };
    if (last && compareHash(last.hash, hash)) {
      if (last.top !== top) {
        position.value = animating ? withTiming(top, slide) : top;
      }
      return;
    }
    position.value = top;
    if (animating && incoming) {
      opacity.value = startingOpacity;
      opacity.value = withDelay(added === 1 ? 110 : 0, withTiming(1, fade), ReduceMotion.Never);
    } else {
      opacity.value = 1;
    }
  }, [added, animating, hash, incoming, opacity, position, startingOpacity, top]);
  // top 由 FlashList 在测量时同步更新。仅对插入动画应用偏移，避免换列后沿用上一帧的行位置。
  const motion = useAnimatedStyle(() => ({
    transform: [{ translateY: animating ? position.value - top : 0 }],
    opacity: animating ? opacity.value : 1,
  }));
  const touch = useAnimatedProps(() => ({
    pointerEvents: animating && opacity.value < 0.85 ? ('none' as const) : ('auto' as const),
  }));
  return (
    <Animated.View
      {...props}
      ref={ref}
      style={[style, motion]}
      animatedProps={touch}
      collapsable={false}
    >
      <BlockTop.Provider value={position}>{children}</BlockTop.Provider>
    </Animated.View>
  );
}

function prependedHistory(previous: HistoryItem[], next: HistoryItem[]) {
  const added = next.length - previous.length;
  if (added <= 0 || previous.length === 0) {
    return false;
  }
  return previous.every((item, index) =>
    compareHash(item.profileHash, next[index + added].profileHash)
  );
}

/** 顶部插入时先准备布局动画，再把同一小批记录交给 FlashList。 */
export function HistoryRecordList({
  data,
  renderItem,
  ref,
  onDate,
  imageLayout,
  syncing = false,
  bottomSpace,
  sortField,
  jumpRef,
  ...props
}: HistoryRecordListProps) {
  const list = useRef<FlashListRef<HistoryListRow>>(null);
  // 直接订阅底层 ScrollView，保留 FlashList 自己的滚动处理和回收逻辑。
  const scroll = useAnimatedRef<ScrollViewInstance>();
  const previewOffset = useScrollOffset(scroll);
  useLayoutEffect(() => {
    // 切换下拉刷新可能替换原生节点。FlashList 声明返回组件类型，实际返回挂载实例。
    const node: unknown = list.current?.getNativeScrollRef();
    if (node && node !== scroll.current) {
      previewOffset.value = 0;
      scroll(node as ScrollViewInstance);
    }
  });
  React.useImperativeHandle(
    ref,
    () => ({
      previewOffset,
      scrollToOffset: (options) => list.current?.scrollToOffset(options),
    }),
    [previewOffset]
  );
  const initialMotion = useReducedMotion();
  const [reducedMotion, setReducedMotion] = useState(initialMotion);
  React.useEffect(() => {
    let readInitial = true;
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      readInitial = false;
      setReducedMotion(enabled);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (readInitial) {
        setReducedMotion(enabled);
      }
    });
    return () => {
      readInitial = false;
      subscription.remove();
    };
  }, []);
  const [view, setView] = useState<Presentation>({ data, added: 0, until: 0 });
  const displayed = view.data;
  const pending = useRef(data);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLayoutEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    pending.current = data;
    if (data === displayed) {
      clearTimeout(timer.current);
      timer.current = undefined;
      return;
    }
    const canAnimate = !reducedMotion && ref && list.current?.getAbsoluteLastScrollOffset() === 0;
    if (!canAnimate || !prependedHistory(displayed, data)) {
      clearTimeout(timer.current);
      timer.current = undefined;
      setView({ data, added: 0, until: 0 });
      return;
    }
    if (timer.current === undefined) {
      timer.current = setTimeout(() => {
        timer.current = undefined;
        const latest = pending.current;
        const added = latest.length - displayed.length;
        const animate = list.current?.getAbsoluteLastScrollOffset() === 0;
        if (animate) {
          list.current?.prepareForLayoutAnimationRender();
        }
        setView({
          data: latest,
          added: animate ? added : 0,
          until: animate ? Date.now() + duration : 0,
        });
      }, 65);
    }
  }, [data, displayed, reducedMotion, ref]);
  const {
    theme: { colors: c },
  } = useTheme();
  const { t, i18n } = useTranslation();
  const language = i18n?.language;
  const dateLabel = useMemo(
    () => new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' }),
    [language]
  );
  const yearLabel = useMemo(
    () => new Intl.DateTimeFormat(language, { year: 'numeric', month: 'short', day: 'numeric' }),
    [language]
  );
  const groupPhotos = !!imageLayout;
  const captioned = imageLayout === 'list';
  const [foreground, setForeground] = useState(AppState.currentState !== 'background');
  React.useEffect(() => {
    if (!groupPhotos) {
      return;
    }
    const subscription = AppState.addEventListener('change', (state) =>
      setForeground(state === 'active')
    );
    return () => subscription.remove();
  }, [groupPhotos]);
  const [thumbnails] = useState(() => new GridThumbnails());
  const height = useSharedValue(0);
  const header = useSharedValue(styles.day.minHeight);
  const viewport = useMemo(
    () => ({ offset: previewOffset, height, header }),
    [previewOffset, height, header]
  );
  React.useEffect(() => {
    if (groupPhotos) {
      thumbnails.retryFailures();
    }
  }, [thumbnails, groupPhotos, displayed]);
  const extraData = useMemo(
    () => ({ syncing, imageLayout, foreground }),
    [syncing, imageLayout, foreground]
  );
  const { rows, headers, indices } = useMemo(() => {
    const rows: HistoryListRow[] = [];
    const headers: number[] = [];
    const indices: number[] = [];
    let group: DayRow | undefined;
    displayed.forEach((record, index) => {
      const day = startOfDay(record[sortField] || record.timestamp || 0);
      if (!group || group.day !== day) {
        group = { day, count: 0, key: 'day-' + day + '-' + String(!!record.pinned) };
        headers.push(rows.length);
        indices.push(-1);
        rows.push(group);
      }
      group.count++;
      if (groupPhotos) {
        const previous = rows[rows.length - 1];
        if ('photos' in previous && previous.photos.length < photosPerBlock) {
          previous.photos.push(record);
          return;
        }
        rows.push({ photos: [record], profileHash: record.profileHash });
      } else {
        rows.push(record);
      }
      indices.push(index);
    });
    return { rows, headers, indices };
  }, [displayed, sortField, groupPhotos]);
  React.useImperativeHandle(
    jumpRef,
    () => (day) => {
      const index = headers.find((i) => (rows[i] as DayRow).day === day);
      if (index !== undefined) {
        void list.current?.scrollToIndex({ index, animated: false });
      }
    },
    [headers, rows]
  );
  const today = startOfDay(Date.now());
  const yesterday = startOfDay(today - 1);
  const year = new Date(today).getFullYear();
  const heading = (day: number) => {
    if (day === today) {
      return t('history.today');
    }
    if (day === yesterday) {
      return t('history.yesterday');
    }
    if (!Number.isFinite(day)) {
      return '';
    }
    return new Date(day).getFullYear() === year ? dateLabel.format(day) : yearLabel.format(day);
  };
  return (
    <RowIndex.Provider value={indices}>
      <Motion.Provider value={view}>
        <FlashList
          {...props}
          ref={list}
          scrollEventThrottle={16}
          automaticallyAdjustsScrollIndicatorInsets={false}
          scrollIndicatorInsets={{ bottom: bottomSpace }}
          data={rows}
          extraData={extraData}
          onLayout={
            groupPhotos
              ? (event) => {
                  height.value = event.nativeEvent.layout.height;
                }
              : undefined
          }
          CellRendererComponent={HistoryCell}
          stickyHeaderIndices={headers}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          keyExtractor={(item) => ('day' in item ? item.key : item.profileHash)}
          getItemType={(item) => ('day' in item ? 'day' : 'photos' in item ? 'photos' : 'record')}
          maintainVisibleContentPosition={{ autoscrollToTopThreshold: 0 }}
          contentContainerStyle={{ paddingBottom: bottomSpace + 10 }}
          renderItem={({ item, index, target }) =>
            'day' in item ? (
              <Pressable
                onPress={onDate}
                onLayout={
                  groupPhotos && target === 'StickyHeader'
                    ? (event) => {
                        header.value = event.nativeEvent.layout.height;
                      }
                    : undefined
                }
                style={[
                  styles.day,
                  target === 'StickyHeader' && styles.stickyDay,
                  { backgroundColor: c.surface },
                ]}
              >
                <Text style={[styles.title, { color: c.recordInk }]}>{heading(item.day)}</Text>
                {syncing && (target === 'StickyHeader' || index === 0) && (
                  <ActivityIndicator
                    accessibilityLabel={t('history.syncing')}
                    color={c.recordAction}
                    size="small"
                    style={styles.spinner}
                  />
                )}
                <Text style={[styles.count, { color: c.recordSecondary }]}>· {item.count}</Text>
              </Pressable>
            ) : 'photos' in item ? (
              <View style={[styles.photos, captioned ? styles.imageList : styles.grid]}>
                {item.photos.map((photo) => (
                  <AlbumPhoto
                    key={photo.profileHash}
                    thumbnails={thumbnails}
                    viewport={viewport}
                    active={foreground && target === 'Cell'}
                    style={captioned ? styles.listPhoto : styles.gridPhoto}
                  >
                    {renderItem({ item: photo })}
                  </AlbumPhoto>
                ))}
              </View>
            ) : (
              renderItem({ item })
            )
          }
        />
      </Motion.Provider>
    </RowIndex.Provider>
  );
}

const styles = StyleSheet.create({
  photos: { flexDirection: 'row', flexWrap: 'wrap' },
  imageList: { paddingHorizontal: 9, rowGap: 16, paddingBottom: 16 },
  grid: { paddingHorizontal: 9.5, rowGap: 5, paddingBottom: 5 },
  listPhoto: { width: '50%', paddingHorizontal: 6 },
  gridPhoto: { width: '33.33333%', paddingHorizontal: 2.5 },
  day: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 34,
    paddingStart: dayPadding,
    paddingEnd: dayPadding,
  },
  // FlashList 将吸顶副本画在滚动视图上方，给原生滚动条留出边缘，保持条目数对齐。
  stickyDay: {
    marginEnd: indicatorWidth,
    paddingEnd: dayPadding - indicatorWidth,
  },
  title: { flex: 1, fontWeight: '600', fontSize: 14 },
  spinner: { marginRight: 5, transform: [{ scale: 0.75 }] },
  count: { fontSize: 12, fontVariant: ['tabular-nums'] },
});

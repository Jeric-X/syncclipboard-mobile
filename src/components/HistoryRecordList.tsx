import { compareHash } from '@/utils/clipboard/profileId';
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  type ScrollViewInstance,
  Text,
  Pressable,
  AccessibilityInfo,
  StyleSheet,
  View,
  type ViewStyle,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useAnimatedProps,
  useReducedMotion,
  useAnimatedRef,
  useScrollOffset,
  ReduceMotion,
  useSharedValue,
  withTiming,
  withDelay,
} from 'react-native-reanimated';
import { FlashList, type FlashListProps, type FlashListRef } from '@shopify/flash-list';
import type { HistoryGridScrollRef } from './HistoryImageGrid';
import type { HistoryItem } from '@/types/clipboard';

import { useTheme } from '@/hooks/useTheme';
import { useTranslation } from 'react-i18next';
import { startOfDay } from './historyBrowse';
type DayRow = { day: number; count: number; key: string };
type HistoryListRow = HistoryItem | DayRow;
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
  onDate: () => void;
  sortField: 'timestamp' | 'lastAccessed';
  jumpRef?: React.Ref<(day: number) => void>;
  renderItem: (info: { item: HistoryItem }) => React.ReactElement;
  ref?: React.Ref<HistoryGridScrollRef>;
};

const duration = 210;
const slide = { duration, reduceMotion: ReduceMotion.Never };
const fade = { duration: 100, reduceMotion: ReduceMotion.Never };
type Presentation = { data: HistoryItem[]; added: number; until: number };
const RowIndex = React.createContext<number[]>([]);
const Motion = React.createContext<Presentation>({ data: [], added: 0, until: 0 });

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
  const { top, ...frame } = style;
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
  const motion = useAnimatedStyle(() => ({
    top: animating ? position.value : top,
    opacity: animating ? opacity.value : 1,
  }));
  const touch = useAnimatedProps(() => ({
    pointerEvents: animating && opacity.value < 0.85 ? ('none' as const) : ('auto' as const),
  }));
  return (
    <Animated.View
      {...props}
      ref={ref}
      style={[frame, motion]}
      animatedProps={touch}
      collapsable={false}
    >
      {children}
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
  const { t } = useTranslation();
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
      indices.push(index);
      rows.push(record);
    });
    return { rows, headers, indices };
  }, [displayed, sortField]);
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
  return (
    <RowIndex.Provider value={indices}>
      <Motion.Provider value={view}>
        <FlashList
          {...props}
          ref={list}
          scrollEventThrottle={16}
          data={rows}
          CellRendererComponent={HistoryCell}
          stickyHeaderIndices={headers}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          keyExtractor={(item) => ('day' in item ? item.key : item.profileHash)}
          getItemType={(item) => ('day' in item ? 'day' : 'record')}
          maintainVisibleContentPosition={{ autoscrollToTopThreshold: 0 }}
          contentContainerStyle={displayed.length ? styles.listContent : styles.emptyListContent}
          renderItem={({ item }) =>
            'day' in item ? (
              <Pressable onPress={onDate} style={[styles.day, { backgroundColor: c.surface }]}>
                <Text style={[styles.title, { color: c.text }]}>
                  {item.day === today
                    ? t('history.today')
                    : item.day === yesterday
                      ? t('history.yesterday')
                      : new Date(item.day).toLocaleDateString()}{' '}
                  ﹀
                </Text>
                <Text style={{ color: c.textTertiary }}>
                  {t('history.count', { count: item.count })}
                </Text>
              </Pressable>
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
  listContent: { paddingBottom: 8 },
  day: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 38, paddingHorizontal: 17 },
  title: { fontWeight: '600', fontSize: 14 },
  emptyListContent: {
    paddingVertical: 8,
  },
});

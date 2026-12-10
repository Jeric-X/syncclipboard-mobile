import React, { useCallback, useState } from 'react';
import {
  I18nManager,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  useAnimatedProps,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import type { Route } from 'react-native-tab-view';
import { useTheme } from '@/hooks/useTheme';

import { HistoryPageContext, type HistoryPageState } from './historyCategorySwipe';

/** 将原生触摸区域随页面一起平移，新触点直接命中手指下的列表。 */
function HistoryPage({
  page,
  active,
  children,
}: {
  page: HistoryPageState;
  active: boolean;
  children: React.ReactNode;
}) {
  const { index, position, width, axis } = page;
  const pageStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (index - position.value) * width * axis }],
  }));
  // Android 平移期间复用两张可见页面的纹理，停稳后释放。
  const cachePage = useDerivedValue(() => {
    const offset = Math.abs(position.value - index);
    return offset > 0 && offset < 1;
  });
  const layerProps = useAnimatedProps(() => ({ renderToHardwareTextureAndroid: cachePage.value }));
  return (
    <Animated.View
      collapsable={false}
      style={[StyleSheet.absoluteFill, pageStyle]}
      animatedProps={Platform.OS === 'android' ? layerProps : undefined}
      accessibilityElementsHidden={!active}
      importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
    >
      <HistoryPageContext.Provider value={page}>{children}</HistoryPageContext.Provider>
    </Animated.View>
  );
}

/** 页面和分类指示条共用以页为单位的位置，松手后从当前位置继续动画。 */
export function HistoryCategoryPager({
  routes,
  index,
  viewportRef,
  onIndexChange,
  renderScene,
}: {
  viewportRef?: React.Ref<View>;
  routes: Route[];
  index: number;
  onIndexChange: (index: number) => void;
  renderScene: (props: { route: Route; settled: boolean }) => React.ReactNode;
}) {
  const {
    theme: { colors },
  } = useTheme();
  const window = useWindowDimensions();
  const [width, setWidth] = useState(window.width);
  const selected = useSharedValue(index);
  const position = useSharedValue(index);
  const lastIndex = routes.length - 1;
  const axis = I18nManager.isRTL ? -1 : 1;
  const [settledIndex, setSettledIndex] = useState(index);
  useAnimatedReaction(
    () => (Number.isInteger(position.value) ? position.value : -1),
    (next, previous) => {
      if (next !== previous) {
        scheduleOnRN(setSettledIndex, next);
      }
    }
  );
  const tabWidth = width / routes.length;
  const indicatorStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: axis * (position.value * tabWidth + (tabWidth - 24) / 2) }],
  }));
  // 提前挂载相邻分类，已访问的列表保留滚动位置。
  const [loaded, setLoaded] = useState({ first: index - 1, last: index + 1 });
  const prepare = useCallback((next: number) => {
    setLoaded((range) => {
      if (range.first <= next - 1 && range.last >= next + 1) {
        return range;
      }
      return { first: Math.min(range.first, next - 1), last: Math.max(range.last, next + 1) };
    });
  }, []);
  const select = useCallback(
    (next: number) => {
      Keyboard.dismiss();
      prepare(next);
      onIndexChange(next);
    },
    [onIndexChange, prepare]
  );
  const commitSwipe = useCallback(
    (next: number) => {
      if (selected.value === next) {
        select(next);
      }
    },
    [select, selected]
  );

  return (
    <View
      style={styles.container}
      onLayout={(event) => {
        const measured = event.nativeEvent.layout.width;
        if (measured > 0) {
          setWidth(measured);
        }
      }}
    >
      <View style={[styles.tabs, { backgroundColor: colors.surface }]} accessibilityRole="tablist">
        {routes.map((route, i) => (
          <Pressable
            key={route.key}
            style={styles.tab}
            accessibilityRole="tab"
            accessibilityState={{ selected: i === index }}
            android_ripple={{ color: colors.border }}
            onPress={() => {
              selected.value = i;
              position.value = withTiming(i, { duration: 180 });
              select(i);
            }}
          >
            <Text
              numberOfLines={1}
              style={[styles.label, { color: i === index ? colors.primary : colors.textSecondary }]}
            >
              {route.title}
            </Text>
          </Pressable>
        ))}
        <Animated.View
          pointerEvents="none"
          style={[styles.indicator, { backgroundColor: colors.primary }, indicatorStyle]}
        />
      </View>
      <View ref={viewportRef} collapsable={false} style={styles.container}>
        {routes.map((route, i) => {
          if (i < loaded.first || i > loaded.last) {
            return null;
          }
          const active = i === index;
          return (
            <HistoryPage
              key={route.key}
              active={active}
              page={{
                index: i,
                width,
                lastIndex,
                axis,
                selected,
                position,
                select: commitSwipe,
                prepare,
              }}
            >
              {renderScene({ route, settled: active && settledIndex === i })}
            </HistoryPage>
          );
        })}
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  container: { flex: 1, overflow: 'hidden' },
  tabs: { flexDirection: 'row' },
  tab: {
    flex: 1,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
  },
  label: { fontSize: 14, fontWeight: '500' },
  indicator: { position: 'absolute', start: 0, bottom: 0, width: 24, height: 3, borderRadius: 1.5 },
});

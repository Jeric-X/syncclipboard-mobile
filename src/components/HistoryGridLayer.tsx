import { hashKey } from '@/utils/clipboard/profileId';
import React, { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet } from 'react-native';
import Animated, {
  useSharedValue,
  useDerivedValue,
  useAnimatedStyle,
  useAnimatedReaction,
  withTiming,
  type DerivedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import type { HistoryItem } from '@/types/clipboard';
import {
  scrollThumbnailWindow,
  gridTapIndex,
  gridGeometry,
  gridPinchAnchor,
  type GridHitLayout,
} from './historyGridMotion';
import { useTheme } from '@/hooks/useTheme';
import { GridThumbnailDisplay } from './HistoryImageTile';

export type GridRenderer = (info: {
  item: HistoryItem;
  transitionOnly?: boolean;
}) => React.ReactNode;
export interface GridLayerViewport {
  offset: number;
  width: number;
  size: number;
  pivot: number;
  pivotY: number;
  corrections: number[];
  remaining: number;
}
interface GridViewWindow {
  correction: number;
  offset: number;
  height: number;
  lead: number;
}

export const GridCell = memo(function GridCell({
  layout,
  index,
  item,
  renderItem,
  visual = false,
}: {
  layout: DerivedValue<GridHitLayout>;
  index: number;
  item: HistoryItem;
  renderItem: GridRenderer;
  visual?: boolean;
}) {
  const style = useAnimatedStyle(() => {
    const { size, columns, shiftY } = layout.value;
    return {
      left: (index % columns) * size,
      top: Math.floor(index / columns) * size + shiftY,
      width: size,
      height: size,
    };
  });
  return (
    <Animated.View style={[styles.cell, style]}>
      {renderItem({ item, transitionOnly: visual })}
    </Animated.View>
  );
});

interface LayerStack {
  columns: number[];
  active: number;
  revision: number;
}

interface Blend {
  columns: number[];
  from: number[];
  to: number[];
}

/** 从上到下计算实际可见的图层，点按和重新捏合都跟随当前画面。 */
export function gridBlendAt(blend: Blend, progress: number) {
  'worklet';
  const alpha: number[] = [];
  const coverage: number[] = [];
  let remaining = 1;
  let best = -1;
  let dominant = blend.columns[0];
  for (let i = blend.columns.length - 1; i >= 0; i--) {
    const columns = blend.columns[i];
    const opacity = blend.from[i] + (blend.to[i] - blend.from[i]) * progress;
    alpha[columns] = opacity;
    const visible = remaining * opacity;
    coverage[columns] = visible;
    if (visible > best) {
      dominant = columns;
      best = visible;
    }
    remaining *= 1 - opacity;
  }
  return { alpha, dominant, coverage, columns: blend.columns };
}

/** 单个列数的绘制和命中共用同一纵向原点。 */
export function gridLayerLayout(viewport: GridLayerViewport, columns: number): GridHitLayout {
  'worklet';
  const { size, pivot, pivotY, corrections, remaining } = viewport;
  const origin =
    pivotY - Math.floor(pivot / columns) * size + (corrections[columns] ?? 0) * remaining;
  return { columns, size, shiftY: Math.min(origin, Math.max(0, viewport.offset)) };
}

/** 交叉淡化的边缘可能只有次要图层有图片，选择该点实际可见的格子。 */
export function gridCellAtPoint(
  viewport: GridLayerViewport,
  composition: ReturnType<typeof gridBlendAt>,
  x: number,
  y: number,
  count: number
) {
  'worklet';
  let columns = composition.dominant;
  let index = -1;
  let best = 0;
  for (let i = composition.columns.length - 1; i >= 0; i--) {
    const col = composition.columns[i];
    const weight = composition.coverage[col] ?? 0;
    if (weight <= best) {
      continue;
    }
    const { size, shiftY } = gridLayerLayout(viewport, col);
    const nativeSize = viewport.width / col;
    const inverseScale = nativeSize / size;
    const candidate = gridTapIndex(
      { columns: col, size: nativeSize, shiftY: 0 },
      x * inverseScale,
      (y - shiftY) * inverseScale,
      0,
      count
    );
    if (candidate >= 0) {
      columns = col;
      index = candidate;
      best = weight;
    }
  }
  return { columns, index };
}

/** 从实际可见的图层取捏合锚点。已经贴顶时，以第一张图的上沿为换列原点。 */
export function gridLayerPinchAnchor(
  viewport: GridLayerViewport,
  composition: ReturnType<typeof gridBlendAt>,
  x: number,
  focalY: number,
  count: number
) {
  'worklet';
  const y = viewport.offset + focalY;
  const { columns } = gridCellAtPoint(viewport, composition, x, y, count);
  const { size, shiftY } = gridLayerLayout(viewport, columns);
  const grid = gridGeometry(columns * size, columns, count);
  const origin = { x: 0, y: shiftY };
  const atTop = viewport.offset <= 0 && shiftY >= 0;
  if (atTop) {
    const first = gridPinchAnchor(grid, 0, origin, 0, shiftY, count);
    return { ...first, offsetY: shiftY - y };
  }
  return gridPinchAnchor(grid, 0, origin, x, y, count);
}

/** 目标视口的缩略图就绪后，从当前混合画面开始淡化；完成后仅保留最终图层的原生图片。 */
export function useGridCrossfade(initial: number) {
  const [layers, setLayers] = useState<LayerStack>({
    columns: [initial],
    active: initial,
    revision: 0,
  });
  const request = useSharedValue(layers);
  const blend = useSharedValue<Blend>({ columns: [initial], from: [1], to: [1] });
  const progress = useSharedValue(1);
  const composition = useDerivedValue(() => gridBlendAt(blend.value, progress.value));
  const selectLayer = useCallback((active: number) => {
    setLayers((current) => {
      if (current.active === active) {
        return current;
      }
      const columns = current.columns.includes(active)
        ? current.columns
        : [...current.columns, active];
      return { columns, active, revision: current.revision + 1 };
    });
  }, []);
  const settle = useCallback((revision: number) => {
    setLayers((current) =>
      current.revision === revision ? { ...current, columns: [current.active] } : current
    );
  }, []);
  const [readyRevision, setReadyRevision] = useState(0);
  const markReady = useCallback((revision: number) => {
    setReadyRevision((previous) => Math.max(previous, revision));
  }, []);
  useLayoutEffect(() => {
    if (layers.columns.length === 1 || readyRevision === layers.revision) {
      request.value = layers;
    }
  }, [layers, readyRevision, request]);
  useAnimatedReaction(
    () => request.value,
    (next) => {
      if (next.columns.length === 1) {
        blend.value = { columns: next.columns, from: [1], to: [1] };
        progress.value = 1;
        return;
      }
      const alpha = gridBlendAt(blend.value, progress.value).alpha;
      const target = next.columns.indexOf(next.active);
      const from = next.columns.map((columns) => alpha[columns] ?? 0);
      const to = from.map((value, index) => {
        if (index < target) {
          return value;
        }
        return index === target ? 1 : 0;
      });
      blend.value = { columns: next.columns, from, to };
      progress.value = 0;
      progress.value = withTiming(1, { duration: 300 }, (finished) => {
        if (finished) {
          blend.value = { columns: [next.active], from: [1], to: [1] };
          scheduleOnRN(settle, next.revision);
        }
      });
    }
  );
  return { ...layers, composition, selectLayer, markReady };
}

/** 每种列数只保留一个视觉图层。淡入层到达终点后继续显示同一批原生图片。 */
export function HistoryGridLayer({
  columns,
  composition,
  preloadEnabled,
  playAnimations,
  revision,
  markReady,
  data,
  renderItem,
  viewport,
  viewWindow,
  width,
}: {
  columns: number;
  composition: DerivedValue<ReturnType<typeof gridBlendAt>>;
  preloadEnabled: boolean;
  playAnimations: boolean;
  revision?: number;
  markReady: (revision: number) => void;
  data: readonly HistoryItem[];
  renderItem: GridRenderer;
  viewport: DerivedValue<GridLayerViewport>;
  viewWindow: DerivedValue<GridViewWindow>;
  width: number;
}) {
  const {
    theme: { colors },
  } = useTheme();
  const cellSize = width / columns;
  const cellLayout = useDerivedValue(() => ({ columns, size: cellSize, shiftY: 0 }));
  const count = data.length;
  const layout = useDerivedValue(() => gridLayerLayout(viewport.value, columns));
  const window = useDerivedValue(() => {
    const { offset, height, lead } = viewWindow.value;
    const { size, shiftY } = layout.value;
    const top = offset - shiftY;
    const start = Math.min(count, Math.max(0, (Math.floor(top / size) - 1) * columns));
    const end = Math.max(start, Math.min(count, (Math.ceil((top + height) / size) + 1) * columns));
    const preload = preloadEnabled
      ? scrollThumbnailWindow(top, height, size, columns, count, lead)
      : { start, end };
    return {
      start,
      end,
      visibleStart: Math.max(0, Math.min(count, Math.floor(top / size) * columns)),
      visibleEnd: Math.max(0, Math.min(count, Math.ceil((top + height) / size) * columns)),
      visibleColumns: Math.min(columns, Math.ceil(width / size)),
      preload: { start: Math.min(start, preload.start), end: Math.max(end, preload.end) },
    };
  });
  const [requested, setRequested] = useState(() => window.value);
  const [prepared, setPrepared] = useState(requested);
  useAnimatedReaction(
    () => window.value,
    (next, previous) => {
      if (
        next.visibleStart !== previous?.visibleStart ||
        next.visibleEnd !== previous?.visibleEnd ||
        next.visibleColumns !== previous?.visibleColumns ||
        next.start !== previous?.start ||
        next.end !== previous?.end ||
        next.preload.start !== previous?.preload.start ||
        next.preload.end !== previous?.preload.end
      ) {
        scheduleOnRN(setRequested, next);
      }
    }
  );
  const displayed = useRef(new Map<string, string>());
  const checkReady = useRef<((hash: string) => void) | null>(null);
  useLayoutEffect(() => {
    if (revision === undefined) {
      return;
    }
    const visible = new Map<string, string>();
    const pending = new Set<string>();
    for (let i = requested.visibleStart; i < requested.visibleEnd; i++) {
      const item = data[i];
      if (item?.fileUri) {
        const hash = hashKey(item.profileHash);
        visible.set(hash, item.fileUri);
        if (displayed.current.get(hash) !== item.fileUri) {
          pending.add(hash);
        }
      }
    }
    const finishIfReady = () => {
      if (pending.size > 0) {
        return;
      }
      const current = window.value;
      if (
        current.visibleStart !== requested.visibleStart ||
        current.visibleEnd !== requested.visibleEnd
      ) {
        setRequested(current);
        return;
      }
      checkReady.current = null;
      markReady(revision);
    };
    checkReady.current = (hash) => {
      const uri = visible.get(hash);
      if (!uri) {
        return;
      }
      if (displayed.current.get(hash) !== uri) {
        pending.add(hash);
      } else if (pending.delete(hash)) {
        finishIfReady();
      }
    };
    finishIfReady();
    return () => {
      checkReady.current = null;
    };
  }, [data, markReady, revision, requested, window]);
  const report = useCallback((profileHash: string, uri: string, ready: boolean) => {
    const hash = hashKey(profileHash);
    if (ready) {
      displayed.current.set(hash, uri);
    } else if (displayed.current.get(hash) === uri) {
      displayed.current.delete(hash);
    }
    checkReady.current?.(hash);
  }, []);
  const layerFade = revision !== undefined;
  // 只让跨过可见边界的缩略图收到新值，屏外视图仍参与预载和就绪上报。
  const paused = useMemo(() => ({ report, layerFade, play: false }), [report, layerFade]);
  const playing = useMemo(() => ({ ...paused, play: true }), [paused]);
  // 先挂载可见图片，按帧补齐屏外缓冲。来回缩放仍在缓冲内的图片保留原生视图。
  const start = Math.max(requested.preload.start, Math.min(requested.start, prepared.start));
  const end = Math.min(requested.preload.end, Math.max(requested.end, prepared.end));
  React.useEffect(() => {
    if (start === requested.preload.start && end === requested.preload.end) {
      return;
    }
    const frame = requestAnimationFrame(() =>
      setPrepared({
        ...requested,
        start: Math.max(requested.preload.start, start - columns * 2),
        end: Math.min(requested.preload.end, end + columns * 2),
      })
    );
    return () => cancelAnimationFrame(frame);
  }, [columns, start, end, requested]);
  // 只改变整层的变换。子项始终按本层的最终列宽排版、解码和缓存。
  // 只在视口附近合成半透明图层，避免按整段历史的内容高度分配缓冲。
  const bounds = useDerivedValue(() => {
    const { offset, height } = viewWindow.value;
    const step = Math.max(1, height / 4);
    const top = Math.floor(offset / step) * step - step;
    return { top, height: height + 3 * step };
  });
  const windowStyle = useAnimatedStyle(() => ({
    height: bounds.value.height,
    transform: [{ translateY: bounds.value.top + viewWindow.value.correction }],
  }));
  const transform = useAnimatedStyle(() => ({
    transform: [
      { translateY: layout.value.shiftY - bounds.value.top },
      { scale: layout.value.size / cellSize },
    ],
  }));
  const blend = useAnimatedStyle(() => ({ opacity: composition.value.alpha[columns] ?? 0 }));
  return (
    <Animated.View
      style={[styles.blendWindow, windowStyle, { backgroundColor: colors.background }, blend]}
      needsOffscreenAlphaCompositing
      pointerEvents="none"
    >
      <Animated.View
        style={[styles.imagePlane, { height: Math.ceil(count / columns) * cellSize }, transform]}
      >
        {data.slice(start, end).map((item, i) => {
          const index = start + i;
          const visibleRow = index >= requested.visibleStart && index < requested.visibleEnd;
          const play = playAnimations && visibleRow && index % columns < requested.visibleColumns;
          // 窗口宽度变化时隔离新旧解码尺寸，避免原生淡出期间播放命令命中旧图。
          // 捏合只改变整层变换，不改变 cellSize。
          const key = cellSize + ':' + item.profileHash;
          return (
            <GridThumbnailDisplay.Provider key={key} value={play ? playing : paused}>
              <GridCell
                layout={cellLayout}
                index={index}
                item={item}
                renderItem={renderItem}
                visual
              />
            </GridThumbnailDisplay.Provider>
          );
        })}
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  blendWindow: { position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden' },
  imagePlane: { transformOrigin: 'top left' },
  cell: { position: 'absolute' },
});

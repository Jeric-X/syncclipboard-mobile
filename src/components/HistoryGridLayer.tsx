import React, { memo, useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { PixelRatio, StyleSheet } from 'react-native';
import Animated, {
  useDerivedValue,
  useAnimatedStyle,
  useAnimatedReaction,
  type DerivedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { MAX_GRID_COLUMNS } from '@/hooks/useHistoryDisplaySettings';
import type { HistoryItem } from '@/types/clipboard';
import {
  scrollThumbnailWindow,
  gridTapIndex,
  gridPinchAnchor,
  type GridHitLayout,
} from './historyGridMotion';
import type { GridThumbnails } from './historyGridThumbnails';
import {
  GridThumbnailDisplay,
  type GridIconFrameProps,
  HISTORY_TILE_RADIUS,
  HISTORY_TILE_PADDING,
} from './HistoryImageTile';

export type GridRenderer = (info: {
  item: HistoryItem;
  transitionOnly?: boolean;
}) => React.ReactNode;
export interface GridLayerViewport {
  offset: number;
  columns: number;
  trailing: boolean;
  deferSwap?: boolean;
  nativeSize: number;
  size: number;
  pivot: number;
  pivotY: number;
  trailingPivot?: number;
  edgeWeight?: number;
  edgeColumns?: number;
  correction: number;
}
interface GridViewWindow {
  width: number;
  pinching: boolean;
  frozen: boolean;
  offset: number;
  height: number;
  lead: number;
}

// 图片和裁切框共用固定尺寸。相邻格子的原点相距 size，图像边长始终少两个内边距。
const IMAGE_FRAME = 128;

interface VisualLayout extends GridHitLayout {
  scale: number;
  radius: number;
}

// 仅在显示选择标记或占位图标时抵消外层缩放，让图标和边距保持固定大小。
export function GridIconFrame({ children, corner, cellLayout }: GridIconFrameProps) {
  const style = useAnimatedStyle(() => ({
    transform: [{ scale: 1 / cellLayout.value.scale }],
  }));
  return <Animated.View style={[corner && styles.corner, style]}>{children}</Animated.View>;
}

export const GridCell = memo(function GridCell({
  layout,
  index,
  stride,
  item,
  renderItem,
  visual = false,
  hidden = false,
}: {
  layout: { readonly value: GridHitLayout | VisualLayout };
  index: number;
  stride?: number;
  item: HistoryItem;
  renderItem: GridRenderer;
  visual?: boolean;
  hidden?: boolean;
}) {
  const style = useAnimatedStyle(() => {
    const frame = layout.value;
    // 绘制格子的索引和每行格数必须在同一批 React 属性中提交。
    const { size, shiftY } = frame;
    const columns = stride ?? frame.columns;
    const x = (index % columns) * size;
    const y = Math.floor(index / columns) * size + shiftY;
    if ('scale' in frame) {
      return {
        borderRadius: frame.radius,
        transform: [
          { translateX: x + HISTORY_TILE_PADDING },
          { translateY: y + HISTORY_TILE_PADDING },
          { scale: frame.scale },
        ],
      };
    }
    // 供读屏和预览测量的原生节点只在布局稳定后调整尺寸。
    return { left: x, top: y, width: size, height: size };
  });
  return (
    <Animated.View
      style={[styles.cell, visual && styles.imageFrame, style, hidden && styles.hidden]}
    >
      {renderItem({ item, transitionOnly: visual })}
    </Animated.View>
  );
});

/** 单个列数的绘制和命中共用同一纵向原点。 */
export function gridLayerLayout(
  viewport: GridLayerViewport,
  columns = viewport.columns,
  size = viewport.size,
  edgePivot = viewport.trailing ? (viewport.trailingPivot ?? viewport.pivot) : null
): GridHitLayout {
  'worklet';
  const { pivot, pivotY, correction } = viewport;
  let row = Math.floor(pivot / columns);
  // 在残列重新起手时，按这张图实际占据的行定位。补成整列后直接按新列数定位。
  // 一帧直接补到整数列时，旧网格仍需要起手行差，直到新列提交。
  const filling = columns === viewport.edgeColumns && viewport.columns > columns;
  const weight = filling ? 1 : viewport.edgeWeight;
  if (weight && edgePivot !== null) {
    const delta = Math.floor(edgePivot / (columns + 1)) - Math.floor(edgePivot / columns);
    const edgeRow = Math.floor(pivot / (columns + 1)) - delta;
    row += (edgeRow - row) * weight;
  }
  const origin = pivotY - row * size + correction;
  return { columns, size, shiftY: Math.min(origin, Math.max(0, viewport.offset)) };
}

function gridLayoutAtX(viewport: GridLayerViewport, x: number) {
  'worklet';
  const edge = viewport.trailing && x >= viewport.columns * viewport.size;
  const columns = edge ? viewport.columns + 1 : viewport.columns;
  const { size, shiftY } = gridLayerLayout(viewport);
  const pivot = viewport.trailingPivot ?? viewport.pivot;
  const rowDelta = Math.floor(pivot / columns) - Math.floor(pivot / viewport.columns);
  return { columns, size, shiftY: shiftY - rowDelta * size };
}

export function gridCellAtPoint(viewport: GridLayerViewport, x: number, y: number, count: number) {
  'worklet';
  const layout = gridLayoutAtX(viewport, x);
  return { columns: layout.columns, index: gridTapIndex(layout, x, y, count) };
}

/** 从手指所在列取捏合锚点。已经贴顶时，以第一张图的上沿为换列原点。 */
export function gridLayerPinchAnchor(
  viewport: GridLayerViewport,
  x: number,
  focalY: number,
  count: number
) {
  'worklet';
  const y = viewport.offset + focalY;
  const layout = gridLayoutAtX(viewport, x);
  const atTop = viewport.offset <= 0 && layout.shiftY >= 0;
  const hit = atTop
    ? gridPinchAnchor(layout, 0, layout.shiftY, count)
    : gridPinchAnchor(layout, x, y, count);
  return {
    ...hit,
    anchorOnEdge: layout.columns !== viewport.columns,
    offsetY: atTop ? layout.shiftY - y : hit.offsetY,
  };
}

interface GridWindow {
  count: number;
  start: number;
  end: number;
  visibleStart: number;
  visibleEnd: number;
  size: number;
  columns: number;
  trailing: boolean;
  deferSwap?: boolean;
  nativeSize: number;
  pivot: number;
  anchorOnEdge: boolean;
  frozen: boolean;
  pinching: boolean;
  preload: { start: number; end: number };
}

interface GridSlot {
  key: string;
  index: number;
  heldItem?: HistoryItem;
  position: number;
  visible: boolean;
  hidden?: boolean;
  staticOnly?: boolean;
}

interface GridRequest extends GridWindow {
  rowOffset: number;
  stride: number;
  slots: GridSlot[];
  crossfade: boolean;
}

function gridRequest(
  next: GridWindow,
  data: readonly HistoryItem[],
  thumbnails: GridThumbnails,
  previous?: GridRequest
): GridRequest {
  const { columns, pivot, count, visibleStart, visibleEnd, trailing } = next;
  // 焦点所在的行复用原来的格子，列表中段换列不因行号整体变化而重建视图。
  // 残列补齐时沿用它实际绘制时的行差，避免同一张图先切到邻行再淡入。
  const fillEdge = next.anchorOnEdge && previous?.trailing && previous.stride === columns;
  const rowPivot = fillEdge ? previous.pivot : pivot;
  const rowOffset = previous
    ? previous.rowOffset + Math.floor(rowPivot / previous.columns) - Math.floor(rowPivot / columns)
    : 0;
  const stride = trailing ? columns + 1 : columns;
  // 刚起手时，给下一列的缓存图提前绑定原生视图。仍按原列数定位，不请求额外解码。
  const prepareEdge =
    next.pinching &&
    !previous?.pinching &&
    previous?.columns === columns &&
    columns < MAX_GRID_COLUMNS;
  const edgeColumns = columns + 1;
  const delta = Math.floor(pivot / edgeColumns) - Math.floor(pivot / columns);
  const slots: GridSlot[] = [];
  for (let index = next.start; index < next.end; index++) {
    const row = Math.floor(index / columns);
    const col = index % columns;
    const visible = index >= visibleStart && index < visibleEnd;
    const rowKey = row + rowOffset + ':';
    const staticOnly = index < visibleStart - columns || index >= visibleEnd + columns;
    slots.push({ key: rowKey + col, index, position: row * stride + col, visible, staticOnly });
    const lastInRow = col === columns - 1 || index === count - 1;
    if (lastInRow && (trailing || prepareEdge)) {
      const edge = (row + delta) * edgeColumns + columns;
      // 动图池只保留播放参数，隐藏残列不提前创建第二个播放器。
      const uri = data[edge]?.fileUri;
      const cached = uri ? thumbnails.get(uri) : undefined;
      const prepared = cached && !('animation' in cached);
      if (edge >= 0 && edge < count && (trailing || prepared)) {
        slots.push({
          key: rowKey + columns,
          index: edge,
          position: row * stride + columns,
          visible: trailing && visible,
          hidden: !trailing,
        });
      }
    }
  }
  // 反向捏合时复用刚退出屏幕的原生视图。只保留本次手势已挂载的格子，隐藏期间暂停播放，松手吸附后释放。
  if (next.pinching && previous) {
    const active = new Map(slots.map((slot) => [slot.key, slot]));
    for (const slot of previous.slots) {
      const target = active.get(slot.key);
      if (!target && slot.index < count) {
        slots.push({ ...slot, hidden: true, visible: false });
      } else if (target && next.deferSwap && slot.visible) {
        // 只延迟同一位置的换图。新露出的格子直接补图，目标索引照常参与预载。
        // 同步可能改变列表顺序，保留记录本身，避免旧索引指向其他图片。
        const held = slot.heldItem ?? data[slot.index];
        if (thumbnails.canHold(held?.fileUri)) {
          target.heldItem = held;
        }
      }
    }
  }
  // 最后一次换列可能与吸附结束同帧提交。
  const crossfade =
    next.pinching || !!previous?.deferSwap || (!!previous && previous.columns !== columns);
  return { ...next, rowOffset, stride, slots, crossfade };
}

/** 网格按屏幕行列复用格子，图片按 URI 复用。换列只更新格子指向的图片。 */
export function HistoryGridLayer({
  thumbnails,
  refreshing,
  playAnimations,
  data,
  renderItem,
  viewport,
  viewWindow,
}: {
  thumbnails: GridThumbnails;
  refreshing: boolean;
  playAnimations: boolean;
  data: readonly HistoryItem[];
  renderItem: GridRenderer;
  viewport: DerivedValue<GridLayerViewport>;
  viewWindow: DerivedValue<GridViewWindow>;
}) {
  const count = data.length;
  const window = useDerivedValue((): GridWindow => {
    const { offset, height, lead, pinching, frozen } = viewWindow.value;
    const { columns, size, shiftY } = gridLayerLayout(viewport.value);
    const { pivot, nativeSize, trailing } = viewport.value;
    const top = offset - shiftY;
    const visibleStart = Math.max(0, Math.min(count, Math.floor(top / size) * columns));
    const visibleEnd = Math.max(
      visibleStart,
      Math.min(count, Math.ceil((top + height) / size) * columns)
    );
    const preload = scrollThumbnailWindow(top, height, size, columns, count, lead);
    // 滚动时上下各提前挂载一屏完整行。捏合只补相邻行，原有格子由 gridRequest 保留。
    const rows = pinching ? 1 : Math.max(1, Math.floor(height / size));
    const start = Math.max(0, visibleStart - rows * columns);
    const end = Math.min(count, visibleEnd + rows * columns);
    return {
      count,
      start,
      end,
      visibleStart,
      visibleEnd,
      size,
      columns,
      nativeSize,
      trailing,
      deferSwap: viewport.value.deferSwap,
      pivot: trailing ? (viewport.value.trailingPivot ?? pivot) : pivot,
      anchorOnEdge: viewport.value.edgeColumns === columns - 1,
      pinching,
      frozen,
      preload,
    };
  });
  const [requested, setRequested] = useState(() => gridRequest(window.value, data, thumbnails));
  const request = useCallback(
    (next: GridWindow) => {
      setRequested((previous) => gridRequest(next, data, thumbnails, previous));
    },
    [data, thumbnails]
  );
  useAnimatedReaction(
    () => window.value,
    (next, previous) => {
      // 捏合时只补可见图片，屏外预载范围的变化留到吸附后统一处理。
      const preloadChanged =
        !next.pinching &&
        (next.preload.start !== previous?.preload.start ||
          next.preload.end !== previous?.preload.end);
      if (
        next.count !== previous?.count ||
        next.start !== previous?.start ||
        next.end !== previous?.end ||
        next.visibleStart !== previous?.visibleStart ||
        next.visibleEnd !== previous?.visibleEnd ||
        next.columns !== previous?.columns ||
        next.trailing !== previous?.trailing ||
        next.deferSwap !== previous?.deferSwap ||
        (next.trailing && next.pivot !== previous?.pivot) ||
        next.nativeSize !== previous?.nativeSize ||
        next.frozen !== previous?.frozen ||
        next.pinching !== previous?.pinching ||
        preloadChanged
      ) {
        scheduleOnRN(request, next);
      }
    }
  );
  const { columns, nativeSize, start, end, slots, stride } = requested;
  // 缓冲区之外的新图只解码一次。大幅缩小时避免按单列大图尺寸补满整屏小图。
  const decodeSize = requested.frozen ? Math.min(nativeSize, requested.size) : nativeSize;
  const targetPixels = PixelRatio.getPixelSizeForLayoutSize(
    Math.max(1, decodeSize - 2 * HISTORY_TILE_PADDING)
  );
  // 让不同清晰度的缩略图都在偶数像素中心采样，减小居中裁切的边缘偏移。
  const pixels = Math.ceil(targetPixels / 4) * 4;
  useLayoutEffect(() => () => thumbnails.clear(), [thumbnails]);
  useLayoutEffect(() => {
    // 附件可能已重新下载。只在数据刷新时重试，避免在逐帧预载时反复解码坏图。
    if (!refreshing) {
      thumbnails.forgetFailures();
    }
  }, [data, refreshing, thumbnails]);
  useLayoutEffect(() => {
    const { preload, visibleStart, visibleEnd } = requested;
    if (!requested.pinching) {
      // 吸附之后仍可单指长距离滚动，缓存范围跟随滚动窗口。
      thumbnails.trim(data, preload.start, preload.end);
    }
    // 残列可能越过主网格的可见范围，按实际可见的格子安排解码优先级。
    const visible = new Set<HistoryItem['fileUri']>();
    for (const slot of slots) {
      if (slot.visible) {
        visible.add(data[slot.index]?.fileUri);
      }
    }
    if (requested.frozen) {
      thumbnails.setWindow(visible, true);
      // 捏合期间只补超出缓冲区的可见项。保留已有图片，反向捏合无需重载。
      for (const uri of visible) {
        thumbnails.ensure(uri, pixels, true);
      }
      return;
    }

    let frame: number;
    const enqueue = (first: number, last: number) => {
      for (let i = first; i < last; i++) {
        // 只有紧邻屏幕的一行暂时保留高清引用，其余已挂载的格子仍用屏外预算。
        const adjacent = i >= visibleStart - columns && i < visibleEnd + columns;
        thumbnails.preload(data[i]?.fileUri, pixels, adjacent);
      }
    };
    let first = start;
    let last = end;
    const prepare = () => {
      const nextFirst = Math.max(preload.start, first - columns * 2);
      const nextLast = Math.min(preload.end, last + columns * 2);
      enqueue(nextFirst, first);
      enqueue(last, nextLast);
      first = nextFirst;
      last = nextLast;
      if (first > preload.start || last < preload.end) {
        frame = requestAnimationFrame(prepare);
      }
    };
    // 可见项先入队，再逐批加入屏外预载。
    for (const uri of visible) {
      thumbnails.ensure(uri, pixels);
    }
    thumbnails.setWindow(visible, false);
    enqueue(start, visibleStart);
    enqueue(visibleEnd, end);
    if (first > preload.start || last < preload.end) {
      frame = requestAnimationFrame(prepare);
      return () => cancelAnimationFrame(frame);
    }
  }, [columns, data, start, end, slots, pixels, requested, thumbnails, refreshing]);
  // 末帧只在本次换列提交时开启淡化，后续排序或刷新不能继承它。
  const [committedSwap, setCommittedSwap] = useState<GridRequest | null>(null);
  const finalSwap = requested.crossfade && !requested.pinching;
  const crossfade = requested.pinching || (finalSwap && committedSwap !== requested);
  useLayoutEffect(() => {
    if (finalSwap) {
      setCommittedSwap(requested);
    }
  }, [finalSwap, requested]);
  const cellLayout = useDerivedValue((): VisualLayout => {
    // 新列提交前仍由现有列铺满宽度。缩放和圆角补偿每帧只计算一次。
    const size = Math.max(viewport.value.size, viewWindow.value.width / stride);
    const scale = Math.max(1, size - 2 * HISTORY_TILE_PADDING) / IMAGE_FRAME;
    return { columns: stride, size, shiftY: 0, scale, radius: HISTORY_TILE_RADIUS / scale };
  });
  const paused = useMemo(
    () => ({ thumbnails, play: false, crossfade, cellLayout, IconFrame: GridIconFrame }),
    [thumbnails, crossfade, cellLayout]
  );
  const playing = useMemo(() => ({ ...paused, play: true }), [paused]);
  const preloaded = useMemo(() => ({ ...paused, staticOnly: true }), [paused]);
  // React 提交新格子之前，绘制沿用当前格子的残列行差。
  const edgePivot = requested.trailing ? requested.pivot : null;
  const planeStyle = useAnimatedStyle(() => ({
    // 覆盖当前列数能达到的最大格宽，不随手势逐帧重排父容器。
    height: Math.ceil(count / columns) * (viewWindow.value.width / Math.max(1, columns - 1)),
    transform: [
      {
        translateY:
          gridLayerLayout(viewport.value, columns, cellLayout.value.size, edgePivot).shiftY -
          viewWindow.value.offset,
      },
    ],
  }));
  return (
    <Animated.View style={planeStyle} pointerEvents="none">
      {slots.map(({ key, index, heldItem, position, visible, hidden, staticOnly }) => {
        if (index >= count) {
          return null;
        }
        const inactive = staticOnly ? preloaded : paused;
        const display = playAnimations && visible ? playing : inactive;
        return (
          <GridThumbnailDisplay.Provider key={key} value={display}>
            <GridCell
              layout={cellLayout}
              index={position}
              stride={stride}
              hidden={hidden}
              item={heldItem ?? data[index]}
              renderItem={renderItem}
              visual
            />
          </GridThumbnailDisplay.Provider>
        );
      })}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  corner: { position: 'absolute', right: 0, top: 0, padding: 4, transformOrigin: 'top right' },
  imageFrame: {
    overflow: 'hidden',
    left: 0,
    top: 0,
    width: IMAGE_FRAME,
    height: IMAGE_FRAME,
    transformOrigin: 'top left',
  },
  cell: { position: 'absolute' },
  hidden: { opacity: 0 },
});

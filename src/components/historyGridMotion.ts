type Point = { x: number; y: number };

interface GridGeometry {
  lower: number;
  upper: number;
  lowerSize: number;
  upperSize: number;
  progress: number;
  size: number;
  height: number;
}

/** 以实际边长为插值参数，同一张图可在相邻列数的两个位置之间连续移动。 */
export function gridGeometry(width: number, density: number, count: number): GridGeometry {
  'worklet';
  const lower = Math.floor(density);
  const upper = Math.ceil(density);
  const lowerSize = width / lower;
  const upperSize = width / upper;
  const size = width / density;
  const progress = lower === upper ? 0 : (lowerSize - size) / (lowerSize - upperSize);
  const lowerHeight = Math.ceil(count / lower) * lowerSize;
  const upperHeight = Math.ceil(count / upper) * upperSize;
  return {
    lower,
    upper,
    lowerSize,
    upperSize,
    size,
    progress,
    height: lowerHeight + (upperHeight - lowerHeight) * progress,
  };
}

export function gridPosition(grid: GridGeometry, index: number) {
  'worklet';
  const x = (index % grid.lower) * grid.lowerSize;
  const y = Math.floor(index / grid.lower) * grid.lowerSize;
  return {
    x: x + ((index % grid.upper) * grid.upperSize - x) * grid.progress,
    y: y + (Math.floor(index / grid.upper) * grid.upperSize - y) * grid.progress,
  };
}

/** 连续死区。突破容差时从边界接着移动，避免起步的跳变。 */
export function trackOutsideBand(previous: number, input: number, tolerance: number) {
  'worklet';
  return Math.max(input - tolerance, Math.min(previous, input + tolerance));
}

/** 对死区外的变化做时间平滑，大幅缩放或平移时缩短响应时间。 */
export function smoothPinchSample(
  previous: number,
  target: number,
  tolerance: number,
  elapsedMs: number
) {
  'worklet';

  const distance = Math.abs(target - previous) / tolerance;
  const responseMs = Math.max(16, 52 - Math.max(0, distance - 2) * 5);
  return previous + (target - previous) * (1 - Math.exp(-elapsedMs / responseMs));
}

/** 两个列数共用同一个焦点和格距；重排的图片在同一格内交接。 */
export function layerPosition(
  grid: GridGeometry,
  columns: number,
  index: number,
  pivot: number,
  origin: { x: number; y: number }
) {
  'worklet';
  return {
    x: origin.x + ((index % columns) - (pivot % columns)) * grid.size,
    y: origin.y + (Math.floor(index / columns) - Math.floor(pivot / columns)) * grid.size,
  };
}

export function matchingIndex(
  index: number,
  columns: number,
  otherColumns: number,
  pivot: number,
  count: number
) {
  'worklet';
  const col = (pivot % otherColumns) + (index % columns) - (pivot % columns);
  const row =
    Math.floor(pivot / otherColumns) + Math.floor(index / columns) - Math.floor(pivot / columns);
  const match = row * otherColumns + col;
  if (col < 0 || col >= otherColumns || row < 0 || match >= count) {
    return -1;
  }
  return match;
}

/** 在当前占比最大的布局中，从屏幕上的格子反查图片。尾行空格取最近的图片。 */
export function gridPinchAnchor(
  grid: GridGeometry,
  pivot: number,
  origin: { x: number; y: number },
  x: number,
  y: number,
  count: number,
  upperOrigin = origin
) {
  'worklet';
  const dominant = grid.progress < 0.5 ? grid.lower : grid.upper;
  const other = dominant === grid.lower ? grid.upper : grid.lower;
  const cellAt = (columns: number) => {
    const layer = columns === grid.lower ? origin : upperOrigin;
    const dx = Math.floor((x - layer.x) / grid.size);
    const dy = Math.floor((y - layer.y) / grid.size);
    const row = Math.floor(pivot / columns) + dy;
    const col = (pivot % columns) + dx;
    const lastRow = Math.floor((count - 1) / columns);
    const closestInRow = (candidateRow: number) => {
      const lastCol = Math.min(columns, count - candidateRow * columns) - 1;
      const index = candidateRow * columns + Math.max(0, Math.min(lastCol, col));
      const point = layerPosition(grid, columns, index, pivot, layer);
      const gapX = Math.max(0, point.x - x, x - point.x - grid.size);
      const gapY = Math.max(0, point.y - y, y - point.y - grid.size);
      const inside = candidateRow === row && col === index % columns;
      return { columns, index, inside, distance: gapX * gapX + gapY * gapY };
    };
    const nearestRow = Math.max(0, Math.min(lastRow, row));
    const candidate = closestInRow(nearestRow);
    if (nearestRow === lastRow && lastRow > 0 && candidate.distance > 0) {
      const above = closestInRow(lastRow - 1);
      if (above.distance < candidate.distance) {
        return above;
      }
    }
    return candidate;
  };
  let cell = cellAt(dominant);
  if (!cell.inside && dominant !== other) {
    const alternate = cellAt(other);
    if (alternate.inside || alternate.distance < cell.distance) {
      cell = alternate;
    }
  }
  const lower = layerPosition(grid, grid.lower, cell.index, pivot, origin);
  const upper = layerPosition(grid, grid.upper, cell.index, pivot, upperOrigin);
  const point = cell.columns === grid.lower ? lower : upper;
  const xFraction = Math.max(0, Math.min(1, (x - point.x) / grid.size));
  const yFraction = Math.max(0, Math.min(1, (y - point.y) / grid.size));
  return {
    index: cell.index,
    start: {
      ...point,
      lower: grid.lower,
      progress: grid.progress,
      lowerOffset: { x: lower.x - point.x, y: lower.y - point.y },
      upperOffset: { x: upper.x - point.x, y: upper.y - point.y },
    },
    xFraction,
    yFraction,
    offsetX: point.x + xFraction * grid.size - x,
    offsetY: point.y + yFraction * grid.size - y,
  };
}

/** 中途重新捏合时，从当前屏幕上的位置过渡到下一整列的位置。 */
export function gridAnchorPosition(
  grid: GridGeometry,
  index: number,
  start: ReturnType<typeof gridPinchAnchor>['start']
) {
  'worklet';
  const position = gridPosition(grid, index);
  if (grid.lower === grid.upper || grid.lower !== start.lower || start.progress === 0) {
    return position;
  }
  const towardUpper = grid.progress > start.progress;
  const columns = towardUpper ? grid.upper : grid.lower;
  const size = towardUpper ? grid.upperSize : grid.lowerSize;
  const remaining = towardUpper ? 1 - start.progress : start.progress;
  const fraction = Math.abs(grid.progress - start.progress) / remaining;
  return {
    x: start.x + ((index % columns) * size - start.x) * fraction,
    y: start.y + (Math.floor(index / columns) * size - start.y) * fraction,
  };
}

export function anchoredOffset(
  grid: GridGeometry,
  anchor: ReturnType<typeof gridPinchAnchor>,
  focusY: number,
  viewportHeight: number,
  count: number
) {
  'worklet';
  const point = gridAnchorPosition(grid, Math.min(count - 1, anchor.index), anchor.start);
  const y = point.y + anchor.yFraction * grid.size - (focusY + anchor.offsetY);
  return Math.max(0, Math.min(Math.max(0, grid.height - viewportHeight), y));
}

/** 以手指焦点决定可见布局的顶部，松手交接后沿用原生滚动位置。 */
export function gridViewportOffset(
  grid: GridGeometry,
  anchor: ReturnType<typeof gridPinchAnchor> | null,
  focusY: number,
  height: number,
  scrollY: number,
  count: number,
  pending: { target: number; from: number } | null = null
) {
  'worklet';
  if (anchor && count > 0) {
    return anchoredOffset(grid, anchor, focusY, height, count);
  }
  return pending ? pending.target + scrollY - pending.from : scrollY;
}

/** 可点击的格子固定在吸附终点，抵消原生 ScrollView 仍在变化的偏移。 */
export function gridHitShift(
  grid: GridGeometry,
  anchor: ReturnType<typeof gridPinchAnchor> | null,
  focusY: number,
  height: number,
  scrollY: number,
  count: number,
  pending: { target: number; from: number } | null = null
) {
  'worklet';
  return scrollY - gridViewportOffset(grid, anchor, focusY, height, scrollY, count, pending);
}

/** 交接时两层位置分别连续。到达整数列或交接动画结束后，两层使用同一原点。 */
export function gridMotionOrigins(
  grid: GridGeometry,
  origin: Point,
  start: ReturnType<typeof gridPinchAnchor>['start'] | undefined,
  remaining: number
) {
  'worklet';
  if (
    !start ||
    !remaining ||
    grid.lower === grid.upper ||
    grid.lower !== start.lower ||
    start.progress === 0
  ) {
    return { lower: origin, upper: origin };
  }
  const weight =
    remaining *
    Math.min(grid.progress / start.progress, (1 - grid.progress) / (1 - start.progress));
  const shifted = (offset: Point) => ({
    x: origin.x + offset.x * weight,
    y: origin.y + offset.y * weight,
  });
  return { lower: shifted(start.lowerOffset), upper: shifted(start.upperOffset) };
}

/** 两套布局各自从左边缘排起；换行的纵向位置继续跟随手指。 */
export function leftAlignedGridOrigins(
  grid: GridGeometry,
  pivot: number,
  origins: { lower: Point; upper: Point }
) {
  'worklet';
  return {
    lower: { x: (pivot % grid.lower) * grid.size, y: origins.lower.y },
    upper: { x: (pivot % grid.upper) * grid.size, y: origins.upper.y },
  };
}

/** 另一层的完整行和尾行在该格子内占据的面积比例。 */
export function layerCoverage(
  point: Point,
  size: number,
  columns: number,
  pivot: number,
  origin: Point,
  count: number
) {
  'worklet';
  const left = origin.x - (pivot % columns) * size;
  const top = origin.y - Math.floor(pivot / columns) * size;
  const full = Math.floor(count / columns);
  const overlap = (at: number, from: number, length: number) =>
    Math.max(0, Math.min(at + size, from + length) - Math.max(at, from));
  const body = overlap(point.x, left, columns * size) * overlap(point.y, top, full * size);
  const tail =
    overlap(point.x, left, (count % columns) * size) * overlap(point.y, top + full * size, size);
  return Math.min(1, (body + tail) / (size * size));
}

export interface GridHitLayout {
  columns: number;
  size: number;
  shiftY: number;
}

/** 手指落在视口的坐标，映射到吸附终点的图片。 */
export function gridTapIndex(
  layout: GridHitLayout,
  x: number,
  y: number,
  scrollY: number,
  count: number
) {
  'worklet';
  const { size, columns, shiftY } = layout;
  const contentY = y + scrollY - shiftY;
  const col = Math.floor(x / size);
  const row = Math.floor(contentY / size);
  const index = row * columns + col;
  if (col < 0 || col >= columns || row < 0 || index >= count) {
    return -1;
  }
  const localX = x - col * size;
  const localY = contentY - row * size;
  return Math.min(localX, localY, size - localX, size - localY) >= 2 ? index : -1;
}

type MountWindow = { start: number; end: number };

/** 双指往返时保留已经挂载的邻近格子；焦点远移或松手后恢复按需挂载。 */
export function gridMountWindow(
  start: number,
  end: number,
  count: number,
  previous?: MountWindow,
  capacity = 0
): MountWindow {
  'worklet';
  const first = Math.min(count, Math.max(0, Math.floor(start / 24) * 24));
  const last = Math.min(count, Math.max(first, Math.ceil(end / 24) * 24));
  if (!previous || capacity === 0) {
    return { start: first, end: last };
  }
  const contained = first >= previous.start && last <= previous.end;
  if (contained) {
    return { start: previous.start, end: Math.min(count, previous.end) };
  }
  const overlaps = previous.start < last && first < previous.end;
  if (overlaps) {
    const retainedStart = Math.min(first, previous.start);
    const retainedEnd = Math.min(count, Math.max(last, previous.end));
    if (retainedEnd - retainedStart <= capacity) {
      return { start: retainedStart, end: retainedEnd };
    }
  }
  return { start: first, end: last };
}

/** 格子用百分比定位，捏合每帧只调整整层的边界，格子内的间距和图标仍按原尺寸排版。 */
export function gridLayerBounds(
  grid: GridGeometry,
  columns: number,
  pivot: number,
  originY: number,
  count: number
) {
  'worklet';
  return {
    y: originY - Math.floor(pivot / columns) * grid.size,
    width: columns * grid.size,
    height: Math.ceil(count / columns) * grid.size,
  };
}

export type GridMountRanges = MountWindow & {
  hitStart: number;
  hitEnd: number;
  overlay: MountWindow | null;
};

/** 两个绘制层和命中层各自复用已经挂载的区间，普通滚动时释放过渡层。 */
export function gridMountRanges(
  requested: MountWindow & { firstHit: number; lastHit: number; capacity: number },
  count: number,
  previous: GridMountRanges
): GridMountRanges {
  'worklet';
  const { start, end, firstHit, lastHit, capacity } = requested;
  const visual = gridMountWindow(start, end, count, previous, capacity);
  const overlay =
    capacity > 0
      ? gridMountWindow(start, end, count, previous.overlay ?? undefined, capacity)
      : null;
  const hit = gridMountWindow(
    firstHit,
    lastHit,
    count,
    { start: previous.hitStart, end: previous.hitEnd },
    capacity
  );
  const visualChanged = visual.start !== previous.start || visual.end !== previous.end;
  const hitChanged = hit.start !== previous.hitStart || hit.end !== previous.hitEnd;
  const overlayChanged =
    overlay?.start !== previous.overlay?.start || overlay?.end !== previous.overlay?.end;
  if (visualChanged || hitChanged || overlayChanged) {
    return { ...visual, hitStart: hit.start, hitEnd: hit.end, overlay };
  }
  return previous;
}

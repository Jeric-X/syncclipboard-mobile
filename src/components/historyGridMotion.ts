export interface GridHitLayout {
  columns: number;
  size: number;
  shiftY: number;
}

interface GridGeometry {
  lower: number;
  upper: number;
  lowerSize: number;
  upperSize: number;
  progress: number;
  size: number;
  height: number;
}

/** 缩小时一露出新列就补齐。反向跨过半列后，再次经过半列才换回。 */
export function gridDisplayColumns(current: number, previous: number, density: number) {
  'worklet';
  const lower = Math.floor(density);
  const upper = Math.ceil(density);
  const half = lower + 0.5;
  if (density > previous && (previous <= lower || density >= half)) {
    return upper;
  }
  if (density < previous && previous >= half && density <= half) {
    return lower;
  }
  return Math.max(lower, Math.min(upper, current));
}

const COLUMN_SWAP_DELAY_MS = 300;

interface GridColumnState {
  columns: number;
  confirmed: number;
  since: number;
}

/** 列数决定格子的位置。只有目标列数稳定后，才允许已有格子换图。 */
export function gridColumnState(
  current: GridColumnState,
  previous: number,
  density: number,
  now: number
): GridColumnState {
  'worklet';
  const columns = gridDisplayColumns(current.columns, previous, density);
  if (columns !== current.columns) {
    return { columns, confirmed: current.confirmed, since: now };
  }
  if (columns !== current.confirmed && now - current.since >= COLUMN_SWAP_DELAY_MS) {
    return { ...current, confirmed: columns };
  }
  return current;
}

/** 由当前格宽计算相邻整列之间的进度，供列表高度和焦点纵坐标共用。 */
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

/**
 * 按实际显示的列数和纵向原点定位焦点。末行未填满时比较它和上一行的最近图片。
 */
export function gridPinchAnchor(layout: GridHitLayout, x: number, y: number, count: number) {
  'worklet';
  const { columns, size, shiftY } = layout;
  const col = Math.floor(x / size);
  const lastRow = Math.floor((count - 1) / columns);
  const row = Math.max(0, Math.min(lastRow, Math.floor((y - shiftY) / size)));
  const closestInRow = (candidate: number) => {
    const lastCol = Math.min(columns, count - candidate * columns) - 1;
    const column = Math.max(0, Math.min(lastCol, col));
    const left = column * size;
    const top = shiftY + candidate * size;
    const gapX = Math.max(0, left - x, x - left - size);
    const gapY = Math.max(0, top - y, y - top - size);
    return { index: candidate * columns + column, top, distance: gapX * gapX + gapY * gapY };
  };
  let cell = closestInRow(row);
  if (row === lastRow && row > 0 && cell.distance > 0) {
    const above = closestInRow(row - 1);
    if (above.distance < cell.distance) {
      cell = above;
    }
  }
  const yFraction = Math.max(0, Math.min(1, (y - cell.top) / size));
  return {
    index: cell.index,
    start: { y: cell.top, lower: columns, progress: 0 },
    yFraction,
    offsetY: cell.top + yFraction * size - y,
  };
}

/** 换列时只插值焦点的纵坐标。中途重新捏合时从图片所在行的实际位置接续。 */
export function gridAnchorY(
  grid: GridGeometry,
  index: number,
  start?: ReturnType<typeof gridPinchAnchor>['start']
) {
  'worklet';
  const lowerY = Math.floor(index / grid.lower) * grid.lowerSize;
  const upperY = Math.floor(index / grid.upper) * grid.upperSize;
  const resume =
    start && start.progress > 0 && grid.lower === start.lower && grid.lower !== grid.upper;
  if (!resume) {
    return lowerY + (upperY - lowerY) * grid.progress;
  }
  const towardUpper = grid.progress > start.progress;
  const target = towardUpper ? upperY : lowerY;
  const remaining = towardUpper ? 1 - start.progress : start.progress;
  const fraction = Math.abs(grid.progress - start.progress) / remaining;
  return start.y + (target - start.y) * fraction;
}

export function anchoredOffset(
  grid: GridGeometry,
  anchor: ReturnType<typeof gridPinchAnchor>,
  focusY: number,
  viewportHeight: number,
  count: number
) {
  'worklet';
  const top = gridAnchorY(grid, Math.min(count - 1, anchor.index), anchor.start);
  const y = top + anchor.yFraction * grid.size - (focusY + anchor.offsetY);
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

/** 按当前网格的内容坐标命中，排除格间空隙。 */
export function gridTapIndex(layout: GridHitLayout, x: number, y: number, count: number) {
  'worklet';
  const { size, columns, shiftY } = layout;
  const contentY = y - shiftY;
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

/** 普通滚动按一小批完整行补图，给视口前后的缩略图预留解码时间。 */
export function scrollThumbnailWindow(
  top: number,
  height: number,
  size: number,
  columns: number,
  count: number,
  lead: number
) {
  'worklet';
  const bias = Math.max(-height, Math.min(height, lead));
  // 不含当前视口。沿滚动方向预载 2 屏，另一侧保留 1 屏，反向滚动时逐步交换。
  const before = (3 * height - bias) / 2;
  const after = (3 * height + bias) / 2;
  const batchRows = Math.max(1, Math.ceil(height / size / 4));
  const batchHeight = size * batchRows;
  const batchItems = columns * batchRows;
  return {
    start: Math.min(count, Math.max(0, Math.floor((top - before) / batchHeight) * batchItems)),
    end: Math.min(count, Math.ceil((top + height + after) / batchHeight) * batchItems),
  };
}

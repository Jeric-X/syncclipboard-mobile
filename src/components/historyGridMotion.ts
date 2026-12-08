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
  count: number
) {
  'worklet';
  const dominant = grid.progress < 0.5 ? grid.lower : grid.upper;
  const other = dominant === grid.lower ? grid.upper : grid.lower;
  const dx = Math.floor((x - origin.x) / grid.size);
  const dy = Math.floor((y - origin.y) / grid.size);
  const cellAt = (columns: number) => {
    const row = Math.floor(pivot / columns) + dy;
    const col = (pivot % columns) + dx;
    const lastRow = Math.floor((count - 1) / columns);
    const closestInRow = (candidateRow: number) => {
      const lastCol = Math.min(columns, count - candidateRow * columns) - 1;
      const index = candidateRow * columns + Math.max(0, Math.min(lastCol, col));
      const point = layerPosition(grid, columns, index, pivot, origin);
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
  const point = layerPosition(grid, cell.columns, cell.index, pivot, origin);
  const xFraction = Math.max(0, Math.min(1, (x - point.x) / grid.size));
  const yFraction = Math.max(0, Math.min(1, (y - point.y) / grid.size));
  return {
    index: cell.index,
    start: { ...point, lower: grid.lower, progress: grid.progress },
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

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

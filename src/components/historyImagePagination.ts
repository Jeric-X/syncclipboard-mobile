/** 列表序号与从左起算的页坐标互转，支持页间的小数位置。 */
export function pageCoordinate(index: number, count: number, rtl: boolean) {
  'worklet';
  return rtl ? count - 1 - index : index;
}

/** 从已完成布局的原生滚动事件定位视口中心的图片，包括系统无障碍翻页。 */
export function getScrolledPreviewHash(
  keys: string[],
  width: number,
  viewportWidth: number,
  contentWidth: number,
  offset: number,
  rtl: boolean
) {
  'worklet';
  if (width <= 0 || Math.abs(viewportWidth - width) >= 0.5) {
    return undefined;
  }
  if (Math.round(contentWidth / width) !== keys.length) {
    return undefined;
  }
  const page = Math.round(offset / width);
  return keys[pageCoordinate(page, keys.length, rtl)];
}

/** 将仍可见的一页或两页映射到新列表，保留页内的拖动距离。 */
export function survivingPageOffset(
  before: string[],
  after: string[],
  offset: number,
  width: number,
  rtl: boolean
): number | null {
  'worklet';
  const position = offset / width;
  const rounded = Math.round(position);
  const aligned = Math.abs(offset - rounded * width) < 0.5;
  const physicalPage = aligned ? rounded : Math.floor(position);
  const first = pageCoordinate(physicalPage, before.length, rtl);
  const next = rtl ? first - 1 : first + 1;
  const index = after.indexOf(before[first]);
  if (index < 0) {
    return null;
  }
  const adjacent = rtl ? index - 1 : index + 1;
  if (!aligned && after[adjacent] !== before[next]) {
    return null;
  }
  const newPage = pageCoordinate(index, after.length, rtl);
  return aligned ? newPage * width : offset + (newPage - physicalPage) * width;
}

/** 按旧列表中的距离选邻居。距离相同时优先原列表中较前的一张。 */
export function nearestSurvivingPage(before: string[], after: string[], center: number) {
  'worklet';
  const survivors = new Set(after);
  let nearest = -1;
  for (let i = 0; i < before.length; i++) {
    if (!survivors.has(before[i])) {
      continue;
    }
    if (nearest < 0 || Math.abs(i - center) < Math.abs(nearest - center)) {
      nearest = i;
    }
  }
  return after.indexOf(before[nearest]);
}

/** 列表变更时保留当前图或已选的目标图，只有连续拖动需要换算页间距离。 */
export function resolvePreviewPosition(
  before: string[],
  after: string[],
  position: {
    visibleHash: string;
    snapHash: string | null;
    offset: number;
    width: number;
    rtl: boolean;
    moving: boolean;
  }
) {
  'worklet';
  const { visibleHash, snapHash, offset, width, rtl, moving } = position;
  const visible = after.indexOf(visibleHash);
  const target = snapHash === null ? -1 : after.indexOf(snapHash);
  const pageOffset = (index: number) => pageCoordinate(index, after.length, rtl) * width;
  if (moving) {
    const between = survivingPageOffset(before, after, offset, width, rtl);
    const canContinue = snapHash === null || target >= 0;
    if (between !== null && visible >= 0 && canContinue) {
      return {
        hash: visibleHash,
        offset: between,
        destination: target < 0 ? null : pageOffset(target),
      };
    }
  }
  let index = target >= 0 ? target : visible;
  if (index < 0 || (moving && target < 0)) {
    // 停稳后按图片身份找邻居。只有拖动途中才用两页之间的实际进度。
    const center = moving
      ? pageCoordinate(offset / width, before.length, rtl)
      : Math.max(0, before.indexOf(visibleHash));
    index = nearestSurvivingPage(before, after, center);
    if (index < 0) {
      // 没有任何旧图片时，保留最近的列表位置。
      index = Math.max(0, Math.min(after.length - 1, Math.round(center)));
    }
  }
  return { hash: after[index], offset: pageOffset(index), destination: null };
}

/** 翻页动画已结束且视口对齐到指定图片。 */
export function isPageSettled(offset: number, page: number, destination: number | null) {
  'worklet';
  return destination === null && Math.abs(offset - page) < 0.5;
}

/** 手指位移、画面起点及本次翻页的逻辑起点。 */
export interface PreviewDrag {
  baseKey: string;
  originX: number;
  travel: number;
  turnOrigin: number;
}

/** 布局变更后，只有仍指向同一张邻图的位移才计入松手翻页。 */
export function reconcilePreviewDrag(
  drag: PreviewDrag,
  before: string[],
  after: string[],
  next: { hash: string; offset: number },
  previousOffset: number,
  width: number,
  rtl: boolean
): PreviewDrag {
  'worklet';
  const oldIndex = before.indexOf(drag.baseKey);
  const newIndex = after.indexOf(drag.baseKey);
  const direction = Math.sign(drag.travel - drag.turnOrigin) * (rtl ? 1 : -1);
  const oldNeighbor = before[oldIndex + direction];
  const sameNeighbor =
    oldIndex >= 0 && newIndex >= 0 && oldNeighbor === after[newIndex + direction];
  const mappedOffset = survivingPageOffset(before, after, previousOffset, width, rtl);
  const page = Math.round(previousOffset / width);
  const reachedOldNeighbor =
    Math.abs(previousOffset - page * width) < 0.5 &&
    before[pageCoordinate(page, before.length, rtl)] === oldNeighbor;
  const keepBase = newIndex >= 0 && mappedOffset === next.offset;
  const travel = Math.max(-width, Math.min(width, drag.travel));
  const shiftedOrigin = drag.originX + (next.offset - previousOffset);
  const lastOffset = (after.length - 1) * width;
  const shiftedOffset = Math.max(0, Math.min(lastOffset, shiftedOrigin - travel));
  // 边界未移动时保留被截住的位移。边界放开时从屏幕实际位置继续。
  const keepTurn = keepBase && sameNeighbor;
  const keepOrigin = keepTurn && Math.abs(shiftedOffset - next.offset) < 0.5;
  // 两图之间插入新图时，已完整滑入的旧邻图就是本次手势的选择。
  const alignedNeighbor = keepBase && !sameNeighbor && reachedOldNeighbor;
  let baseKey = keepBase ? drag.baseKey : next.hash;
  if (alignedNeighbor) {
    baseKey = oldNeighbor;
  }
  return {
    baseKey,
    originX: keepOrigin ? shiftedOrigin : next.offset + travel,
    travel: drag.travel,
    turnOrigin: keepTurn ? drag.turnOrigin : drag.travel,
  };
}

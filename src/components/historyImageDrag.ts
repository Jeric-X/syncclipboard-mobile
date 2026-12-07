// 旋转和等比缩放可能在已贴边的位置留下浮点误差。
const EDGE_EPSILON = 0.001;

type Point = { x: number; y: number };

/** 根据拖动主方向选择图片平移、翻页或退出。 */
export function getImageDragTarget(origin: Point, limit: Point, dx: number, dy: number) {
  'worklet';
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 3) {
    return 'pending';
  }
  if (Math.abs(dx) > Math.abs(dy)) {
    if (Math.sign(dx) * origin.x < limit.x - EDGE_EPSILON) {
      return 'image';
    }
    return dx > 0 ? 'previous' : 'next';
  }
  if (Math.sign(dy) * origin.y < limit.y - EDGE_EPSILON) {
    return 'image';
  }
  return dy > 0 ? 'dismissDown' : 'dismissUp';
}

/** 页面消失或本次拖动结束时，只归还自己持有的翻页手势。 */
export function releaseImagePagingOwner(owner: { value: string | null }, pageKey: string) {
  'worklet';
  if (owner.value === pageKey) {
    owner.value = null;
  }
}

/** 横向无平移空间时可以越过起点，连续拖向另一张图片。 */
export function getPageDragTravel(
  target: 'previous' | 'next',
  dx: number,
  horizontalPanLimit: number
) {
  'worklet';
  if (horizontalPanLimit <= EDGE_EPSILON) {
    return dx;
  }
  return target === 'previous' ? Math.max(0, dx) : Math.min(0, dx);
}

/** 从当前偏移续拖；仅在图片本身可纵向平移时限制退出方向。 */
export function getDismissOffset(
  target: 'dismissUp' | 'dismissDown',
  start: number,
  dy: number,
  verticalPanLimit: number
) {
  'worklet';
  if (verticalPanLimit <= EDGE_EPSILON) {
    return start + dy;
  }
  if (target === 'dismissUp') {
    return Math.min(Math.max(0, start), start + dy);
  }
  return Math.max(Math.min(0, start), start + dy);
}

/** 按删除前各页的屏幕位置，找到仍存在且离视口中心最近的图片。 */
export function nearestSurvivingPage(
  before: string[],
  after: string[],
  offset: number,
  width: number,
  rtl: boolean
) {
  'worklet';
  const center = rtl ? before.length - 1 - offset / width : offset / width;
  const survivors = new Set(after);
  let nearest = -1;
  for (let i = 0; i < before.length; i++) {
    if (
      survivors.has(before[i]) &&
      (nearest < 0 || Math.abs(i - center) < Math.abs(nearest - center))
    ) {
      nearest = i;
    }
  }
  return after.indexOf(before[nearest]);
}

/** 只允许对已停止且已对齐到当前图片的预览执行删除。 */
export function isPageSettled(
  offset: number,
  page: number,
  owner: string | null,
  destination: number | null
) {
  'worklet';
  return owner === null && destination === null && Math.abs(offset - page) < 0.5;
}

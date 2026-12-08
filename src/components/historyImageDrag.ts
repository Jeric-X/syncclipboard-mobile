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

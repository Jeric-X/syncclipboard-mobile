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

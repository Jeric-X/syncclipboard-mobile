export const DOUBLE_TAP_SCALE = 3;

/** 用连续的四分之一圈表示角度，让跨过一整圈或中途转向时都走最短路径。 */
export function nearestQuarterTurn(current: number, orientation: number): number {
  'worklet';
  return orientation + 4 * Math.round((current - orientation) / 4);
}

function rotatedBounds(width: number, height: number, turns: number) {
  'worklet';
  if (Number.isInteger(turns)) {
    return turns % 2 === 0 ? { width, height } : { width: height, height: width };
  }
  const angle = ((turns % 4) * Math.PI) / 2;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  return { width: width * cos + height * sin, height: width * sin + height * cos };
}

/** 按当前角度的包围盒计算等比缩放，同时给平移手势提供屏幕坐标系中的边界。 */
export function fitRotatedImage(
  imageWidth: number,
  imageHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  turns: number
) {
  'worklet';
  const { width, height } = rotatedBounds(imageWidth, imageHeight, turns);
  const scaleToFit = Math.min(viewportWidth / width, viewportHeight / height);
  const scale = Math.min(1, scaleToFit);
  const fittedWidth = width * scale;
  const fittedHeight = height * scale;
  // 小图至少放大到一边贴屏，已贴屏的图片则让另一边也贴屏。
  const touchesEdge = scaleToFit <= 1 + Number.EPSILON;
  const doubleTapScale = touchesEdge
    ? Math.max(DOUBLE_TAP_SCALE, viewportWidth / fittedWidth, viewportHeight / fittedHeight)
    : Math.max(DOUBLE_TAP_SCALE, scaleToFit);
  return {
    width: fittedWidth,
    height: fittedHeight,
    scale,
    doubleTapScale,
  };
}

/** 重力在屏幕平面上的投影决定照片朝向。平放或接近对角线时保留上一次方向。 */
export function imageQuarterTurn(x: number, y: number, previous: number): number {
  'worklet';
  if (Math.hypot(x, y) < 4) {
    return previous;
  }
  if (Math.abs(x) > Math.abs(y) * 1.25) {
    return x > 0 ? -1 : 1;
  }
  if (Math.abs(y) > Math.abs(x) * 1.25) {
    return y > 0 ? 2 : 0;
  }
  return previous;
}

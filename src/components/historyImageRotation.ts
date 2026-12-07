export const DOUBLE_TAP_SCALE = 3;

/** 用连续的四分之一圈表示角度，让跨过一整圈或中途转向时都走最短路径。 */
export function nearestQuarterTurn(current: number, orientation: number): number {
  'worklet';
  return orientation + 4 * Math.round((current - orientation) / 4);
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
  const angle = ((turns % 4) * Math.PI) / 2;
  const cos = Number.isInteger(turns) ? (turns % 2 === 0 ? 1 : 0) : Math.abs(Math.cos(angle));
  const sin = Number.isInteger(turns) ? 1 - cos : Math.abs(Math.sin(angle));
  const width = imageWidth * cos + imageHeight * sin;
  const height = imageWidth * sin + imageHeight * cos;
  const scaleToFit = Math.min(viewportWidth / width, viewportHeight / height);
  const scale = Math.min(1, scaleToFit);
  const fittedWidth = width * scale;
  const fittedHeight = height * scale;
  // 只要初始预览有一边贴屏，双击就至少让另一边也贴屏。
  const touchesEdge = scaleToFit <= 1 + Number.EPSILON;
  const doubleTapScale = touchesEdge
    ? Math.max(DOUBLE_TAP_SCALE, viewportWidth / fittedWidth, viewportHeight / fittedHeight)
    : DOUBLE_TAP_SCALE;
  return {
    width: fittedWidth,
    height: fittedHeight,
    scale,
    doubleTapScale,
  };
}

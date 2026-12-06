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
  const angle = (turns * Math.PI) / 2;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const width = imageWidth * cos + imageHeight * sin;
  const height = imageWidth * sin + imageHeight * cos;
  const scaleToFit = Math.min(viewportWidth / width, viewportHeight / height);
  const scale = Math.min(1, scaleToFit);
  return {
    width: width * scale,
    height: height * scale,
    scale,
    doubleTapScale: Math.max(2, scaleToFit / scale),
  };
}

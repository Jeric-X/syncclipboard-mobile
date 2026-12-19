import { fitRotatedImage, nearestQuarterTurn } from '@/components/historyImageRotation';

test('连续转动和中途反转都从当前角度走最近的方向', () => {
  expect(nearestQuarterTurn(1.9, -1)).toBe(3);
  expect(nearestQuarterTurn(-1.9, 2)).toBe(-2);
  expect(nearestQuarterTurn(3.8, 0)).toBe(4);
  expect(nearestQuarterTurn(0.4, 0)).toBe(0);
});

test.each([
  [900, 600],
  [600, 900],
])('旋转中按当前角度等比适配，并在横竖方向贴合屏幕', (w, h) => {
  const viewport = { width: 390, height: 844 };
  for (const turns of [0, 0.25, 0.5, 0.75, 1, 2, -1]) {
    const fitted = fitRotatedImage(w, h, viewport.width, viewport.height, turns);
    const radians = (turns * Math.PI) / 2;
    const cosine = Math.abs(Math.cos(radians));
    const sine = Math.abs(Math.sin(radians));
    expect((w * cosine + h * sine) * fitted.scale).toBeCloseTo(fitted.width);
    expect((w * sine + h * cosine) * fitted.scale).toBeCloseTo(fitted.height);
    expect(Math.max(fitted.width / viewport.width, fitted.height / viewport.height)).toBeCloseTo(1);
  }
});

test.each([
  [100, 60, 0, 100, 60],
  [100, 60, 1, 60, 100],
  [2000, 200, 0, 390, 39],
  [150, 1500, 0, 84.4, 844],
  [390, 844, 0, 390, 844],
])('按原图大小显示，仅等比缩小超出屏幕的尺寸', (w, h, turns, width, height) => {
  const fit = fitRotatedImage(w, h, 390, 844, turns);
  expect(fit.width).toBeCloseTo(width);
  expect(fit.height).toBeCloseTo(height);
});

test.each([
  [100, 60, 0, 390 / 100],
  [60, 200, 0, 844 / 200],
  [100, 60, 1, 390 / 60],
  [130, 60, 0, 3],
  [200, 100, 0, 3],
  [390, 39, 0, 844 / 39],
  [780, 1000, 0, 3],
  [2000, 200, 0, 844 / 39],
  [150, 1500, 0, 390 / 84.4],
  [200, 2000, 1, 844 / 39],
])('双击至少放大三倍，小图贴一边，已贴屏的图片贴另一边 (%i × %i, %i)', (w, h, turns, expected) => {
  expect(fitRotatedImage(w, h, 390, 844, turns).doubleTapScale).toBeCloseTo(expected);
});

test('长图预览刚好贴满屏幕高度时，按显示宽度计算倍率', () => {
  expect(fitRotatedImage(84.4, 844, 390, 844, 0).doubleTapScale).toBeCloseTo(390 / 84.4);
});

test.each([-8, -4, 0, 4, 8])('完整转动后保持相同的双击倍率 (%i)', (turns) => {
  expect(fitRotatedImage(390, 200, 390, 844, turns).doubleTapScale).toBeCloseTo(844 / 200);
});

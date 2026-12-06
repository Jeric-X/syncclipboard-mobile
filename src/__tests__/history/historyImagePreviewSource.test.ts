import { Platform, type View } from 'react-native';
import { measurePreviewSource } from '@/components/historyImagePreviewSource';

function viewAt(x: number, y: number, width: number, height: number) {
  return {
    ownerDocument: null,
    getBoundingClientRect: () => ({
      x,
      y,
      width,
      height,
      left: x,
      right: x + width,
      top: y,
      bottom: y + height,
      toJSON: () => ({ x, y, width, height }),
    }),
  };
}

const originalOS = Platform.OS;
afterEach(() => {
  Platform.OS = originalOS;
});

test.each([
  ['android', -8, -40, 18, 220],
  ['android', 0, 0, 10, 180],
  ['ios', -8, -40, 10, 180],
] as const)('%s 从根视图 (%i, %i) 对齐裁切边缘和图片中心', (os, rootX, rootY, x, y) => {
  Platform.OS = os;
  const image = {
    ...viewAt(10, 160, 96, 96),
    ownerDocument: { documentElement: viewAt(rootX, rootY, 400, 800) } as View['ownerDocument'],
  };
  const viewport = viewAt(0, 180, 400, 500);
  expect(measurePreviewSource(image, viewport, 4, 'cover')).toEqual({
    x,
    y,
    width: 96,
    height: 76,
    imageWidth: 96,
    imageHeight: 96,
    centerX: x + 48,
    centerY: y + 28,
    radius: 4,
    resizeMode: 'cover',
  });
});

test('完全滚出视口的缩略图没有返回动画目标', () => {
  expect(
    measurePreviewSource(viewAt(0, 0, 96, 96), viewAt(0, 180, 400, 500), 4, 'cover')
  ).toBeNull();
});

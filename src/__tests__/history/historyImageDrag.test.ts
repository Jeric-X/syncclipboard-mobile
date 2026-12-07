import { getImageDragTarget } from '@/components/historyImageDrag';

const limit = { x: 120, y: 80 };

test.each([
  [100, 0, 200, 10],
  [-100, 0, -200, -10],
  [0, 70, 1, 200],
  [0, -70, 1, -200],
  [120, 0, -300, 1],
  [0, -80, 1, 300],
])('从 (%i, %i) 向 (%i, %i) 拖动时，即使位移越过边缘也只平移图片', (x, y, dx, dy) => {
  expect(getImageDragTarget({ x, y }, limit, dx, dy)).toBe('image');
});

test.each([
  [120, 0, 20, 2, 'previous'],
  [-120, 0, -20, 2, 'next'],
  [0, 80, 2, 20, 'dismissDown'],
  [0, -80, 2, -20, 'dismissUp'],
] as const)('从 (%i, %i) 已到达的边缘向 (%i, %i) 拖动时触发 %s', (x, y, dx, dy, target) => {
  expect(getImageDragTarget({ x, y }, limit, dx, dy)).toBe(target);
});

test('未放大时可翻页和退出，轻触偏移保留待定状态', () => {
  const zero = { x: 0, y: 0 };
  expect(getImageDragTarget(zero, { x: 1e-12, y: 0 }, -20, 1)).toBe('next');
  expect(getImageDragTarget(zero, zero, -20, 1)).toBe('next');
  expect(getImageDragTarget(zero, zero, 1, 20)).toBe('dismissDown');
  expect(getImageDragTarget(zero, zero, 1, 1)).toBe('pending');
});

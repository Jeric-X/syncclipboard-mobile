import {
  getDismissOffset,
  getImageDragTarget,
  getPageDragTravel,
  nearestSurvivingPage,
  isPageSettled,
  releaseImagePagingOwner,
} from '@/components/historyImageDrag';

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

test.each([
  ['dismissDown', 20, -12, 8],
  ['dismissDown', 20, -40, 0],
  ['dismissUp', -20, 12, -8],
  ['dismissUp', -20, 40, 0],
  ['dismissUp', 20, -3, 17],
  ['dismissDown', -20, 3, -17],
] as const)('回弹期间从 %s 续拖，按当前显示偏移返回中心', (target, start, dy, expected) => {
  expect(getDismissOffset(target, start, dy, limit.y)).toBe(expected);
});

test.each([
  ['dismissDown', 0, [20, 0, -80], [20, 0, -80]],
  ['dismissUp', 0, [-20, 0, 80], [-20, 0, 80]],
  ['dismissDown', 20, [10, -20, -35], [30, 0, -15]],
] as const)('无纵向平移空间时从 %s 起手可以不抬手越过中心', (target, start, moves, expected) => {
  expect(moves.map((dy) => getDismissOffset(target, start, dy, 0))).toEqual(expected);
});

test('翻页中的图片被移除时释放手势，迟到的清理不会打断其他图片的新手势', () => {
  const owner: { value: string | null } = { value: 'removed' };
  releaseImagePagingOwner(owner, 'removed');
  expect(owner.value).toBeNull();

  owner.value = 'next';
  releaseImagePagingOwner(owner, 'removed');
  expect(owner.value).toBe('next');
});

test.each([
  ['next', 25, 0],
  ['previous', -25, 0],
] as const)(
  '从 %s 反向翻页，忽略贴屏误差，只对有实际平移空间的图限制方向',
  (target, reverse, stopped) => {
    const roundingLimit = (390.00000000000006 - 390) / 2;
    expect(getPageDragTravel(target, reverse, roundingLimit)).toBe(reverse);
    expect(getPageDragTravel(target, reverse, 10)).toBe(stopped);
  }
);

test('拖动页消失时按原来的屏幕中心选择剩余图片，支持反向排列', () => {
  const before = ['a', 'b', 'c', 'd'];
  const after = ['a', 'c', 'd'];
  expect(nearestSurvivingPage(before, after, 145, 100, false)).toBe(1);
  expect(nearestSurvivingPage(before, after, 65, 100, false)).toBe(0);
  expect(nearestSurvivingPage(before, after, 155, 100, true)).toBe(1);
});

test('仅允许删除已对齐且没有拖动或翻页动画的当前页', () => {
  expect(isPageSettled(200, 200, null, null)).toBe(true);
  expect(isPageSettled(150, 200, null, null)).toBe(false);
  expect(isPageSettled(200, 200, 'a', null)).toBe(false);
  expect(isPageSettled(200, 200, null, 300)).toBe(false);
});

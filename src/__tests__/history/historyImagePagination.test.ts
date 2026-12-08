import {
  getScrolledPreviewHash,
  isPageSettled,
  nearestSurvivingPage,
  resolvePreviewPosition,
  survivingPageOffset,
} from '@/components/historyImagePagination';

test('拖动页消失时按原列表中的页间位置选择剩余图片', () => {
  const before = ['a', 'b', 'c', 'd'];
  const after = ['a', 'c', 'd'];
  expect(nearestSurvivingPage(before, after, 1.45)).toBe(1);
  expect(nearestSurvivingPage(before, after, 0.65)).toBe(0);
  expect(nearestSurvivingPage(before, after, 1)).toBe(0);
});

test('翻页动画结束并对齐目标页时才算停稳', () => {
  expect(isPageSettled(200, 200, null)).toBe(true);
  expect(isPageSettled(150, 200, null)).toBe(false);
  expect(isPageSettled(200, 200, 300)).toBe(false);
});

test('前页被删时保留可见图、翻页进度和目的页的物理位置', () => {
  const before = ['a', 'b', 'c', 'd'];
  const after = ['b', 'c', 'd'];
  expect(survivingPageOffset(before, after, 100, 100, false)).toBe(0);
  expect(survivingPageOffset(before, after, 225, 100, false)).toBe(125);
  expect(survivingPageOffset(before, after, 300, 100, false)).toBe(200);
  expect(survivingPageOffset(before, after, 75, 100, true)).toBe(75);
  expect(survivingPageOffset(before, ['a', 'b', 'c'], 175, 100, true)).toBe(75);
  expect(survivingPageOffset(before, after, 50, 100, false)).toBeNull();
});

test('已松手翻向 C 时 B 消失，两种排列都停在 C；若 C 消失则选最近的剩余图', () => {
  const before = ['a', 'b', 'c', 'd'];
  const after = ['a', 'c', 'd'];
  expect(
    resolvePreviewPosition(before, after, {
      visibleHash: 'b',
      snapHash: 'c',
      offset: 105,
      width: 100,
      rtl: false,
      moving: true,
    }).hash
  ).toBe('c');
  expect(
    resolvePreviewPosition(before, after, {
      visibleHash: 'b',
      snapHash: 'c',
      offset: 195,
      width: 100,
      rtl: true,
      moving: true,
    }).hash
  ).toBe('c');
  expect(
    resolvePreviewPosition(before, ['a', 'b', 'd'], {
      visibleHash: 'b',
      snapHash: 'c',
      offset: 125,
      width: 100,
      rtl: false,
      moving: true,
    }).hash
  ).toBe('b');
  const width = 1080 / 2.625;
  expect(survivingPageOffset(before, ['a', 'b', 'd'], 3 * width, width, false)).toBeCloseTo(
    2 * width
  );
});

test('同数量换项及后续删除按正在看的图片定位，即使列表已上报另一页的位置', () => {
  const before = ['a', 'b', 'x', 'c'];
  const replaced = ['d', 'x', 'c', 'e'];
  expect(
    resolvePreviewPosition(before, replaced, {
      visibleHash: 'x',
      snapHash: null,
      offset: 200,
      width: 100,
      rtl: false,
      moving: false,
    })
  ).toMatchObject({ hash: 'x', offset: 100 });
  expect(
    resolvePreviewPosition(replaced, ['x', 'c', 'e'], {
      visibleHash: 'x',
      snapHash: null,
      offset: 200,
      width: 100,
      rtl: false,
      moving: false,
    })
  ).toMatchObject({ hash: 'x', offset: 0 });
});

test('系统滚动按实际视口更新当前图片，支持前后翻页和 RTL', () => {
  const keys = ['A', 'B', 'C'];
  expect(getScrolledPreviewHash(keys, 400, 400, 1200, 800, false)).toBe('C');
  expect(getScrolledPreviewHash(keys, 400, 400, 1200, 400, false)).toBe('B');
  expect(getScrolledPreviewHash(keys, 400, 400, 1200, 0, true)).toBe('C');
});

test('尚未对齐的列表、宽度变化和旧内容尺寸不会选错图片', () => {
  const keys = ['A', 'B', 'C'];
  expect(getScrolledPreviewHash([], 400, 400, 1200, 0, false)).toBeUndefined();
  expect(getScrolledPreviewHash(keys, 400, 600, 1200, 400, false)).toBeUndefined();
  expect(getScrolledPreviewHash(keys, 400, 400, 800, 400, false)).toBeUndefined();
});

test.each([false, true])('改宽的同时 E 被删，按旧顺序选最近的邻居（rtl=%s）', (rtl) => {
  const before = ['A', 'B', 'C', 'D', 'E', 'F'];
  const position = {
    visibleHash: 'E',
    snapHash: null,
    offset: (rtl ? 1 : 4) * 400,
    width: 800,
    rtl,
    moving: false,
  };
  // 新列表顺序和屏宽都已改变。旧顺序中 D、F 与 E 同距，优先 D。
  expect(resolvePreviewPosition(before, ['F', 'D', 'C', 'B', 'A'], position)).toEqual({
    hash: 'D',
    offset: (rtl ? 3 : 1) * 800,
    destination: null,
  });
  expect(resolvePreviewPosition(before, ['A', 'B', 'C', 'F'], position).hash).toBe('F');
  expect(resolvePreviewPosition(before, ['B', 'C'], position).hash).toBe('C');
});

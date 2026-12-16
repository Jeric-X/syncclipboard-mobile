import {
  scrollThumbnailWindow,
  gridGeometry,
  gridViewportOffset,
  gridTapIndex,
  gridPinchAnchor,
  gridAnchorY,
  smoothPinchSample,
  trackOutsideBand,
} from '@/components/historyGridMotion';

test('小幅来回移动时保持原值，超过容差后连续跟随', () => {
  let previous = 0;
  for (const sample of [0.005, -0.009, 0.008]) {
    previous = trackOutsideBand(previous, sample, 0.01);
    expect(previous).toBe(0);
  }
  expect(trackOutsideBand(previous, 0.021, 0.01)).toBeCloseTo(0.011);
});

test('深处的焦点跨越整列边界时纵向位置和尺寸连续', () => {
  const center = gridGeometry(402, 3, 10000);
  for (const density of [2.99999, 3.00001]) {
    const neighbor = gridGeometry(402, density, 10000);
    expect(neighbor.size).toBeCloseTo(center.size, 2);
    expect(Math.abs(gridAnchorY(neighbor, 8993) - gridAnchorY(center, 8993))).toBeLessThan(5);
  }
});

test('捏合时抵消逐帧反向的抖动，同时跟随持续的移动', () => {
  let position = 0;
  let target = 0;
  for (let i = 0; i < 40; i++) {
    target = trackOutsideBand(target, i % 2 ? -5 : 5, 2);
    position = smoothPinchSample(position, target, 2, 16);
    expect(Math.abs(position)).toBeLessThan(1);
  }
  target = trackOutsideBand(target, 50, 2);
  for (let i = 0; i < 6; i++) {
    position = smoothPinchSample(position, target, 2, 16);
  }
  expect(position).toBeGreaterThan(45);
});

test('相同时间内的缩放响应与采样频率无关', () => {
  const sample = (interval: number) => {
    let scale = 0;
    for (let time = 0; time < 96; time += interval) {
      scale = smoothPinchSample(scale, 0.04, 0.015, interval);
    }
    return scale;
  };
  expect(sample(8)).toBeCloseTo(sample(16), 4);
});

test('同一格宽按实际显示列数选取新焦点，保留手指在图内的高度', () => {
  for (const columns of [3, 4]) {
    const layout = { columns, size: 110, shiftY: 380 };
    const hit = gridPinchAnchor(layout, 143, 677, 80);
    expect(hit.index).toBe(2 * columns + 1);
    expect(hit.start.y).toBe(600);
    expect(hit.yFraction).toBeCloseTo(0.7);
  }
});

test('换列中途重新捏合，从当前行的位置继续，到两端整列时回到标准布局', () => {
  const grid = gridGeometry(400, 3.25, 12);
  const layout = { columns: 3, size: grid.size, shiftY: 10 };
  const hit = gridPinchAnchor(layout, 60, 10 + grid.size * 1.5, 12);
  const start = { ...hit.start, lower: grid.lower, progress: grid.progress };
  expect(gridAnchorY(grid, hit.index, start)).toBeCloseTo(10 + grid.size);
  for (const columns of [3, 4]) {
    const end = gridGeometry(400, columns, 12);
    expect(gridAnchorY(end, hit.index, start)).toBe(gridAnchorY(end, hit.index));
  }
});

test('短网格下方取最近的一列，末行空格比较前一行与末行的距离', () => {
  const layout = { columns: 3, size: 100, shiftY: 0 };
  expect([50, 150, 250].map((x) => gridPinchAnchor(layout, x, 125, 3).index)).toEqual([0, 1, 2]);
  expect(gridPinchAnchor(layout, 250, 112, 4).index).toBe(2);
  expect(gridPinchAnchor(layout, 112, 180, 4).index).toBe(3);
  const empty = gridPinchAnchor(layout, 600, 800, 1);
  expect(empty.index).toBe(0);
  expect(empty.yFraction).toBe(1);
  expect(800 + empty.offsetY).toBe(layout.size);
});

test('吸附期间根据目标滚动位置保持焦点图片的屏幕高度', () => {
  const initial = gridPinchAnchor({ columns: 3, size: 120, shiftY: 0 }, 60, 9 * 120 + 60, 90);
  const final = gridGeometry(360, 4, 90);
  const offset = gridViewportOffset(final, initial, 90, 400, 625, 90);
  expect(offset).toBe(495);
  expect(gridAnchorY(final, 27) - offset).toBe(45);
});

test('点按使用内容坐标，间隙及空白处不激活', () => {
  const layout = { columns: 4, size: 100, shiftY: 150 };
  expect(gridTapIndex(layout, 250, 400, 12)).toBe(10);
  expect(gridTapIndex(layout, 201, 400, 12)).toBe(-1);
  expect(gridTapIndex(layout, 250, 500, 12)).toBe(-1);
});

test('普通滚动时直接使用原生滚动值', () => {
  const grid = gridGeometry(360, 4, 90);
  for (const scrollY of [0, 1, 36, 180, 180.5, 36, 0]) {
    expect(gridViewportOffset(grid, null, 0, 400, scrollY, 90)).toBe(scrollY);
  }
});

test('捏合时实际图片从三列连续过渡到五列，穿过整数列也不把焦点拉到边框', () => {
  const initial = gridGeometry(360, 3, 10000);
  const pivot = 8987;
  const focus = { x: 312, y: 241 };
  const scroll = gridAnchorY(initial, pivot) + 32 - focus.y;
  const anchor = gridPinchAnchor(
    { columns: 3, size: initial.size, shiftY: 0 },
    focus.x,
    scroll + focus.y,
    10000
  );
  expect(anchor.index).toBe(pivot);
  for (const density of [3.4, 3.99, 4, 4.01, 4.6, 5, 4, 3.5]) {
    const grid = gridGeometry(360, density, 10000);
    const offset = gridViewportOffset(grid, anchor, focus.y, 640, scroll, 10000);
    const top = gridAnchorY(grid, pivot, anchor.start) - offset;
    expect(top + anchor.yFraction * grid.size).toBeCloseTo(focus.y);
    expect(grid.lower).toBe(Math.floor(density));
    expect(grid.upper).toBe(Math.ceil(density));
    if (density === 4) {
      // 索引 8987 和 8984 在同一行，三列布局中两张图片位于不同行。
      expect(gridAnchorY(grid, 8984)).toBe(gridAnchorY(grid, pivot));
    }
  }
});

test('短列表在双指上下移动时保留原先的列表边界', () => {
  const grid = gridGeometry(360, 4, 7);
  const hit = gridPinchAnchor({ columns: 4, size: grid.size, shiftY: 0 }, 137, 220, 7);
  expect(gridViewportOffset(grid, hit, 250, 640, 0, 7)).toBe(0);
});

test('深列表收尾时再次捏合，将冻结列表中的手指位置还原到当前布局', () => {
  const count = 1000;
  const physicalOffset = 35200;
  const focus = { x: 60, y: 200 };
  const start = gridPinchAnchor(
    { columns: 3, size: 120, shiftY: 0 },
    focus.x,
    physicalOffset + focus.y,
    count
  );
  const grid = gridGeometry(360, 3.8, count);
  const offset = gridViewportOffset(grid, start, focus.y, 640, physicalOffset, count);
  const shiftY = gridAnchorY(grid, start.index) - Math.floor(start.index / 4) * grid.size;
  const hit = gridPinchAnchor(
    { columns: 4, size: grid.size, shiftY },
    focus.x,
    offset + focus.y,
    count
  );
  hit.start.progress = grid.progress;
  hit.start.lower = grid.lower;
  const nextOffset = gridViewportOffset(grid, hit, focus.y, 640, physicalOffset, count);
  expect(nextOffset).toBeCloseTo(offset);
  const final = gridGeometry(360, 4, count);
  const aligned = gridViewportOffset(final, hit, focus.y, 640, physicalOffset, count);
  expect(gridViewportOffset(final, null, focus.y, 640, aligned, count)).toBe(aligned);
});

test('原生列表等待增高时接着拖动，图片和点按目标跟随新拖动的距离', () => {
  const grid = gridGeometry(360, 3, 1000);
  const pending = { target: 35000, from: 12000 };
  expect(gridViewportOffset(grid, null, 200, 640, 12000, 1000, pending)).toBe(35000);
  const offset = gridViewportOffset(grid, null, 200, 640, 12060, 1000, pending);
  expect(offset).toBe(35060);
  expect(gridViewportOffset(grid, null, 200, 640, 35060, 1000)).toBe(35060);
  const layout = { columns: 3, size: grid.size, shiftY: 0 };
  expect(gridTapIndex(layout, 60, offset + 40, 1000)).toBe(3 * Math.floor(35100 / grid.size));
});

test('沿滚动方向预载两屏，反向保留一屏，按完整行更新', () => {
  const first = scrollThumbnailWindow(3100, 600, 100, 4, 400, 600);
  const next = scrollThumbnailWindow(3300, 600, 100, 4, 400, 600);
  // 每屏六行，每批两行，预载边界向外取整。
  expect(first).toEqual({ start: 4 * 24, end: 4 * 50 });
  const backward = scrollThumbnailWindow(3100, 600, 100, 4, 400, -600);
  expect(backward).toEqual({ start: 4 * 18, end: 4 * 44 });
  expect(scrollThumbnailWindow(3099, 600, 100, 4, 400, 599)).toEqual(first);
  expect(next.end - first.end).toBe(8);
  expect(scrollThumbnailWindow(0, 600, 100, 4, 7, 600)).toEqual({ start: 0, end: 7 });
});

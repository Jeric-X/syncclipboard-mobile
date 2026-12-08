import {
  gridGeometry,
  gridMountWindow,
  gridMountRanges,
  gridLayerBounds,
  leftAlignedGridOrigins,
  gridViewportOffset,
  gridMotionOrigins,
  gridHitShift,
  gridTapIndex,
  layerCoverage,
  gridPosition,
  gridPinchAnchor,
  gridAnchorPosition,
  layerPosition,
  matchingIndex,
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

test('深处的缩略图跨越整列边界时位置和尺寸连续', () => {
  const width = 402;
  const index = 8993;
  const samples = [2.99999, 3, 3.00001, 3.47, 4];
  const positions = samples.map((density) => {
    const layout = gridGeometry(width, density, 10000);
    const point = gridPosition(layout, index);
    return { ...point, size: layout.size };
  });
  for (const neighbor of [positions[0], positions[2]]) {
    expect(neighbor.x).toBeCloseTo(positions[1].x, 1);
    expect(neighbor.size).toBeCloseTo(positions[1].size, 2);
    expect(Math.abs(neighbor.y - positions[1].y)).toBeLessThan(5);
  }
});

test('两个布局在同一个格子交接，手指压住的图片两层重合', () => {
  const pivot = 781;
  for (const density of [2, 2.01, 2.5, 2.99, 3, 3.6, 5.95]) {
    const grid = gridGeometry(402, density, 900);
    const origin = gridPosition(grid, pivot);
    expect(layerPosition(grid, grid.lower, pivot, pivot, origin)).toEqual(origin);
    expect(layerPosition(grid, grid.upper, pivot, pivot, origin)).toEqual(origin);
    for (let index = pivot - 30; index < pivot + 30; index++) {
      const other = matchingIndex(index, grid.lower, grid.upper, pivot, 900);
      if (other >= 0) {
        expect(layerPosition(grid, grid.lower, index, pivot, origin)).toEqual(
          layerPosition(grid, grid.upper, other, pivot, origin)
        );
      }
    }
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

test('吸附尚未结束时，新捏合以新手指位置上的图片为焦点', () => {
  for (const density of [3, 3.2, 3.8, 4]) {
    const grid = gridGeometry(400, density, 80);
    const columns = grid.progress < 0.5 ? grid.lower : grid.upper;
    const origin = { x: 90, y: 380 };
    const point = layerPosition(grid, columns, 19, 12, origin);
    const hit = gridPinchAnchor(
      grid,
      12,
      origin,
      point.x + grid.size * 0.3,
      point.y + grid.size * 0.7,
      80
    );
    expect(hit.index).toBe(19);
    expect(hit.xFraction).toBeCloseTo(0.3);
    expect(hit.yFraction).toBeCloseTo(0.7);
  }
});

test('顶部换行中的图片重新成为焦点时，零滚动偏移下仍留在手指原位', () => {
  const grid = gridGeometry(400, 3.25, 12);
  const point = layerPosition(grid, 3, 3, 0, { x: 0, y: 0 });
  const fingerY = point.y + grid.size / 2;
  const hit = gridPinchAnchor(grid, 0, { x: 0, y: 0 }, grid.size / 2, fingerY, 12);
  const start = gridAnchorPosition(grid, hit.index, hit.start);
  expect(start.y + hit.yFraction * grid.size).toBeCloseTo(fingerY);
  for (const density of [3, 4]) {
    const end = gridGeometry(400, density, 12);
    expect(gridAnchorPosition(end, hit.index, hit.start)).toEqual(gridPosition(end, hit.index));
  }
});

test('捏住只在另一层显示的格子时选中该图，空白处只追踪最近图片的边缘', () => {
  const grid = gridGeometry(400, 3.15, 8);
  const origin = { x: 0, y: 0 };
  const fourth = gridPinchAnchor(grid, 0, origin, 3.1 * grid.size, grid.size / 2, 8);
  expect(fourth.index).toBe(3);
  expect(fourth.xFraction).toBeCloseTo(0.1);
  const empty = gridPinchAnchor(grid, 0, origin, 600, 800, 1);
  expect(empty.index).toBe(0);
  expect([empty.xFraction, empty.yFraction]).toEqual([1, 1]);
  expect(600 + empty.offsetX).toBeCloseTo(grid.size);
  expect(800 + empty.offsetY).toBeCloseTo(grid.size);
});

test('在短网格下方捏合时，以最近一列的图片为锚点', () => {
  const grid = gridGeometry(300, 3, 3);
  const origin = { x: 0, y: 0 };
  expect([50, 150, 250].map((x) => gridPinchAnchor(grid, 0, origin, x, 125, 3).index)).toEqual([
    0, 1, 2,
  ]);
  const partial = gridGeometry(300, 3, 4);
  expect(gridPinchAnchor(partial, 0, origin, 250, 112, 4).index).toBe(2);
});

test('次要布局的格子与主要布局的外沿重合时，优先命中实际格子', () => {
  const grid = gridGeometry(360, 2.25, 3);
  expect(gridPinchAnchor(grid, 0, { x: 0, y: 0 }, 320, 80, 3).index).toBe(2);
});

test('吸附期间点击按最终列数及滚动位置选图', () => {
  const grid = gridGeometry(360, 3, 90);
  const initial = gridPinchAnchor(grid, 0, { x: 0, y: 0 }, 60, 9 * 120 + 60, 90);
  const final = gridGeometry(360, 4, 90);
  const shift = gridHitShift(final, initial, 90, 400, 625, 90);
  // 最终焦点为索引 27 的中心，最终滚动偏移 495；原生滚动值尚在 625。
  expect(shift).toBe(130);
  expect(layerPosition(final, 4, 27, 0, { x: 0, y: shift }).y - 625).toBe(45);
});

test('换位置重新捏合的第一帧，两层所有图片都留在原位，并逐渐靠拢', () => {
  const grid = gridGeometry(360, 3.25, 80);
  const lower = { x: 0, y: 0 },
    upper = { x: 12, y: 4 };
  const hit = gridPinchAnchor(grid, 0, lower, 30, grid.size + 30, 80, upper);
  expect(hit.index).toBe(3);
  for (const remaining of [1, 0.5, 0]) {
    const origin = gridAnchorPosition(grid, hit.index, hit.start);
    const next = gridMotionOrigins(grid, origin, hit.start, remaining);
    for (const [columns, before, after] of [
      [3, lower, next.lower],
      [4, upper, next.upper],
    ] as const) {
      for (const index of [0, 3, 4, 19]) {
        const old = layerPosition(grid, columns, index, 0, before);
        const aligned = layerPosition(grid, columns, index, hit.index, origin);
        const shown = layerPosition(grid, columns, index, hit.index, after);
        expect(shown.x).toBeCloseTo(aligned.x + (old.x - aligned.x) * remaining);
        expect(shown.y).toBeCloseTo(aligned.y + (old.y - aligned.y) * remaining);
      }
    }
  }
});
test('错开的两层按实际覆盖面积淡出末行空格', () => {
  expect(layerCoverage({ x: 50, y: 100 }, 100, 2, 0, { x: 0, y: 0 }, 3)).toBeCloseTo(0.5);
});

test('原生滚动尚未就位时，按最终图片位置点按，间隙及空白处不激活', () => {
  const layout = { columns: 4, size: 100, shiftY: 150 };
  expect(gridTapIndex(layout, 250, 50, 350, 12)).toBe(10);
  expect(gridTapIndex(layout, 201, 50, 350, 12)).toBe(-1);
  expect(gridTapIndex(layout, 250, 150, 350, 12)).toBe(-1);
});

test('普通滚动时原生滚动值一直变化，点击区域的额外偏移始终为零', () => {
  const grid = gridGeometry(360, 4, 90);
  for (const scrollY of [0, 1, 36, 180, 180.5, 36, 0]) {
    expect(gridHitShift(grid, null, 0, 400, scrollY, 90)).toBe(0);
  }
});

test('捏合时实际图片从三列连续过渡到五列，穿过整数列也不把焦点拉到边框', () => {
  const initial = gridGeometry(360, 3, 10000);
  const pivot = 8987;
  const focus = { x: 312, y: 241 };
  const scroll = gridPosition(initial, pivot).y + 32 - focus.y;
  const anchor = gridPinchAnchor(initial, 0, { x: 0, y: 0 }, focus.x, scroll + focus.y, 10000);
  expect(anchor.index).toBe(pivot);
  for (const density of [3.4, 3.99, 4, 4.01, 4.6, 5.01, 4, 3.5]) {
    const grid = gridGeometry(360, density, 10000);
    const origin = {
      x: focus.x,
      y:
        gridAnchorPosition(grid, pivot, anchor.start).y -
        gridViewportOffset(grid, anchor, focus.y, 640, scroll, 10000),
    };
    expect(origin.y + anchor.yFraction * grid.size).toBeCloseTo(focus.y);
    expect(grid.lower).toBe(Math.floor(density));
    expect(grid.upper).toBe(Math.ceil(density));
    if (density === 4) {
      // 索引 8987 和 8984 在同一行，三列布局中两张图片位于不同行。
      expect(layerPosition(grid, 4, 8984, pivot, origin).y).toBe(origin.y);
    }
  }
});

test('短列表在双指上下移动时保留原先的列表边界', () => {
  const grid = gridGeometry(360, 4, 7);
  const hit = gridPinchAnchor(grid, 0, { x: 0, y: 0 }, 137, 220, 7);
  expect(gridViewportOffset(grid, hit, 250, 640, 0, 7)).toBe(0);
});

test('深列表收尾时再次捏合，将冻结列表中的手指位置还原到当前布局', () => {
  const count = 1000;
  const physicalOffset = 35200;
  const focus = { x: 60, y: 200 };
  const startGrid = gridGeometry(360, 3, count);
  const start = gridPinchAnchor(
    startGrid,
    0,
    { x: 0, y: 0 },
    focus.x,
    physicalOffset + focus.y,
    count
  );
  const grid = gridGeometry(360, 3.8, count);
  const origin = gridAnchorPosition(grid, start.index, start.start);
  const offset = gridViewportOffset(grid, start, focus.y, 640, physicalOffset, count);
  const hit = gridPinchAnchor(grid, start.index, origin, focus.x, offset + focus.y, count);
  const nextOffset = gridViewportOffset(grid, hit, focus.y, 640, physicalOffset, count);
  expect(
    gridAnchorPosition(grid, hit.index, hit.start).y - nextOffset + hit.yFraction * grid.size
  ).toBeCloseTo(focus.y + hit.offsetY);
  const final = gridGeometry(360, 4, count);
  const aligned = gridViewportOffset(final, hit, focus.y, 640, physicalOffset, count);
  expect(gridViewportOffset(final, null, focus.y, 640, aligned, count)).toBe(aligned);
});

test('原生列表等待增高时接着拖动，图片跟随新拖动的距离', () => {
  const grid = gridGeometry(360, 3, 1000);
  const pending = { target: 35000, from: 12000 };
  expect(gridViewportOffset(grid, null, 200, 640, 12000, 1000, pending)).toBe(35000);
  expect(gridViewportOffset(grid, null, 200, 640, 12060, 1000, pending)).toBe(35060);
  expect(gridViewportOffset(grid, null, 200, 640, 35060, 1000)).toBe(35060);
  const hit = {
    columns: 3,
    size: grid.size,
    shiftY: gridHitShift(grid, null, 200, 640, 12060, 1000, pending),
  };
  expect(gridTapIndex(hit, 60, 40, 12060, 1000)).toBe(3 * Math.floor(35100 / grid.size));
});

test('一到六列的每个中间布局共用左边缘，只有右侧能出现或退出一列', () => {
  const width = 390;
  for (const pivot of [0, 7, 547, 899]) {
    for (let columns = 1; columns < 6; columns++) {
      for (const fraction of [0, 0.01, 0.5, 0.99, 1, 0.99, 0.5, 0.01, 0]) {
        const grid = gridGeometry(width, columns + fraction, 900);
        const vertical = { lower: { x: 24, y: 310 }, upper: { x: 137, y: 327 } };
        const origins = leftAlignedGridOrigins(grid, pivot, vertical);
        for (const [cols, point, previous] of [
          [grid.lower, origins.lower, vertical.lower],
          [grid.upper, origins.upper, vertical.upper],
        ] as const) {
          expect(point.y).toBe(previous.y);
          const first = pivot - (pivot % cols);
          expect(layerPosition(grid, cols, first, pivot, point).x).toBeCloseTo(0);
          expect(layerPosition(grid, cols, first + cols - 1, pivot, point).x).toBeCloseTo(
            (cols - 1) * grid.size
          );
        }
        if (grid.lower !== grid.upper) {
          expect(grid.lower * grid.size).toBeLessThan(width);
          expect(grid.upper * grid.size).toBeGreaterThan(width);
        }
      }
    }
  }
});

test('连续往返缩放时已挂载的缩略图复用到松手，窗口随焦点远移仍然有界', () => {
  const wide = gridMountWindow(121, 211, 900);
  let mounted = wide;
  for (let cycle = 0; cycle < 60; cycle++) {
    mounted = gridMountWindow(159, 177, 900, mounted, 120);
    expect(mounted).toEqual(wide);
    mounted = gridMountWindow(121, 211, 900, mounted, 120);
    expect(mounted).toEqual(wide);
  }
  expect(gridMountWindow(600, 669, 900, mounted, 120)).toEqual({ start: 600, end: 672 });
  const expanded = gridMountWindow(205, 233, 900, mounted, 120);
  expect(expanded).toEqual({ start: 120, end: 240 });
  expect(gridMountWindow(159, 177, 900, expanded, 0)).toEqual({ start: 144, end: 192 });
  expect(gridMountWindow(0, 9, 9, mounted, 120)).toEqual({ start: 0, end: 9 });
});

test('从六列开始捏合时复用已经预载的窗口，移出后才按当前预算换窗', () => {
  const initial = { start: 504, end: 768, hitStart: 504, hitEnd: 768, overlay: null };
  const requested = { start: 580, end: 691, firstHit: 580, lastHit: 691, capacity: 186 };
  const mounted = gridMountRanges(requested, 1000, initial);
  expect(mounted).toEqual({ ...initial, overlay: { start: 576, end: 696 } });
  expect(gridMountRanges({ ...requested, start: 600, end: 650 }, 1000, mounted)).toBe(mounted);
  const moved = gridMountRanges({ ...requested, start: 755, end: 834 }, 1000, mounted);
  expect(moved).toEqual({
    start: 744,
    end: 840,
    hitStart: 504,
    hitEnd: 768,
    overlay: { start: 744, end: 840 },
  });
  expect(gridMountRanges({ ...requested, capacity: 0 }, 1000, mounted)).toEqual({
    start: 576,
    end: 696,
    hitStart: 576,
    hitEnd: 696,
    overlay: null,
  });
});

test('一层格子只做一次整体变换，缩放和反向时每张图片仍对准原来的焦点', () => {
  const pivot = 8431;
  const first = 8395;
  for (const density of [3, 3.02, 3.7, 4, 4.4, 4.8, 4.01, 3.99, 3]) {
    const grid = gridGeometry(390, density, 9000);
    for (const columns of [grid.lower, grid.upper]) {
      const origin = { x: (pivot % columns) * grid.size, y: 150100.25 };
      const bounds = gridLayerBounds(grid, columns, pivot, origin.y, 9000);
      for (const index of [first, first + 1, pivot, pivot + 67]) {
        const point = layerPosition(grid, columns, index, pivot, origin);
        const row = Math.floor(index / columns);
        expect(((index % columns) / columns) * bounds.width).toBeCloseTo(point.x);
        expect(bounds.y + (row / Math.ceil(9000 / columns)) * bounds.height).toBeCloseTo(point.y);
        expect(bounds.width / columns).toBeCloseTo(grid.size);
      }
    }
  }
});

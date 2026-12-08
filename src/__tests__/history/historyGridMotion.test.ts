import {
  gridGeometry,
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

import {
  gridGeometry,
  gridPosition,
  layerPosition,
  matchingIndex,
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

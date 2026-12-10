import React from 'react';
import { FlashList, type FlashListProps, type FlashListRef } from '@shopify/flash-list';
// @ts-expect-error React Native 的 Jest 依赖提供 renderer，但未附带类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { HistoryRows } from '@/components/HistoryRows';
import { createHistoryItem, type HistoryItem } from '@/types/clipboard';

jest.mock('@shopify/flash-list', () => ({ FlashList: jest.fn() }));

test('可见范围变化仅刷新进出视口的图片，停用自动下载时不监听滚动', () => {
  const items = (['Text', 'Image', 'Image', 'Image'] as const).map((type, i) =>
    createHistoryItem({
      type,
      profileHash: String(i),
      text: String(i),
      timestamp: i,
      hasData: true,
    })
  );
  let first = 0;
  const list = {
    computeVisibleIndices: () => ({ startIndex: first, endIndex: first + 2 }),
    getLayout: (i: number) => ({ y: i * 100, height: 100, isHeightMeasured: true }),
    getAbsoluteLastScrollOffset: () => first * 100,
    getFirstItemOffset: () => 0,
    getWindowSize: () => ({ height: 300 }),
  } as FlashListRef<HistoryItem>;
  let props!: FlashListProps<HistoryItem>;
  const draw = jest.fn(() => null);
  function FakeList(
    next: FlashListProps<HistoryItem> & { ref: React.Ref<FlashListRef<HistoryItem>> }
  ) {
    props = next;
    React.useImperativeHandle(next.ref, () => list);
    return (
      <>
        {items.map((item, index) => (
          <React.Fragment key={item.profileHash}>
            {next.renderItem?.({ item, index, target: 'Cell', extraData: undefined })}
          </React.Fragment>
        ))}
      </>
    );
  }
  const mockList = jest.mocked(FlashList);
  (mockList as unknown as jest.Mock).mockImplementation(FakeList);
  const page = (trackVisibleImages: boolean) => (
    <HistoryRows data={items} trackVisibleImages={trackVisibleImages} renderItem={draw} />
  );
  let root: ReturnType<typeof TestRenderer.create>;
  try {
    act(() => {
      root = TestRenderer.create(page(false));
    });
    expect(props.onScroll).toBeUndefined();
    act(() => {
      root.update(page(true));
    });
    act(() => {
      props.onLoad?.({ elapsedTimeInMs: 1 });
    });
    draw.mockClear();
    mockList.mockClear();
    first = 1;
    act(() => {
      props.onScroll?.({} as never);
    });
    expect(mockList).not.toHaveBeenCalled();
    expect(draw.mock.calls).toEqual([[{ item: items[3], visible: true }]]);
    draw.mockClear();
    act(() => {
      props.onScroll?.({} as never);
    });
    expect(draw).not.toHaveBeenCalled();
    first = 0;
    act(() => {
      props.onScroll?.({} as never);
    });
    expect(mockList).not.toHaveBeenCalled();
    expect(draw.mock.calls).toEqual([[{ item: items[3], visible: false }]]);
  } finally {
    act(() => root?.unmount());
  }
});

import React from 'react';
// @ts-expect-error react-test-renderer 未提供类型声明
import TestRenderer, { act } from 'react-test-renderer';
import { Image } from 'react-native';
import { Image as ExpoImage } from 'expo-image';
import { GridCell, GridThumbnailFrame } from '@/components/HistoryImageGrid';
import { HistoryImage, HistoryThumbnailFrame } from '@/components/HistoryImageTile';
import type { HistoryItem } from '@/types/clipboard';

jest.mock('react-native-worklets', () => ({}));
jest.mock('react-native-gesture-handler', () => ({
  createNativeWrapper: (component: unknown) => component,
}));
jest.mock('@/hooks/useHistoryDisplaySettings', () => ({
  MIN_GRID_COLUMNS: 1,
  MAX_GRID_COLUMNS: 6,
}));
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: {
    View: 'AnimatedThumbnail',
    createAnimatedComponent: (component: unknown) => component,
  },
  useSharedValue: (initial: number) =>
    jest.requireActual('react').useRef({ value: initial }).current,
  useAnimatedStyle: (read: () => unknown) => read(),
  useAnimatedReaction: (read: () => number, apply: (value: number) => void) => apply(read()),
}));

jest.mock('expo-file-system', () => ({}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Icon' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));

const item = { fileUri: 'file:///history/item', dataName: 'motion.GIF' } as HistoryItem;

test.each(['motion.GIF', 'image.png', undefined])(
  '缩略图 %s 在网格中使用稳定的绘制区域，预览仍使用原图',
  (dataName) => {
    const record = { ...item, dataName };
    const renderFrame = jest.fn((children: React.ReactNode) => <>{children}</>);
    let view: ReturnType<typeof TestRenderer.create>;
    act(() => {
      view = TestRenderer.create(
        <HistoryThumbnailFrame.Provider value={renderFrame}>
          <HistoryImage item={record} />
        </HistoryThumbnailFrame.Provider>
      );
    });
    expect(renderFrame).toHaveBeenCalled();
    const thumbnail = view.root.findByType(ExpoImage);
    expect(thumbnail.props).toMatchObject({
      source: { uri: item.fileUri },
      autoplay: true,
      cachePolicy: 'memory',
      enforceEarlyResizing: true,
      contentFit: 'cover',
    });
    act(() => {
      view.update(<HistoryImage item={item} fullSize />);
    });
    expect(view.root.findByType(Image).props.resizeMode).toBe('contain');
    act(() => view.unmount());
  }
);

test('捏合期间保持原有图片的解码尺寸，新挂载的图片从当前格宽开始解码', () => {
  const live = { value: 300 };
  const settled = { value: 300 };
  const frame = (key: string) => (
    <GridThumbnailFrame key={key} liveSide={live} settledSide={settled}>
      {null}
    </GridThumbnailFrame>
  );
  let view: ReturnType<typeof TestRenderer.create>;
  act(() => {
    view = TestRenderer.create(frame('first'));
  });
  const style = () => view.root.findByType('AnimatedThumbnail').props.style;
  expect(style()).toEqual({ width: 300, height: 300, transform: [{ scale: 1 }] });
  settled.value = 0;
  for (const size of [150, 60]) {
    live.value = size;
    act(() => view.update(frame('first')));
    expect(style()).toEqual({ width: 300, height: 300, transform: [{ scale: size / 300 }] });
  }
  act(() => view.update(frame('next')));
  expect(style()).toEqual({ width: 60, height: 60, transform: [{ scale: 1 }] });
  live.value = settled.value = 80;
  act(() => view.update(frame('next')));
  expect(style()).toEqual({ width: 80, height: 80, transform: [{ scale: 1 }] });
  act(() => view.unmount());
});

test('滚动窗口移动时只渲染新进入窗口的图片', () => {
  const records = ['first', 'second', 'third'].map((profileHash) => ({ ...item, profileHash }));
  const renderItem = jest.fn(() => null);
  const layout = {
    value: {
      grid: { lower: 3, upper: 3, size: 100, progress: 0 },
      origins: { lower: { x: 0, y: 0 }, upper: { x: 0, y: 0 } },
      baseColumns: 3,
      pivot: 0,
      count: 3,
    },
  } as React.ComponentProps<typeof GridCell>['layout'];
  const window = (start: number) => (
    <>
      {records.slice(start, start + 2).map((record, i) => (
        <GridCell
          key={record.profileHash}
          layout={layout}
          index={start + i}
          item={record}
          renderItem={renderItem}
        />
      ))}
    </>
  );
  let view: ReturnType<typeof TestRenderer.create>;
  act(() => {
    view = TestRenderer.create(window(0));
  });
  renderItem.mockClear();
  act(() => view.update(window(1)));
  expect(renderItem.mock.calls).toEqual([[{ item: records[2], transitionOnly: true }]]);
  act(() => view.unmount());
});

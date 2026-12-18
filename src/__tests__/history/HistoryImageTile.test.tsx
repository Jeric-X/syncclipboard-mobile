import { act, fireEvent, render } from '@testing-library/react-native';
import type { TestInstance } from 'test-renderer';
import { hostNode, hostNodes } from '../helpers/renderer';
import React from 'react';
import { Image, Platform, StyleSheet } from 'react-native';
import 'react-native-gesture-handler/jestSetup';
import {
  GestureStateManager,
  State,
  type GestureTouchEvent,
  type PanGesture,
} from 'react-native-gesture-handler';
import { createGestureController } from 'react-native-gesture-handler/jest-utils';
import {
  scrollTo,
  useAnimatedReaction,
  useAnimatedStyle,
  withTiming,
} from 'react-native-reanimated';
import * as worklets from 'react-native-worklets';
import { GridThumbnails } from '@/components/historyGridThumbnails';
import { AlbumThumbnail, AlbumDisplay, HistoryImage } from '@/components/HistoryImageTile';
import { HistoryCategoryPager } from '@/components/HistoryCategoryPager';
import type { HistoryItem } from '@/types/clipboard';

// React 19 的 ref 由组件接收。每个挂载的图片实例只分配一次播放控制器。
const mockImageHandle = jest.fn<ReturnType<typeof mockAnimation>, [string]>(mockAnimation);
function MockImage({
  ref,
  ...props
}: {
  ref: React.Ref<ReturnType<typeof mockAnimation>>;
  source: { uri: string };
}) {
  const [handle] = React.useState(() => mockImageHandle(props.source.uri));
  React.useImperativeHandle(ref, () => handle, [handle]);
  return React.createElement('ExpoImage', props);
}
function mockReference(uri: string) {
  return { uri, release: jest.fn() };
}
const mockLoad = jest.fn(
  async (
    uri: string,
    _options: { maxWidth: number; maxHeight: number; gifPlaybackFileLimit: number }
  ) => mockReference(uri)
);
jest.mock('expo-image', () => ({
  Image: Object.assign(
    (props: React.ComponentProps<typeof MockImage>) => <MockImage {...props} />,
    {
      loadAsync: (...args: Parameters<typeof mockLoad>) => mockLoad(...args),
    }
  ),
}));
const mockScrollTo = jest.fn();
function MockGridScroll({ ref, ...props }: { ref: React.Ref<{ scrollTo: typeof mockScrollTo }> }) {
  React.useImperativeHandle(ref, () => ({ scrollTo: mockScrollTo }), []);
  return React.createElement('NativeGridScroll', props);
}
beforeEach(() => {
  mockLoad.mockClear();
  jest.spyOn(Image, 'getSize').mockImplementation(async () => ({ width: 2400, height: 2400 }));
  mockImageHandle.mockReset().mockImplementation(mockAnimation);
  mockScrollTo.mockClear();
  jest.mocked(GestureStateManager.activate).mockClear();
  jest.mocked(GestureStateManager.fail).mockClear();
  jest.mocked(GestureStateManager.deactivate).mockClear();
});
jest.mock('react-native-worklets', () => ({
  __esModule: true,
  scheduleOnUI: (callback: (...args: unknown[]) => void, ...args: unknown[]) => callback(...args),
  scheduleOnRN: (callback: (...args: unknown[]) => void, ...args: unknown[]) => callback(...args),
}));
jest.mock('react-native-gesture-handler', () => {
  const actual = jest.requireActual('react-native-gesture-handler');
  return {
    State: actual.State,
    usePanGesture: actual.usePanGesture,
    useNativeGesture: actual.useNativeGesture,
    useExclusiveGestures: actual.useExclusiveGestures,
    GestureDetector: 'GestureDetector',
    InterceptingGestureDetector: 'InterceptingGestureDetector',
    VirtualGestureDetector: 'VirtualGestureDetector',
    GestureStateManager: { activate: jest.fn(), fail: jest.fn(), deactivate: jest.fn() },
  };
});
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: {
    View: 'AnimatedThumbnail',
    Text: 'Text',
    ScrollView: (props: React.ComponentProps<typeof MockGridScroll>) => (
      <MockGridScroll {...props} />
    ),
    createAnimatedComponent: (component: unknown) =>
      component === jest.requireActual('react-native').RefreshControl
        ? 'RefreshControl'
        : component,
  },
  isSharedValue: () => false,
  useComposedEventHandler: jest.fn(),
  useAnimatedScrollHandler: (handler: { onScroll: unknown }) => handler.onScroll,
  Easing: { out: (easing: unknown) => easing, cubic: jest.fn(), quad: jest.fn() },
  useAnimatedProps: (
    read: () => { contentOffset?: unknown; scrollEnabled?: boolean; enabled?: boolean }
  ) => ({
    get scrollEnabled() {
      return read().scrollEnabled;
    },
    get enabled() {
      return read().enabled;
    },
    get contentOffset() {
      return read().contentOffset;
    },
  }),
  useSharedValue: (initial: number) =>
    jest.requireActual('react').useRef({ value: initial }).current,
  ReduceMotion: { Never: 'never' },
  useAnimatedRef: () => jest.requireActual('react').useRef(null),
  scrollTo: jest.fn(),
  cancelAnimation: jest.fn(),
  withTiming: jest.fn((value: number) => value),
  withDelay: (_delay: number, value: number) => value,
  useDerivedValue: (read: () => unknown) => ({
    get value() {
      return read();
    },
  }),
  interpolateColor: jest.fn(() => 'gray'),
  useScrollOffset: () => ({ value: 0 }),
  useAnimatedStyle: jest.fn((read: () => unknown) => read()),
  useAnimatedReaction: jest.fn(),
}));

jest.mock('react-native-screens/experimental', () => ({ SafeAreaView: 'NativeSafeArea' }));
const mockFileSize = jest.fn((_uri: string) => 1024);
jest.mock('expo-file-system', () => ({
  File: class {
    size: number;
    constructor(uri: string) {
      this.size = mockFileSize(uri);
    }
  },
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Icon' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: { colors: { imagePlaceholder: 'placeholder' } } }),
}));

const item = {
  profileHash: 'test-item',
  fileUri: 'file:///history/item',
  dataName: 'motion.GIF',
} as HistoryItem;

function album(count = 1) {
  const thumbnails = new GridThumbnails();
  const data = gridData(count);
  const show = (play = true, firstVisible = 0) => (
    <>
      {data.map(({ fileUri }, i) => (
        <AlbumDisplay.Provider key={fileUri} value={{ thumbnails, visible: i >= firstVisible }}>
          <AlbumThumbnail uri={fileUri} play={play} onError={jest.fn()} />
        </AlbumDisplay.Provider>
      ))}
    </>
  );
  const mount = async () => {
    const view = await render(show());
    await act(async () => {
      for (const frame of hostNodes(view, 'View')) {
        frame.props.onLayout?.({ nativeEvent: { layout: { width: 100 } } });
      }
    });
    return view;
  };
  return { mount, show, thumbnails, data };
}

test('缩略图使用缓存的解码引用，预览仍使用原图', async () => {
  const { mount, thumbnails } = album();
  const view = await mount();
  const thumbnail = hostNode(view, 'ExpoImage');
  expect(thumbnail.props.source).toBe(thumbnails.get('file:///0'));
  expect(thumbnail.props).toMatchObject({
    allowDownscaling: false,
    autoplay: false,
    contentFit: 'cover',
  });
  await view.rerender(<HistoryImage item={item} />);
  expect(hostNode(view, 'Image').props.resizeMode).toBe('contain');
  await view.unmount();
});

function mockAnimation() {
  return {
    startAnimating: jest.fn().mockResolvedValue(undefined),
    stopAnimating: jest.fn().mockResolvedValue(undefined),
  };
}

function gridData(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    ...item,
    profileHash: String(i),
    fileUri: 'file:///' + i,
  }));
}

test('快速滚动清除过期排队项，屏外图完成不会通知其他格子', async () => {
  const thumbnails = new GridThumbnails();
  const data = gridData(60);
  const notify = jest.fn();
  thumbnails.subscribe(data[55].fileUri, notify);
  data.slice(0, 50).forEach((image) => thumbnails.ensure(image.fileUri, 100));
  data.slice(0, 50).forEach(({ fileUri }) => thumbnails.subscribe(fileUri, notify)());
  thumbnails.ensure(data[55].fileUri, 100);
  thumbnails.ensure(data[56].fileUri, 100);
  await act(async () => {});
  expect(mockLoad.mock.calls.map(([uri]) => uri)).toEqual(['file:///55', 'file:///56']);
  expect(notify).toHaveBeenCalledTimes(1);
});

test.each([
  [1080, 10800, 3600],
  [10800, 1080, 3600],
  [1080, 21600, 4096],
])(
  '360 像素的格子按 10:1 保留长图清晰度，%i × %i 仍受长边上限约束',
  async (width, height, edge) => {
    const thumbnails = new GridThumbnails();
    jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width, height }));
    thumbnails.ensure('file:///screenshot', 360);
    await act(async () => {});
    expect(mockLoad).toHaveBeenCalledWith('file:///screenshot', {
      maxWidth: edge,
      maxHeight: edge,
      gifPlaybackFileLimit: 30 * 1024 * 1024,
    });
  }
);

test('屏外长图分摊预载预算，进屏先用原引用再提升清晰度，小图不重复解码', async () => {
  const pool = new GridThumbnails();
  const data = gridData(108);
  const uri = data[1].fileUri!;
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width: 1080, height: 10800 }));
  data.forEach(({ fileUri }) => pool.subscribe(fileUri, jest.fn()));
  pool.preload(uri, 348);
  await act(async () => {});
  const original = pool.get(uri);
  expect(mockLoad).toHaveBeenCalledWith(uri, {
    maxWidth: 1144,
    maxHeight: 1144,
    gifPlaybackFileLimit: 30 * 1024 * 1024,
  });
  pool.ensure(uri, 348);
  expect(pool.get(uri)).toBe(original);
  await act(async () => {});
  expect(mockLoad).toHaveBeenCalledWith(uri, {
    maxWidth: 3480,
    maxHeight: 3480,
    gifPlaybackFileLimit: 30 * 1024 * 1024,
  });
  expect(pool.get(uri)).not.toBe(original);
  await act(async () => {});
  expect(mockLoad).toHaveBeenCalledTimes(2);
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width: 64, height: 64 }));
  let resolve!: (value: ReturnType<typeof mockReference>) => void;
  mockLoad.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  pool.preload('file:///small', 360);
  await act(async () => {});
  pool.ensure('file:///small', 360);
  await act(async () => resolve(mockReference('file:///small')));
  pool.ensure('file:///small', 480);
  await act(async () => {});
  expect(mockLoad).toHaveBeenCalledTimes(3);
});

test('预载窗口尚未确定时仍按 8 MiB 预载，进屏后才使用更大的单图预算', async () => {
  const pool = new GridThumbnails();
  const uri = 'file:///square';
  pool.preload(uri, 2048);
  await act(async () => {});
  expect(mockLoad).toHaveBeenLastCalledWith(uri, {
    maxWidth: 1448,
    maxHeight: 1448,
    gifPlaybackFileLimit: 30 * 1024 * 1024,
  });
  pool.ensure(uri, 2048);
  await act(async () => {});
  expect(mockLoad).toHaveBeenLastCalledWith(uri, {
    maxWidth: 2048,
    maxHeight: 2048,
    gifPlaybackFileLimit: 30 * 1024 * 1024,
  });
});

test.each([
  [1080, 2400, 1080, 2400],
  [1080, 30000, 1080, 4096],
  [4096, 4096, 2048, 2048],
  [4096, 4096, 4096, 3620],
])(
  '单列 %i × %i 图片按 %i 像素格宽解码，长边受 4096 像素和 50 MiB 位图预算限制',
  async (width, height, pixels, edge) => {
    const thumbnails = new GridThumbnails();
    jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width, height }));
    thumbnails.ensure('file:///image', pixels);
    await act(async () => {});
    expect(mockLoad).toHaveBeenCalledWith('file:///image', {
      maxWidth: edge,
      maxHeight: edge,
      gifPlaybackFileLimit: 30 * 1024 * 1024,
    });
  }
);

test('长图按短边取解码尺寸，替换分辨率时保留旧图并丢弃过期请求', async () => {
  const data = gridData(1);
  const thumbnails = new GridThumbnails();
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width: 500, height: 3000 }));
  thumbnails.ensure(data[0].fileUri, 100);
  await act(async () => {});
  expect(mockLoad).toHaveBeenCalledWith('file:///0', {
    maxWidth: 600,
    maxHeight: 600,
    gifPlaybackFileLimit: 30 * 1024 * 1024,
  });
  const original = thumbnails.get('file:///0');
  let resolve!: (ref: ReturnType<typeof mockReference>) => void;
  mockLoad.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  thumbnails.ensure(data[0].fileUri, 200);
  await act(async () => {});
  expect(thumbnails.get('file:///0')).toBe(original);
  thumbnails.ensure(data[0].fileUri, 300);
  await act(async () => {});
  const final = thumbnails.get('file:///0');
  expect(final).not.toBe(original);
  const stale = mockReference('stale');
  await act(async () => resolve(stale));
  expect(stale.release).toHaveBeenCalled();
  expect(thumbnails.get('file:///0')).toBe(final);
});

test('升级清晰度失败仍保留旧图，刷新后重试同一目标尺寸', async () => {
  const thumbnails = new GridThumbnails();
  const uri = 'file:///image';
  thumbnails.ensure(uri, 120);
  await act(async () => {});
  const original = thumbnails.get(uri);
  mockLoad.mockRejectedValueOnce(new Error('decode'));
  thumbnails.ensure(uri, 240);
  await act(async () => {});
  thumbnails.retryFailures();
  thumbnails.ensure(uri, 240);
  expect(thumbnails.get(uri)).toBe(original);
  await act(async () => {});
  expect(thumbnails.get(uri)).not.toBe(original);
  expect(mockLoad).toHaveBeenCalledTimes(3);
});

test('损坏图片在预载和可见区域之间移动时等到数据刷新才重试', async () => {
  const pool = new GridThumbnails();
  const data = gridData(108);
  const uri = data[0].fileUri!;
  mockLoad.mockRejectedValueOnce(new Error('corrupt'));
  pool.preload(uri, 360);
  await act(async () => {});
  pool.ensure(uri, 360);
  await act(async () => {});
  expect(mockLoad).toHaveBeenCalledTimes(1);
  pool.retryFailures();
  pool.ensure(uri, 360);
  await act(async () => {});
  expect(mockLoad).toHaveBeenCalledTimes(2);
});

test.each(['image/png', 'image/webp'])('识别 %s 的动图并释放原生引用', async (mediaType) => {
  const pool = new GridThumbnails();
  const uri = 'file:///motion';
  const ref = { ...mockReference(uri), mediaType, isAnimated: true };
  mockLoad.mockResolvedValueOnce(ref);
  pool.ensure(uri, 360);
  await act(async () => {});
  expect(ref.release).toHaveBeenCalledTimes(1);
  expect(pool.get(uri)).toMatchObject({ animation: { uri, width: 360 } });
});

function mockGifPoster(uri: string) {
  return { ...mockReference(uri), mediaType: 'image/gif', isAnimated: false };
}

test.each(['ios', 'android'] as const)(
  '%s 的 GIF 文件超过 30 MiB 一个字节时只保留首帧，不创建播放器',
  async (os) => {
    const platform = jest.replaceProperty(Platform, 'OS', os);
    try {
      const { mount } = album();
      const poster = mockGifPoster('file:///0');
      mockLoad.mockResolvedValueOnce(poster);
      mockFileSize.mockReturnValueOnce(30 * 1024 * 1024 + 1);
      const view = await mount();
      expect(mockLoad).toHaveBeenCalledWith(
        poster.uri,
        expect.objectContaining({ gifPlaybackFileLimit: 30 * 1024 * 1024 })
      );
      expect(hostNodes(view, 'ExpoImage')).toHaveLength(1);
      expect(hostNode(view, 'ExpoImage').props.source).toBe(poster);
      expect(poster.release).not.toHaveBeenCalled();
      await view.unmount();
    } finally {
      platform.restore();
    }
  }
);

test('超预算 GIF 在预载与可见之间切换时复用相同采样的首帧', async () => {
  const pool = new GridThumbnails();
  const poster = mockGifPoster('file:///large.gif');
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width: 480, height: 662 }));
  mockLoad.mockResolvedValueOnce(poster);
  mockFileSize.mockReturnValueOnce(30 * 1024 * 1024 + 1);
  pool.preload(poster.uri, 480);
  await act(async () => {});
  pool.ensure(poster.uri, 480);
  await act(async () => {});
  expect(mockLoad).toHaveBeenCalledTimes(1);
  expect(pool.get(poster.uri)).toBe(poster);
});

test('GIF 文件很小但原始画布和解码缓冲区超过单张 100 MiB 时不播放', async () => {
  const pool = new GridThumbnails();
  const poster = mockGifPoster('file:///no-extension');
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width: 2800, height: 4000 }));
  mockLoad.mockResolvedValueOnce(poster);
  pool.ensure(poster.uri, 2800);
  await act(async () => {});
  const first = pool.get(poster.uri);
  expect(first).toBe(poster);
  if (!first || 'animation' in first) {
    throw new Error('expected poster');
  }
  expect(pool.gifs.get(first)).toBeUndefined();
});

test('包含大量局部调色板的 GIF 也要计入帧元数据', async () => {
  const { mount } = album();
  const poster = { ...mockGifPoster('file:///0'), gifMetadataBytes: 97 * 1024 * 1024 };
  mockLoad.mockResolvedValueOnce(poster);
  const view = await mount();
  expect(hostNode(view, 'ExpoImage').props.source).toBe(poster);
  await view.unmount();
});

test.each([16.7, 30])('Android 通过只读文件映射播放 %f MiB GIF，压缩文件只计一次', async (mib) => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    const { mount } = album();
    jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width: 480, height: 662 }));
    const poster = mockGifPoster('file:///0');
    mockLoad.mockResolvedValueOnce(poster);
    mockFileSize.mockReturnValueOnce(Math.ceil(mib * 1024 * 1024));
    const view = await mount();
    const player = hostNodes(view, 'ExpoImage')[1];
    expect(player.props.source).toMatchObject({ uri: poster.uri, gridGif: true });
    await view.unmount();
  } finally {
    platform.restore();
  }
});

test('GIF 数据不完整时保留首帧，刷新后重新探测帧元数据', async () => {
  const { mount, thumbnails } = album();
  const poster = { ...mockGifPoster('file:///0'), gifMetadataBytes: -1 };
  mockLoad.mockResolvedValueOnce(poster);
  const view = await mount();
  expect(hostNode(view, 'ExpoImage').props.source).toBe(poster);
  mockLoad.mockResolvedValueOnce(mockGifPoster(poster.uri));
  await act(async () => thumbnails.retryFailures());
  expect(mockLoad.mock.lastCall?.[1]).not.toHaveProperty('reuseGifMetadata');
  expect(hostNodes(view, 'ExpoImage')[1].props.autoplay).toBe(true);
  await view.unmount();
});

test('GIF 原始尺寸读取失败时显示首帧，刷新后重试再播放', async () => {
  const { mount, thumbnails } = album();
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => {
    throw new Error('no dimensions');
  });
  const poster = mockGifPoster('file:///0');
  mockLoad.mockResolvedValueOnce(poster);
  const view = await mount();
  expect(hostNode(view, 'ExpoImage').props.source).toBe(poster);
  mockLoad.mockResolvedValueOnce(mockGifPoster(poster.uri));
  await act(async () => thumbnails.retryFailures());
  expect(hostNodes(view, 'ExpoImage')[1].props.autoplay).toBe(true);
  await view.unmount();
});

test('Android 从预载进入可见区域时，首帧边长相同也要更新 GIF 采样', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    const pool = new GridThumbnails();
    const uri = 'file:///square.gif';
    jest
      .spyOn(Image, 'getSize')
      .mockImplementationOnce(async () => ({ width: 1500, height: 1500 }));
    const loadGif = async (limit?: number) => {
      mockLoad.mockResolvedValueOnce(mockGifPoster(uri));
      pool.ensure(uri, 1024, limit);
      await act(async () => {});
      const ref = pool.get(uri);
      if (!ref || 'animation' in ref) {
        throw new Error('expected poster');
      }
      return pool.gifs.get(ref)?.source.width;
    };
    expect(await loadGif(1024 ** 2)).toBe(750);
    expect(await loadGif()).toBe(1500);
  } finally {
    platform.restore();
  }
});

test('Android 换列后重用同一采样级别的 GIF 播放请求', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    const pool = new GridThumbnails();
    const uri = 'file:///large.gif';
    jest
      .spyOn(Image, 'getSize')
      .mockImplementationOnce(async () => ({ width: 4096, height: 4096 }));
    const loadGif = async (pixels: number) => {
      mockLoad.mockResolvedValueOnce(mockGifPoster(uri));
      pool.ensure(uri, pixels);
      await act(async () => {});
      const ref = pool.get(uri);
      if (!ref || 'animation' in ref) {
        throw new Error('expected poster');
      }
      return pool.gifs.get(ref);
    };
    const first = await loadGif(360);
    expect(first?.source.width).toBe(512);
    expect(await loadGif(390)).toBe(first);
    expect(mockLoad).toHaveBeenLastCalledWith(
      uri,
      expect.objectContaining({ reuseGifMetadata: true })
    );
  } finally {
    platform.restore();
  }
});

test('换列解码期间旧 GIF 播放失败时保留新首帧，刷新后重新申请播放', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    const pool = new GridThumbnails();
    const uri = 'file:///failure.gif';
    mockLoad.mockResolvedValueOnce(mockGifPoster(uri));
    pool.ensure(uri, 360);
    await act(async () => {});
    const first = pool.get(uri);
    const gif = first && !('animation' in first) && pool.gifs.get(first);
    if (!gif) {
      throw new Error('expected player');
    }
    mockLoad.mockImplementationOnce(async () => {
      pool.markGifFailed(gif);
      return mockGifPoster(uri);
    });
    pool.ensure(uri, 390);
    await act(async () => {});
    expect(pool.get(uri)).not.toBe(first);
    pool.retryFailures();
    mockLoad.mockResolvedValueOnce(mockGifPoster(uri));
    pool.ensure(uri, 390);
    await act(async () => {});
    const next = pool.get(uri);
    const player = next && !('animation' in next) && pool.gifs.get(next);
    expect(player).toBeTruthy();
    expect(player).not.toBe(gif);
  } finally {
    platform.restore();
  }
});

test('网格共享 200 MiB GIF 预算，离屏或播放失败后让出额度，后台仅保留首帧', async () => {
  const { data, mount, show } = album(9);
  const platform = jest.replaceProperty(Platform, 'OS', 'ios');
  try {
    for (const item of data) {
      mockLoad.mockResolvedValueOnce(mockGifPoster(item.fileUri!));
      mockFileSize.mockReturnValueOnce(30 * 1024 * 1024);
    }
    const view = await mount();
    const players = () => hostNodes(view, 'ExpoImage').filter((node) => node.props.autoplay);
    expect(players()).toHaveLength(5);
    const first = players()[0];
    await act(() => first.props.onError());
    expect(players()).toHaveLength(5);
    expect(players()).not.toContain(first);
    await view.rerender(show(true, 3));
    expect(players()).toHaveLength(5);
    for (const player of players()) {
      expect(Number(player.props.source.uri.slice(8))).toBeGreaterThanOrEqual(3);
    }
    await view.rerender(show(false));
    expect(players()).toHaveLength(0);
    await view.rerender(show());
    expect(players()).toHaveLength(5);
    await view.unmount();
  } finally {
    platform.restore();
  }
});

test.each([
  { platform: 'Android', mediaType: undefined, preload: 800, visible: 3200 },
  { platform: 'iOS', mediaType: 'image/gif', preload: 1448, visible: 2048 },
])(
  '$platform 动图播放器进屏后才从预载预算升级到可见预算',
  async ({ mediaType, preload, visible }) => {
    const pool = new GridThumbnails();
    const uri = 'file:///large.gif';
    jest
      .spyOn(Image, 'getSize')
      .mockImplementationOnce(async () => ({ width: 3200, height: 3200 }));
    const animated = { ...mockReference(uri), mediaType, isAnimated: true };
    mockLoad.mockResolvedValueOnce(animated);
    pool.preload(uri, 2048);
    await act(async () => {});
    expect(pool.get(uri)).toMatchObject({ animation: { width: preload, height: preload } });
    pool.ensure(uri, 2048);
    expect(pool.get(uri)).toMatchObject({ animation: { width: visible, height: visible } });
    pool.preload(uri, 2048);
    expect(pool.get(uri)).toMatchObject({ animation: { width: preload, height: preload } });
    expect(mockLoad).toHaveBeenCalledTimes(1);
  }
);

test('动图首次加载和放大都按二次幂采样限制单帧大小', async () => {
  const pool = new GridThumbnails();
  const uri = 'file:///large.gif';
  const animated = { ...mockReference(uri), isAnimated: true };
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width: 4096, height: 4096 }));
  mockLoad.mockResolvedValueOnce(animated);
  pool.ensure(uri, 4096);
  await act(async () => {});
  expect(pool.get(uri)).toMatchObject({ animation: { width: 2048, height: 2048 } });
  pool.ensure(uri, 360);
  const current = pool.get(uri);
  expect(current).toMatchObject({ animation: { width: 512, height: 512 } });
  pool.ensure(uri, 390);
  expect(pool.get(uri)).toBe(current);
  pool.ensure(uri, 4096);
  expect(pool.get(uri)).toMatchObject({ animation: { width: 2048, height: 2048 } });
});

test('尺寸探测失败时，播放器不会放大超过原生探测得到的首帧', async () => {
  const pool = new GridThumbnails();
  const uri = 'file:///unknown.gif';
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => {
    throw new Error('missing metadata');
  });
  const animated = { ...mockReference(uri), isAnimated: true, width: 1000, height: 1000 };
  mockLoad.mockResolvedValueOnce(animated);
  pool.ensure(uri, 1080);
  await act(async () => {});
  const current = pool.get(uri);
  expect(current).toMatchObject({ animation: { width: 1000, height: 1000 } });
  pool.ensure(uri, 2000);
  expect(pool.get(uri)).toBe(current);
});

test('Android 同一缩略图离屏、遮挡和重新显示时暂停与恢复动图', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    const animation = { ...mockReference('file:///0'), isAnimated: true };
    mockLoad.mockResolvedValueOnce(animation);
    const { mount, show } = album();
    const view = await mount();
    const handle = mockImageHandle.mock.results[0].value;
    await act(() => hostNode(view, 'ExpoImage').props.onDisplay());
    expect(handle.startAnimating).toHaveBeenCalledTimes(1);
    await view.rerender(show(true, 1));
    expect(handle.stopAnimating).toHaveBeenCalledTimes(1);
    await view.rerender(show());
    expect(handle.startAnimating).toHaveBeenCalledTimes(2);
    await view.rerender(show(false));
    expect(handle.stopAnimating).toHaveBeenCalledTimes(2);
    await view.unmount();
  } finally {
    platform.restore();
  }
});

type Point = Partial<GestureTouchEvent['allTouches'][number]>;
function touches(gesture: PanGesture) {
  const event = (allTouches: Point[], changedTouches: Point[], state: State = State.BEGAN) =>
    ({
      handlerTag: gesture.handlerTag,
      allTouches,
      changedTouches,
      state,
      numberOfTouches: allTouches.length,
    }) as GestureTouchEvent;
  const { config } = gesture;
  return {
    down: (points: Point[]) => config.onTouchesDown!(event(points, points.slice(-1))),
    move: (points: Point[], state: State = State.BEGAN) =>
      config.onTouchesMove!(event(points, points, state)),
    up: (points: Point[], lifted: Point[]) => config.onTouchesUp!(event(points, lifted)),
    cancel: (points: Point[]) => config.onTouchesCancel!(event(points, points)),
  };
}

function animatedTranslate(node: TestInstance) {
  const style = node.props.style[node.props.style.length - 1];
  const hook = jest.mocked(useAnimatedStyle);
  const call = hook.mock.results.findIndex((result) => result.value === style);
  return () =>
    (hook.mock.calls[call][0]() as { transform: { translateX: number }[] }).transform[0].translateX;
}

test('历史分类指示条的层级限制在分类栏内，不覆盖分词面板', async () => {
  const view = await render(
    <HistoryCategoryPager
      navigationState={{ index: 0, routes: [{ key: 'All' }, { key: 'Text' }] }}
      initialWidth={320}
      nativePaging
      onIndexChange={jest.fn()}
      renderScene={() => null}
    />
  );
  const tabs = view.container.queryAll((node) => node.props.role === 'tablist')[0];
  expect(StyleSheet.flatten(tabs.props.style).isolation).toBe('isolate');
  await view.unmount();
});

test('图片页横拖途中加入第二指时立即回正，短拖松手在 UI 线程回弹', async () => {
  const routes = ['Text', 'Image', 'File'].map((key) => ({ key }));
  const selected = jest.fn();
  const view = await render(
    <HistoryCategoryPager
      navigationState={{ index: 1, routes }}
      initialWidth={320}
      nativePaging={false}
      onIndexChange={selected}
      renderScene={() => null}
    />
  );
  const gesture = hostNode(view, 'GestureDetector').props.gesture as PanGesture;
  const input = touches(gesture);
  const pan = createGestureController(gesture);
  const a = { id: 0, absoluteX: 150, absoluteY: 180 },
    b = { ...a, id: 1 };
  const stripX = animatedTranslate(hostNodes(view, 'AnimatedThumbnail')[1]);
  jest.mocked(scrollTo).mockClear();
  pan.begin();
  const lower = { ...a, absoluteY: a.absoluteY + 70 };
  input.down([a]);
  input.move([lower]);
  expect(GestureStateManager.fail).toHaveBeenCalledTimes(1);
  pan.cancel();
  pan.begin();
  input.down([a]);
  input.down([a, b]);
  input.up([a, b], [b]);
  pan.activate();
  input.move([{ ...a, absoluteX: a.absoluteX + 40 }], State.ACTIVE);
  expect(GestureStateManager.activate).not.toHaveBeenCalled();
  input.down([a, b]);
  input.up([a, b], [b]);
  const diagonal = { ...a, absoluteX: a.absoluteX - 48, absoluteY: a.absoluteY + 44 };
  input.move([diagonal]);
  pan.update({ ...diagonal });
  pan.update({ ...a, absoluteX: a.absoluteX - 120 });
  expect(GestureStateManager.activate).not.toHaveBeenCalled();
  expect(stripX()).toBe(-320);
  pan.cancel();
  pan.begin();
  input.down([a]);
  pan.activate();
  pan.update({ absoluteX: 80, absoluteY: a.absoluteY });
  await act(() => input.down([a, b]));
  expect(scrollTo).not.toHaveBeenCalled();
  expect(stripX()).toBe(-320);
  const twoFingers = { absoluteX: 45, numberOfPointers: 2 };
  pan.update(twoFingers);
  input.up([a, b], [b]);
  pan.update({ absoluteX: 132, absoluteY: 180 });
  await act(() => pan.end({ absoluteX: 132 }));
  pan.begin();
  input.down([a]);
  pan.activate();
  pan.update({ absoluteX: 168, absoluteY: a.absoluteY });
  const busyJS = jest.spyOn(worklets, 'scheduleOnRN').mockImplementation(() => {});
  try {
    await act(() => pan.end({ absoluteX: 168 }));
  } finally {
    busyJS.mockRestore();
  }
  expect(withTiming).toHaveBeenLastCalledWith(
    320,
    { duration: 230, easing: expect.any(Function) },
    expect.any(Function)
  );
  await view.unmount();
});

test('分类输入不变时复用横滑手势，切换读屏模式时保留检测器', async () => {
  const routes = [{ key: 'Text' }, { key: 'Image' }];
  const props = { initialWidth: 320, onIndexChange: jest.fn(), renderScene: () => null };
  const pager = (nativePaging: boolean) => (
    <HistoryCategoryPager
      {...props}
      navigationState={{ index: 0, routes }}
      nativePaging={nativePaging}
    />
  );
  const view = await render(pager(false));
  const detector = hostNode(view, 'GestureDetector');
  const pan = () => detector.props.gesture as PanGesture;
  const initial = pan();
  await view.rerender(pager(false));
  expect(pan()).toBe(initial);
  await view.rerender(pager(true));
  expect(hostNode(view, 'GestureDetector')).toBe(detector);
  expect(pan().handlerTag).toBe(initial.handlerTag);
  expect(pan().config.enabled).toBe(false);
});

test('连续三次横滑从全部到文件，文件的两侧仍是图片和收藏', async () => {
  const routes = ['All', 'Text', 'Image', 'File', 'Favorites'].map((key) => ({ key }));
  const selected = jest.fn();
  const view = await render(
    <HistoryCategoryPager
      navigationState={{ index: 0, routes }}
      initialWidth={320}
      nativePaging={false}
      onIndexChange={selected}
      renderScene={() => null}
    />
  );
  const [marker, strip] = hostNodes(view, 'AnimatedThumbnail');
  const indicatorX = animatedTranslate(marker);
  const stripX = animatedTranslate(strip);
  expect(indicatorX()).toBe(0);
  const swipe = async (dx: number) => {
    const start = indicatorX();
    const gesture = hostNode(view, 'GestureDetector').props.gesture as PanGesture;
    const input = touches(gesture);
    const pan = createGestureController(gesture);
    const point = { id: 0, absoluteX: 160, absoluteY: 160, x: 160, y: 160 };
    const end = { ...point, absoluteX: 160 + dx, x: 160 + dx };
    await act(() => {
      pan.begin();
      input.down([point]);
      pan.activate();
      pan.update({ absoluteX: end.absoluteX, absoluteY: end.absoluteY });
      expect(indicatorX()).toBeCloseTo(start - dx / routes.length);
      expect(stripX()).toBeCloseTo(-indicatorX() * routes.length);
      pan.end({ absoluteX: end.absoluteX });
    });
    return jest.mocked(withTiming).mock.lastCall!;
  };
  const first = await swipe(-110);
  const pages = () => strip.props.children;
  expect(
    pages().every(
      (scene: React.ReactElement<{ pointerEvents?: string }>) =>
        scene.props.pointerEvents === 'none'
    )
  ).toBe(true);
  const second = await swipe(-110);
  const third = await swipe(-110);
  expect([first[0], second[0], third[0]]).toEqual([320, 640, 960]);
  await act(() => {
    third[2]!(true);
    second[2]!(true);
    first[2]!(true);
  });
  expect(selected.mock.calls).toEqual([[3]]);
  expect(indicatorX()).toBe(192);
  expect(hostNodes(view, 'AnimatedThumbnail')[0]).toBe(marker);
  const favorite = await swipe(-110);
  expect(favorite[0]).toBe(1280);
  await act(() => favorite[2]!(true));
  const file = await swipe(110);
  await act(() => file[2]!(true));
  const image = await swipe(110);
  expect(image[0]).toBe(640);
  await view.unmount();
});

test('连续横滑按尚未提交的分类判断首尾，短拖和取消不切主页面', async () => {
  const routes = [{ key: 'All' }, { key: 'Custom', custom: true }];
  const pastEdge = jest.fn();
  const view = await render(
    <HistoryCategoryPager
      navigationState={{ index: 0, routes }}
      initialWidth={320}
      nativePaging={false}
      onIndexChange={jest.fn()}
      onSwipePastEdge={pastEdge}
      renderScene={() => null}
    />
  );
  const drag = async (dx: number, cancel = false) => {
    const gesture = hostNode(view, 'GestureDetector').props.gesture as PanGesture;
    const pan = createGestureController(gesture);
    const start = { id: 0, absoluteX: 160, absoluteY: 180 };
    const end = { ...start, absoluteX: start.absoluteX + dx };
    await act(() => {
      pan.begin();
      touches(gesture).down([start]);
      pan.activate();
      pan.update(end);
      if (cancel) {
        pan.cancel();
      } else {
        pan.end(end);
      }
    });
  };
  await drag(25);
  await drag(80, true);
  await drag(-80);
  expect(pastEdge).not.toHaveBeenCalled();
  await drag(-80);
  expect(pastEdge.mock.calls).toEqual([['end']]);
  await drag(80);
  await drag(80);
  expect(pastEdge.mock.calls).toEqual([['end'], ['start']]);
  await view.unmount();
});

test('原生辅助滑动接管时忽略上次惯性的结束事件', async () => {
  const selected = jest.fn();
  const routes = ['All', 'Text', 'Image', 'File'].map((key) => ({ key }));
  const view = await render(
    <HistoryCategoryPager
      navigationState={{ index: 0, routes }}
      initialWidth={320}
      nativePaging
      onIndexChange={selected}
      renderScene={() => null}
    />
  );
  const scroll = hostNode(view, 'RCTScrollView');
  const nativeOffsetChanged = jest.mocked(useAnimatedReaction).mock.lastCall![1];
  await act(() => nativeOffsetChanged({ x: 640, width: 640 }, { x: 640, width: 320 }));
  expect(selected).not.toHaveBeenCalled();
  await act(() => nativeOffsetChanged({ x: 320, width: 320 }, { x: 275, width: 320 }));
  expect(selected).toHaveBeenLastCalledWith(1);
  selected.mockClear();
  expect(scroll.props.scrollEnabled).toBe(true);
  await act(() => {
    scroll.props.onScrollBeginDrag();
    scroll.props.onScrollEndDrag({
      nativeEvent: { contentOffset: { x: 280 }, velocity: { x: 1 } },
    });
    scroll.props.onScrollBeginDrag();
    scroll.props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 320 } } });
  });
  expect(selected).not.toHaveBeenCalled();
  await act(() => {
    scroll.props.onScrollEndDrag({
      nativeEvent: { contentOffset: { x: 620 }, velocity: { x: 1 } },
    });
    scroll.props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 640 } } });
  });
  expect(selected).toHaveBeenCalledWith(2);
  await act(() => {
    scroll.props.onScrollBeginDrag();
    scroll.props.onScrollEndDrag({
      nativeEvent: { contentOffset: { x: 590 }, velocity: { x: 1 } },
    });
  });
  await fireEvent.press(view.getAllByRole('tab')[3]);
  await act(() => {
    scroll.props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 320 } } });
  });
  expect(selected).toHaveBeenLastCalledWith(3);
  await view.unmount();
});

test('在图片分类开关读屏时同步原生偏移并保留图片分类', async () => {
  const routes = ['All', 'Text', 'Image', 'File'].map((key) => ({ key }));
  const selected = jest.fn();
  const pager = (nativePaging: boolean) => (
    <HistoryCategoryPager
      navigationState={{ index: 2, routes }}
      initialWidth={320}
      nativePaging={nativePaging}
      onIndexChange={selected}
      renderScene={() => null}
    />
  );
  const view = await render(pager(false));
  const viewportWidth = () =>
    StyleSheet.flatten(hostNodes(view, 'AnimatedThumbnail')[1].parent!.props.style).width;
  expect(viewportWidth()).toBe(1280);
  expect(hostNode(view, 'RCTScrollView').props.scrollEnabled).toBe(false);
  jest.mocked(scrollTo).mockClear();
  await view.rerender(pager(true));
  expect(viewportWidth()).toBe(1280);
  expect(hostNode(view, 'RCTScrollView').props.scrollEnabled).toBe(true);
  expect(scrollTo).toHaveBeenCalledWith(expect.anything(), 640, 0, false);
  expect(animatedTranslate(hostNodes(view, 'AnimatedThumbnail')[0])()).toBe(160);
  expect(animatedTranslate(hostNodes(view, 'AnimatedThumbnail')[1])()).toBe(0);
  expect(selected).not.toHaveBeenCalledWith(0);
  jest.mocked(scrollTo).mockClear();
  await view.rerender(pager(false));
  expect(scrollTo).toHaveBeenCalledWith(expect.anything(), 0, 0, false);
  expect(animatedTranslate(hostNodes(view, 'AnimatedThumbnail')[1])()).toBe(-640);
  expect(selected).toHaveBeenLastCalledWith(2);
  await view.unmount();
});

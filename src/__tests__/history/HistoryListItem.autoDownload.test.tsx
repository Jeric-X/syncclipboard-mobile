import React from 'react';
import NetInfo from '@react-native-community/netinfo';
import type { GestureResponderEvent } from 'react-native';
// @ts-expect-error React Native 的 Jest 依赖提供 renderer，但未附带类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import {
  HistoryListPressContext,
  createHistoryListPressGate,
} from '@/components/historyCategorySwipe';
import { HistoryListItem } from '@/components/HistoryListItem';
import { createHistoryItem } from '@/types/clipboard';

const mockEnqueue = jest.fn();
jest.mock('@/services/history/HistorySyncService', () => ({
  getHistorySyncService: () => ({ enqueueTransfer: mockEnqueue }),
}));
jest.mock('@/services/history/HistoryTransferQueue', () => ({}));
jest.mock('@react-native-community/netinfo', () => ({
  fetch: jest.fn(async () => ({ type: 'wifi' })),
}));
jest.mock('@/stores', () => ({ useSettingsStore: () => 'wifi' }));
jest.mock('@/stores/transferQueueStore', () => ({ useTransferQueueStore: () => [] }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/utils', () => ({ getProfileId: () => 'Image-abc' }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Icon', MaterialCommunityIcons: 'Icon' }));
jest.mock('react-native-feather', () => ({ Copy: 'Icon', Download: 'Icon', Share: 'Icon' }));
jest.mock('@/components/StarIcon', () => ({ StarIcon: 'Icon' }));
jest.mock('@/components/ClipboardTypeIcon', () => ({ ClipboardTypeIcon: 'Icon' }));

test('重新开启同步会再尝试下载，旧请求的失败结果不会清掉新请求的标记', async () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  let root: ReturnType<typeof TestRenderer.create>;
  const image = createHistoryItem({
    type: 'Image',
    profileHash: 'abc',
    text: 'image',
    timestamp: 1,
    hasData: true,
  });
  const page = (enableHistorySync: boolean, item = image, visible = true) => (
    <HistoryListItem
      item={item}
      onCopy={jest.fn()}
      onShare={jest.fn()}
      onLongPress={jest.fn()}
      visibleForDownload={visible}
      enableHistorySync={enableHistorySync}
    />
  );
  let finish!: (value: boolean) => void;
  mockEnqueue
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    )
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  try {
    await act(async () => {
      root = TestRenderer.create(page(true, image, false));
    });
    expect(mockEnqueue).not.toHaveBeenCalled();
    await act(async () => {
      root.update(page(true));
    });
    const firstSignal = mockEnqueue.mock.calls[0][2];
    await act(async () => {
      root.update(page(false));
    });
    expect(firstSignal.aborted).toBe(true);
    await act(async () => {
      root.update(page(true));
    });
    expect(mockEnqueue).toHaveBeenCalledTimes(2);
    await act(async () => {
      root.update(page(true, { ...image }));
    });
    expect(mockEnqueue).toHaveBeenCalledTimes(3);
    await act(async () => {
      finish(false);
    });
    await act(async () => {
      root.update(page(true, { ...image }));
    });
    expect(mockEnqueue).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root?.unmount());
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('已入队的图片在队列关闭后不再自动申请，复用为另一张图时重新申请', async () => {
  mockEnqueue.mockReset().mockResolvedValue(true);
  const row = (hash: string, visible: boolean) => (
    <HistoryListItem
      item={createHistoryItem({
        type: 'Image',
        text: hash,
        profileHash: hash,
        hasData: true,
        timestamp: 1,
      })}
      visibleForDownload={visible}
      onCopy={jest.fn()}
      onShare={jest.fn()}
      onLongPress={jest.fn()}
    />
  );
  let view: ReturnType<typeof TestRenderer.create>;
  try {
    await act(async () => {
      view = TestRenderer.create(row('first', true));
    });
    await act(async () => {
      view.update(row('first', false));
    });
    await act(async () => {
      view.update(row('first', true));
    });
    expect(mockEnqueue.mock.calls.map(([, item]) => item.profileHash)).toEqual(['first']);
    await act(async () => {
      view.update(row('second', true));
    });
    expect(mockEnqueue.mock.calls.map(([, item]) => item.profileHash)).toEqual(['first', 'second']);
  } finally {
    act(() => view?.unmount());
  }
});

test('分类内的点击和长按共用触摸资格，剩余一指不能恢复本次点击', () => {
  const select = jest.fn();
  const hold = jest.fn();
  const gate = createHistoryListPressGate(390);
  const item = createHistoryItem({
    type: 'Text',
    text: 'test',
    profileHash: 'row',
    timestamp: 1,
    hasData: true,
  });
  let view: ReturnType<typeof TestRenderer.create>;
  act(() => {
    view = TestRenderer.create(
      <HistoryListPressContext.Provider value={gate.allowsPress}>
        <HistoryListItem
          item={item}
          isMultiSelectMode
          onCopy={jest.fn()}
          onShare={jest.fn()}
          onLongPress={hold}
          onPress={select}
        />
      </HistoryListPressContext.Provider>
    );
  });
  const event = (x: number, count = 1) => {
    const touch = { pageX: x, pageY: 60, identifier: '0' };
    const touches = Array.from({ length: count }, (_, i) => ({ ...touch, identifier: String(i) }));
    return {
      nativeEvent: { ...touch, touches, changedTouches: [touch] },
    } as unknown as GestureResponderEvent;
  };
  try {
    const row = view.root.find(
      (node: { props: { onLongPress?: unknown; style?: unknown } }) =>
        typeof node.props.style === 'function' && typeof node.props.onLongPress === 'function'
    );
    gate.onTouchStart(event(200));
    row.props.onPress(event(156));
    expect(select).not.toHaveBeenCalled();
    gate.onTouchStart(event(200));
    gate.onTouchStart(event(215, 2));
    row.props.onLongPress(event(200));
    expect(hold).not.toHaveBeenCalled();
    row.props.onPress(event(199));
    expect(select).not.toHaveBeenCalled();
    gate.onTouchStart(event(200));
    gate.onTouchMove(event(155));
    row.props.onPress(event(199));
    expect(select).not.toHaveBeenCalled();
    gate.onTouchStart(event(200));
    row.props.onPress(event(199));
    expect(select).toHaveBeenCalledTimes(1);
  } finally {
    act(() => view.unmount());
  }
});

test('网络检查返回前图片离开视口时不再入队，重新可见后才下载', async () => {
  const image = createHistoryItem({
    type: 'Image',
    profileHash: 'visibility',
    text: 'image',
    timestamp: 1,
    hasData: true,
  });
  let finish!: () => void;
  const wifi = { type: 'wifi' } as Awaited<ReturnType<typeof NetInfo.fetch>>;
  jest.mocked(NetInfo.fetch).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(wifi);
      })
  );
  mockEnqueue.mockClear();
  const row = (visible: boolean) => (
    <HistoryListItem
      item={image}
      visibleForDownload={visible}
      onCopy={jest.fn()}
      onShare={jest.fn()}
      onLongPress={jest.fn()}
    />
  );
  let view: ReturnType<typeof TestRenderer.create>;
  try {
    await act(async () => {
      view = TestRenderer.create(row(true));
    });
    await act(async () => {
      view.update(row(false));
    });
    await act(async () => {
      finish();
    });
    expect(mockEnqueue).not.toHaveBeenCalled();
    await act(async () => {
      view.update(row(true));
    });
    expect(mockEnqueue).toHaveBeenCalledTimes(1);
  } finally {
    act(() => view?.unmount());
  }
});

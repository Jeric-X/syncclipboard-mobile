import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖提供 renderer，但未附带类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { HistoryListItem } from '@/components/HistoryListItem';
import { createHistoryItem } from '@/types/clipboard';

const mockEnqueue = jest.fn();
jest.mock('@/services/history/HistorySyncService', () => ({
  getHistorySyncService: () => ({ enqueueTransfer: mockEnqueue }),
}));
jest.mock('@/services/history/HistoryTransferQueue', () => ({}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: async () => ({ type: 'wifi' }) }));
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
  const page = (enableHistorySync: boolean, item = image) => (
    <HistoryListItem
      item={item}
      onCopy={jest.fn()}
      onShare={jest.fn()}
      onLongPress={jest.fn()}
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
      root = TestRenderer.create(page(true));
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

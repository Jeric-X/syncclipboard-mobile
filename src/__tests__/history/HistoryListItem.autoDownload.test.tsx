import { act, render, fireEvent } from '@testing-library/react-native';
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
  const root = await render(page(true));
  const firstSignal = mockEnqueue.mock.calls[0][2];
  await root.rerender(page(false));
  expect(firstSignal.aborted).toBe(true);
  await root.rerender(page(true));
  expect(mockEnqueue).toHaveBeenCalledTimes(2);
  await root.rerender(page(true, { ...image }));
  expect(mockEnqueue).toHaveBeenCalledTimes(3);
  await act(async () => {
    finish(false);
  });
  await root.rerender(page(true, { ...image }));
  expect(mockEnqueue).toHaveBeenCalledTimes(3);
});

it.each([
  [-1, 0, '…'],
  [-1, -1, '…'],
  [0.25, 100, '25%'],
] as const)(
  '文件组解压进度 %s、总量 %s 时显示 %s 并允许取消',
  async (progress, totalBytes, label) => {
    const cancel = jest.fn();
    const group = createHistoryItem({
      type: 'Group',
      profileHash: 'group',
      text: 'a.txt',
      fileUri: 'file:///group.zip',
      timestamp: 1,
      hasData: true,
    });
    const screen = await render(
      <HistoryListItem
        item={group}
        onCopy={jest.fn()}
        onShare={jest.fn()}
        onLongPress={jest.fn()}
        onSave={jest.fn()}
        saveProgress={{ progress, totalBytes, bytesTransferred: totalBytes === 0 ? 0 : 25 }}
        onCancelSave={cancel}
      />
    );
    await fireEvent.press(screen.getByText(label));
    expect(cancel).toHaveBeenCalledTimes(1);
  }
);

it('没有标题或标签时展示正文和独立的时间及域名', async () => {
  const item = createHistoryItem({
    type: 'Text',
    text: 'https://example.org/read/7',
    profileHash: 'example',
    hasData: false,
    timestamp: new Date(2026, 11, 16, 13, 8).getTime(),
  });
  const screen = await render(
    <HistoryListItem item={item} onCopy={jest.fn()} onShare={jest.fn()} onLongPress={jest.fn()} />
  );
  expect(screen.getByText(item.text)).toBeTruthy();
  expect(screen.getByText('13:08 · example.org')).toBeTruthy();
});

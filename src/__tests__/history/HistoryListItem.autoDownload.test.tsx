import React from 'react';
import { type View, Image, PixelRatio, Platform, StyleSheet } from 'react-native';
import { hostNode, hostNodes } from '../helpers/renderer';
import { act, render, fireEvent } from '@testing-library/react-native';
import { HistoryListItem } from '@/components/HistoryListItem';
import { createTheme } from '@/theme';
import { createHistoryItem, HistorySyncStatus } from '@/types/clipboard';

jest.mock('@react-native-menu/menu', () => ({ MenuView: 'MenuView' }));
const mockThumbnail = jest.fn(
  async (uri: string, options: { maxWidth: number; maxHeight: number }) => ({
    uri,
    width: options.maxWidth,
    height: options.maxHeight,
    isAnimated: false,
  })
);
function MockThumbnail(props: React.ComponentProps<typeof View>) {
  return React.createElement('ExpoImage', props);
}
jest.mock('expo-image', () => ({
  Image: Object.assign(MockThumbnail, {
    loadAsync: (...args: Parameters<typeof mockThumbnail>) => mockThumbnail(...args),
  }),
}));
const mockEnqueue = jest.fn();
jest.mock('@/services/history/HistorySyncService', () => ({
  getHistorySyncService: () => ({ enqueueTransfer: mockEnqueue }),
}));
const mockCancelTask = jest.fn();
jest.mock('@/services/history/HistoryTransferQueue', () => ({
  getHistoryTransferQueue: () => ({ cancelTask: mockCancelTask }),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: async () => ({ type: 'wifi' }) }));
jest.mock('@/stores', () => ({ useSettingsStore: () => 'wifi' }));
const mockTasks: {
  profileId: string;
  type: string;
  status: string;
  progress: number;
  bytesTransferred: number;
}[] = [];
jest.mock('@/stores/transferQueueStore', () => ({ useTransferQueueStore: () => mockTasks }));
let mockTheme = createTheme('light', 'light');
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: mockTheme }) }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { minutes?: number; count?: number }) => {
      if (key === 'history.characters') {
        return values?.count + ' 个字符';
      }
      return key === 'common.timeMinutesAgo' ? values?.minutes + ' 分钟前' : key;
    },
  }),
}));
jest.mock('@/utils', () => ({
  getProfileId: () => 'Image-abc',
  formatFileSize: (bytes: number) => bytes + ' B',
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Icon', MaterialCommunityIcons: 'Icon' }));
jest.mock('react-native-feather', () => ({
  Copy: 'QuickIcon',
  Download: 'QuickIcon',
  Share: 'QuickIcon',
}));
jest.mock('@/components/StarIcon', () => ({ StarIcon: 'Favorite' }));
jest.mock('@/components/ClipboardTypeIcon', () => ({ ClipboardTypeIcon: 'FileTypeIcon' }));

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
      menuItems={[]}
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
        menuItems={[]}
        onSave={jest.fn()}
        saveProgress={{ progress, totalBytes, bytesTransferred: totalBytes === 0 ? 0 : 25 }}
        onCancelSave={cancel}
      />
    );
    await fireEvent.press(screen.getByText(label));
    expect(cancel).toHaveBeenCalledTimes(1);
  }
);

it('历史列表按排序时间显示刚刚和分钟数，满一小时自动恢复时分', async () => {
  const timestamp = new Date(2026, 11, 17, 8, 21, 32).getTime();
  jest.useFakeTimers({ now: timestamp + 59_999 });
  const item = createHistoryItem({
    type: 'Text',
    text: 'example',
    profileHash: 'recent',
    hasData: false,
    timestamp,
  });
  const row = (time?: number) => (
    <HistoryListItem
      item={item}
      time={time}
      menuItems={[]}
      onCopy={jest.fn()}
      onShare={jest.fn()}
    />
  );
  const screen = await render(row());
  try {
    expect(screen.getByText(/^common.timeJustNow ·/)).toBeOnTheScreen();
    await act(async () => jest.advanceTimersByTime(1));
    expect(screen.getByText(/^1 分钟前 ·/)).toBeOnTheScreen();
    await act(async () => jest.advanceTimersByTime(3_539_999));
    expect(screen.getByText(/^59 分钟前 ·/)).toBeOnTheScreen();
    await act(async () => jest.advanceTimersByTime(1));
    expect(screen.getByText(/^08:21 ·/)).toBeOnTheScreen();
    await screen.rerender(row(Date.now() - 5 * 60_000));
    expect(screen.getByText(/^5 分钟前 ·/)).toBeOnTheScreen();
  } finally {
    await screen.unmount();
    jest.useRealTimers();
  }
});

it('没有标题或标签时展示正文和独立的时间及域名', async () => {
  const item = createHistoryItem({
    type: 'Text',
    text: 'https://example.org/read/7',
    profileHash: 'example',
    hasData: false,
    timestamp: new Date(2026, 11, 16, 13, 8).getTime(),
  });
  const screen = await render(
    <HistoryListItem item={item} onCopy={jest.fn()} onShare={jest.fn()} menuItems={[]} />
  );
  expect(screen.getByText(item.text)).toBeTruthy();
  expect(screen.getByText('13:08 · example.org')).toBeTruthy();
  expect(screen.queryByText('history.syncStatusNotDownloaded')).toBeNull();
});

it('左侧小图为正方形，内联图裁切填满，网格支持读屏', async () => {
  const item = createHistoryItem({
    type: 'Image',
    profileHash: 'landscape',
    text: 'lake.jpg',
    timestamp: 1,
    hasData: true,
    fileUri: 'file:///lake.jpg',
  });
  const props = {
    item,
    onPreviewImage: jest.fn(),
    onCopy: jest.fn(),
    onShare: jest.fn(),
    menuItems: [
      { id: 'share', label: 'Share', onPress: jest.fn() },
      { id: 'save', label: 'Save', onPress: jest.fn() },
    ],
  };
  const screen = await render(<HistoryListItem {...props} />);
  expect(hostNodes(screen, 'MenuView')[0].props.actions.map((a: { id: string }) => a.id)).toEqual([
    'share',
    'save',
  ]);
  await fireEvent.press(screen.getByLabelText('clipboard.share'));
  expect(props.onShare).toHaveBeenCalledWith(item);
  const small = hostNodes(screen, 'View')
    .map((node) => StyleSheet.flatten(node.props.style))
    .find((style) => style?.width === 38);
  expect(small).toMatchObject({ width: 38, height: 38, overflow: 'hidden' });
  expect(hostNodes(screen, 'Image')[0].props.resizeMode).toBe('cover');
  await screen.rerender(<HistoryListItem {...props} showFullImage />);
  const photo = hostNodes(screen, 'Image')[0];
  expect(photo.props.resizeMode).toBe('cover');
  expect(
    hostNodes(screen, 'View')
      .map((node) => StyleSheet.flatten(node.props.style))
      .find((style) => style?.aspectRatio === 1.6)
  ).toMatchObject({
    width: '100%',
    aspectRatio: 1.6,
  });
  await screen.rerender(<HistoryListItem {...props} imageLayout="grid" />);
  expect(hostNodes(screen, 'MenuView')[0].props.actions.map((a: { id: string }) => a.id)).toEqual([
    'share',
    'save',
  ]);
  const tile = screen.getByLabelText('lake.jpg · history.syncStatusLocalOnly');
  expect(
    hostNodes(screen, 'View').some(
      (node) => StyleSheet.flatten(node.props.style)?.aspectRatio === 1
    )
  ).toBe(true);
  await fireEvent.press(tile);
  expect(props.onPreviewImage).toHaveBeenCalledWith(item);
});

it.each(['light', 'dark'] as const)(
  '快捷操作仅跟随明暗模式，列表收藏使用主题色，图片上的收藏使用白色（%s）',
  async (mode) => {
    const record = createHistoryItem({
      type: 'Text',
      text: 'sample',
      timestamp: 1,
      hasData: false,
      profileHash: 'favorite',
      starred: true,
    });
    const props = { onCopy: jest.fn(), onShare: jest.fn(), menuItems: [] };
    mockTheme = createTheme(mode, mode, 'blue');
    const screen = await render(<HistoryListItem {...props} item={record} />);
    try {
      const neutral = mockTheme.colors.recordSecondary;
      expect(hostNode(screen, 'QuickIcon').props.stroke).toBe(neutral);
      expect(hostNode(screen, 'Favorite').props.color).toBe(mockTheme.colors.recordAction);
      mockTheme = createTheme(mode, mode, '#008878');
      const photo = {
        ...record,
        type: 'Image' as const,
        fileUri: 'file:///image.jpg',
        hasData: true,
      };
      await screen.rerender(<HistoryListItem {...props} item={photo} />);
      expect(hostNode(screen, 'QuickIcon').props.stroke).toBe(neutral);
      expect(hostNode(screen, 'Favorite').props.color).toBe(mockTheme.colors.recordAction);
      await screen.rerender(<HistoryListItem {...props} item={photo} imageLayout="grid" />);
      expect(hostNode(screen, 'Favorite').props.color).toBe(mockTheme.colors.white);
    } finally {
      mockTheme = createTheme('light', 'light');
      await screen.unmount();
    }
  }
);

it.each([
  ['File', 'report.pdf', 2048, 'PDF · 2.0 KB'],
  ['Image', 'lake.jpg', 1048576, 'JPG · 1.0 MB'],
  ['File', 'empty.txt', 0, 'TXT · 0 B'],
  ['File', 'draft.xlsx', undefined, 'XLSX'],
  ['Text', 'https://example.org/read/7', undefined, 'example.org'],
  ['Text', 'sample', undefined, '6 个字符'],
  ['Text', '长文本预览', 3000, '3000 个字符'],
  ['Text', '预览😊', 0, '3 个字符'],
] as const)('记录 %s %s 添加标签或标题后保留原文、时间和详情', async (type, text, size, detail) => {
  const base = createHistoryItem({
    type,
    text,
    size,
    profileHash: 'metadata',
    timestamp: new Date(2026, 11, 16, 13, 8).getTime(),
    hasData: type !== 'Text' || size !== undefined,
  });
  const row = (title?: string, tags?: string[]) => (
    <HistoryListItem
      item={{ ...base, title, tags }}
      onCopy={jest.fn()}
      onShare={jest.fn()}
      menuItems={[]}
    />
  );
  const screen = await render(row());
  expect(screen.getByText('13:08 · ' + detail)).toBeOnTheScreen();
  await screen.rerender(row(undefined, ['工作']));
  expect(screen.getByText(text)).toBeOnTheScreen();
  expect(screen.getByText('13:08 · ' + detail)).toBeOnTheScreen();
  expect(screen.getByText('工作')).toBeOnTheScreen();
  for (const entry of [row('标题'), row('标题', ['工作', '旅行', '周报'])]) {
    await screen.rerender(entry);
    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(screen.getByText('13:08 · ' + detail)).toBeOnTheScreen();
  }
  expect(screen.getByText('工作')).toBeOnTheScreen();
  expect(screen.getByText('周报')).toBeOnTheScreen();
  await screen.rerender(row());
  expect(screen.queryByText('工作')).toBeNull();
  expect(screen.getByText('13:08 · ' + detail)).toBeOnTheScreen();
});

it('标签按行宽收放，计数跨位数时留足间距，全部刚好放下时不预留计数', async () => {
  const tags = Array.from({ length: 12 }, (_, i) => '标签' + i);
  const item = createHistoryItem({
    type: 'Text',
    text: 'example',
    profileHash: 'tags',
    timestamp: 1,
    hasData: false,
    tags,
  });
  const onTag = jest.fn();
  const row = (query: string) => (
    <HistoryListItem
      item={item}
      onTag={onTag}
      filter={{ query, scope: 'tags', tags: [], untagged: false, starred: false }}
      onCopy={jest.fn()}
      onShare={jest.fn()}
      menuItems={[]}
    />
  );
  const screen = await render(row(''));
  const measure = async (width: number) => {
    const [line, ...chips] = hostNodes(screen, 'View').filter((node) => node.props.onLayout);
    await fireEvent.layout(line, { width });
    await fireEvent.layout(screen.getByText('+1', { includeHiddenElements: true }), { width: 24 });
    await fireEvent.layout(screen.getByText('+10', { includeHiddenElements: true }), { width: 32 });
    // 3 倍屏上前两个标签合计 60，原生浮点回传后略大于 60。
    const widths = [28.66666603088379, 31.333335876464844];
    for (const [index, chip] of chips.entries()) {
      await fireEvent.layout(chip, { width: widths[index] ?? 30 });
    }
    return line;
  };
  const line = await measure(104);
  expect(screen.getByText('+10')).toBeOnTheScreen();
  expect(screen.queryByText(tags[2])).toBeNull();
  await fireEvent.layout(line, { width: 103 });
  expect(screen.getByText('+11')).toBeOnTheScreen();
  await fireEvent.layout(line, { width: 60 });
  expect(screen.getByText('+11')).toBeOnTheScreen();
  await fireEvent.press(screen.getByText(tags[0]));
  expect(onTag).toHaveBeenCalledWith(tags[0]);
  await fireEvent.layout(line, { width: 132 });
  expect(screen.getByText('+9')).toBeOnTheScreen();
  await fireEvent.layout(line, { width: 426 });
  expect(screen.getByText(tags[11])).toBeOnTheScreen();
  expect(screen.queryByText(/^\+\d+$/)).toBeNull();

  await screen.rerender(row(tags[11]));
  await measure(104);
  expect(screen.getByText(tags[11])).toBeOnTheScreen();
  expect(screen.queryByText(tags[1])).toBeNull();
  expect(screen.getByText('+10')).toBeOnTheScreen();
});

it.each([
  ['File', '财务报表.xlsx', 'sync.bin', '财务报表.xlsx'],
  ['File', '', 'release.zip', 'release.zip'],
  ['Group', '第一项.mp4', 'group.zip', undefined],
] as const)(
  '文件记录复用已有分类图标，标题和传输包不影响文件类型 %#',
  async (type, text, dataName, fileName) => {
    const item = createHistoryItem({
      type,
      text,
      dataName,
      title: '自定义标题.mp3',
      profileHash: 'icon',
      hasData: true,
      timestamp: 1,
    });
    const screen = await render(
      <HistoryListItem item={item} onCopy={jest.fn()} onShare={jest.fn()} menuItems={[]} />
    );
    expect(hostNode(screen, 'FileTypeIcon').props).toMatchObject({
      type,
      fileName,
      size: 23,
      color: mockTheme.colors.recordFile,
    });
  }
);

it.each(['Text', 'File', 'Group', 'Image'] as const)(
  '%s 仅在附件缺失时标识未下载，状态独立于同步开关和选择模式',
  async (type) => {
    const item = createHistoryItem({
      type,
      text: 'example',
      profileHash: 'attachment',
      timestamp: 1,
      hasData: true,
    });
    const props = {
      item,
      onCopy: jest.fn(),
      onShare: jest.fn(),
      menuItems: [],
      onDownload: jest.fn(),
      allowAutoDownload: false,
    };
    const screen = await render(<HistoryListItem {...props} />);
    const status = 'history.syncStatusNotDownloaded';
    expect(screen.getByText(status)).toBeOnTheScreen();
    expect(screen.queryByText(/history.syncStatusLocalOnly/)).toBeNull();
    await fireEvent.press(screen.getByLabelText('clipboard.download'));
    expect(props.onDownload).toHaveBeenCalledWith(item);
    await screen.rerender(<HistoryListItem {...props} enableHistorySync={false} />);
    expect(screen.getByText('history.syncStatusNotDownloaded')).toBeOnTheScreen();
    expect(screen.queryByText(/history.syncStatusLocalOnly/)).toBeNull();
    expect(screen.queryByLabelText('clipboard.download')).toBeNull();
    await screen.rerender(<HistoryListItem {...props} isMultiSelectMode />);
    expect(screen.getByText(status)).toBeOnTheScreen();
    if (type === 'Image') {
      await screen.rerender(
        <HistoryListItem {...props} imageLayout="grid" enableHistorySync={false} />
      );
      expect(screen.getByLabelText('example · history.syncStatusNotDownloaded')).toBeOnTheScreen();
    }
    await screen.rerender(
      <HistoryListItem {...props} item={{ ...item, fileUri: 'file:///local' }} />
    );
    expect(screen.queryByText(status)).toBeNull();
    expect(screen.getByText('history.syncStatusLocalOnly')).toBeOnTheScreen();
    expect(screen.queryByLabelText('clipboard.download')).toBeNull();
  }
);

it('未下载优先于已同步或待同步，与时间、大小共用一行', async () => {
  const item = createHistoryItem({
    type: 'File',
    text: 'paper.pdf',
    profileHash: 'paper',
    size: 2048,
    timestamp: 1,
    hasData: true,
    syncStatus: HistorySyncStatus.Synced,
  });
  const row = (record: typeof item) => (
    <HistoryListItem item={record} onCopy={jest.fn()} onShare={jest.fn()} menuItems={[]} />
  );
  const screen = await render(row(item));
  const status = screen.getByText('history.syncStatusNotDownloaded');
  expect(status.parent).toBe(screen.getByText(/PDF · 2.0 KB/).parent);
  expect(screen.queryByText(/history.syncStatusSynced/)).toBeNull();
  await screen.rerender(row({ ...item, syncStatus: HistorySyncStatus.NeedSync }));
  expect(screen.getByText('history.syncStatusNotDownloaded')).toBeOnTheScreen();
  expect(screen.queryByText(/history.syncStatusPending/)).toBeNull();
  await screen.rerender(row({ ...item, fileUri: 'file:///local' }));
  expect(screen.getByText('history.syncStatusSynced')).toBeOnTheScreen();
  await screen.rerender(
    row({ ...item, type: 'Text', hasData: false, syncStatus: HistorySyncStatus.NeedSync })
  );
  expect(screen.getByText('history.syncStatusPending')).toBeOnTheScreen();
  expect(screen.queryByText(/history.syncStatusNotDownloaded/)).toBeNull();
});

it('双列图片展示信息和标签，支持预览、长按和多选', async () => {
  const item = createHistoryItem({
    type: 'Image',
    profileHash: 'album',
    text: 'lake.jpg',
    title: '海子山',
    tags: ['旅行', '拍摄'],
    timestamp: new Date(2026, 11, 17, 8, 9).getTime(),
    hasData: true,
    fileUri: 'file:///lake.jpg',
    size: 2048,
  });
  const props = {
    item,
    onPress: jest.fn(),
    onPreviewImage: jest.fn(),
    onTag: jest.fn(),
    onCopy: jest.fn(),
    onShare: jest.fn(),
    menuItems: [{ id: 'share', label: 'Share', onPress: jest.fn() }],
  };
  const screen = await render(<HistoryListItem {...props} imageLayout="list" />);
  expect(screen.getByText('海子山')).toBeOnTheScreen();
  expect(screen.getByText('lake.jpg')).toBeOnTheScreen();
  const info = screen.getByText('08:09 · 2.0 KB · history.syncStatusLocalOnly');
  expect(info.props.numberOfLines).toBe(1);
  expect(hostNode(screen, 'MenuView').props.actions).toMatchObject([{ id: 'share' }]);
  await fireEvent.press(screen.getByText('旅行'));
  expect(props.onTag).toHaveBeenCalledWith('旅行');
  expect(props.onPreviewImage).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('海子山'));
  expect(props.onPreviewImage).toHaveBeenCalledWith(item);
  await screen.rerender(<HistoryListItem {...props} imageLayout="list" isMultiSelectMode />);
  await fireEvent.press(screen.getByText('海子山'));
  expect(props.onPress).toHaveBeenCalledWith(item);
  expect(props.onPreviewImage).toHaveBeenCalledTimes(1);
  await screen.rerender(
    <HistoryListItem {...props} item={{ ...item, size: undefined }} imageLayout="list" />
  );
  expect(screen.getByText('08:09 · history.syncStatusLocalOnly')).toBeOnTheScreen();
  await screen.rerender(
    <HistoryListItem
      {...props}
      item={{ ...item, fileUri: undefined, syncStatus: HistorySyncStatus.Synced }}
      imageLayout="list"
    />
  );
  expect(screen.getByText('08:09 · 2.0 KB · history.syncStatusNotDownloaded')).toBeOnTheScreen();
  expect(screen.queryByText(/history.syncStatusSynced/)).toBeNull();
});

it.each(['grid', 'list'] as const)(
  '图片 %s 点云朵只下载，点图预览，多选时点云朵只选中',
  async (imageLayout) => {
    const item = createHistoryItem({
      type: 'Image',
      profileHash: 'abc',
      text: 'lake.jpg',
      timestamp: 1,
      hasData: true,
      syncStatus: HistorySyncStatus.Synced,
    });
    const download = jest.fn();
    const preview = jest.fn();
    const select = jest.fn();
    const allowPress = jest.fn(() => true);
    const page = (multi = false) => (
      <HistoryListItem
        item={item}
        imageLayout={imageLayout}
        onDownload={download}
        onPreviewImage={preview}
        onPress={select}
        allowPress={allowPress}
        onCopy={jest.fn()}
        onShare={jest.fn()}
        menuItems={[]}
        allowAutoDownload={false}
        isMultiSelectMode={multi}
      />
    );
    const screen = await render(page());
    const cloud = () =>
      hostNodes(screen, 'Icon').find((icon) => icon.props.name === 'cloud-download-outline')!;
    expect(screen.getByRole('button', { name: 'clipboard.download' })).toBeOnTheScreen();
    allowPress.mockReturnValueOnce(false);
    await fireEvent.press(cloud());
    expect(download).not.toHaveBeenCalled();
    await fireEvent.press(cloud());
    expect(download).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledWith(item);
    expect(preview).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: /lake.jpg/ }));
    expect(preview).toHaveBeenCalledWith(item);
    await screen.rerender(page(true));
    expect(screen.queryByLabelText('clipboard.download')).toBeNull();
    await fireEvent.press(cloud());
    expect(select).toHaveBeenCalledWith(item);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledTimes(1);
  }
);

it.each(['grid', 'list'] as const)(
  '图片 %s 占位图固定，右下角从云朵切换为文字进度',
  async (imageLayout) => {
    const item = createHistoryItem({
      type: 'Image',
      profileHash: 'abc',
      text: 'lake.jpg',
      timestamp: 1,
      hasData: true,
      syncStatus: HistorySyncStatus.Synced,
    });
    const open = jest.fn();
    const page = () => (
      <HistoryListItem
        imageLayout={imageLayout}
        item={item}
        menuItems={[]}
        onCopy={jest.fn()}
        onShare={jest.fn()}
        onPreviewImage={open}
        allowAutoDownload={false}
      />
    );
    const screen = await render(page());
    try {
      const glyph = hostNode(screen, 'RNSVGRect');
      const cloud = hostNode(screen, 'Icon');
      expect(cloud.props.name).toBe('cloud-download-outline');
      expect(cloud.parent).toHaveStyle({ position: 'absolute', right: 9, bottom: 8 });
      const task = {
        profileId: 'Image-abc',
        type: 'download',
        status: 'pending',
        progress: -1,
        bytesTransferred: 0,
      };
      mockTasks.push(task);
      await screen.rerender(page());
      expect(screen.getByText('transfer.statusPending')).toBeOnTheScreen();
      task.status = 'running';
      await screen.rerender(page());
      expect(screen.getByText('history.downloading')).toBeOnTheScreen();
      task.bytesTransferred = 512;
      await screen.rerender(page());
      expect(screen.getByText('512 B')).toBeOnTheScreen();
      task.progress = 42;
      await screen.rerender(page());
      const percent = screen.getByText('42%');
      expect(percent.parent).toHaveStyle({ position: 'absolute', right: 9, bottom: 8 });
      expect(percent).toHaveStyle({ color: mockTheme.colors.controlAccent });
      expect(hostNode(screen, 'RNSVGRect')).toBe(glyph);
      await fireEvent.press(screen.getByRole('button', { name: /lake.jpg/ }));
      expect(open).toHaveBeenCalledWith(item);
    } finally {
      mockTasks.length = 0;
      await screen.unmount();
    }
  }
);

it('普通历史列表在行尾显示纯文字进度并保留点击取消', async () => {
  const item = createHistoryItem({
    type: 'Image',
    profileHash: 'abc',
    text: 'lake.jpg',
    timestamp: 1,
    hasData: true,
  });
  mockTasks.push({
    profileId: 'Image-abc',
    type: 'download',
    status: 'running',
    progress: 42,
    bytesTransferred: 512,
  });
  try {
    const screen = await render(
      <HistoryListItem
        item={item}
        menuItems={[]}
        onCopy={jest.fn()}
        onShare={jest.fn()}
        allowAutoDownload={false}
      />
    );
    expect(screen.getByLabelText('history.cancelDownload')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('42%'));
    expect(mockCancelTask).toHaveBeenCalledWith('Image-abc', 'download');
  } finally {
    mockTasks.length = 0;
  }
});

it('Android 图片在进出多选与切换双列、三列时复用原来的图片视图', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  const item = createHistoryItem({
    type: 'Image',
    profileHash: 'retained',
    text: 'test.png',
    fileUri: 'file:///test.png',
    timestamp: 1,
    hasData: true,
  });
  const row = (imageLayout: 'list' | 'grid', selecting = false) => (
    <HistoryListItem
      item={item}
      imageLayout={imageLayout}
      isMultiSelectMode={selecting}
      onCopy={jest.fn()}
      onShare={jest.fn()}
      menuItems={selecting ? [] : [{ id: 'save', label: 'Save' }]}
    />
  );
  const measure = jest
    .spyOn(Image, 'getSize')
    .mockImplementation(async () => ({ width: 600, height: 600 }));
  const screen = await render(row('grid'));
  try {
    const frame = hostNodes(screen, 'View').find((view) => view.props.onLayout);
    await act(async () => frame!.props.onLayout({ nativeEvent: { layout: { width: 100 } } }));
    const image = hostNode(screen, 'ExpoImage');
    for (const next of [
      row('grid', true),
      row('grid'),
      row('list'),
      row('list', true),
      row('grid', true),
      row('grid'),
    ]) {
      await screen.rerender(next);
      expect(hostNode(screen, 'ExpoImage')).toBe(image);
    }
  } finally {
    await screen.unmount();
    measure.mockRestore();
    platform.restore();
  }
});

it.each([
  [1080, 10800, 3600],
  [10800, 1080, 3600],
  [1080, 21600, 4096],
] as const)(
  'iOS 图片分类为 %i × %i 按网格和双列实际像素请求清晰缩略图',
  async (width, height, edge) => {
    const platform = jest.replaceProperty(Platform, 'OS', 'ios');
    const measure = jest
      .spyOn(Image, 'getSize')
      .mockImplementation(async () => ({ width, height }));
    const density = jest
      .spyOn(PixelRatio, 'getPixelSizeForLayoutSize')
      .mockImplementation((points) => points * 3);
    const item = createHistoryItem({
      type: 'Image',
      text: 'long.png',
      fileUri: 'file:///long.png',
      profileHash: 'long',
      hasData: true,
      timestamp: 1,
    });
    const row = (layout: 'grid' | 'list') => (
      <HistoryListItem
        item={item}
        imageLayout={layout}
        onCopy={jest.fn()}
        onShare={jest.fn()}
        menuItems={[]}
      />
    );
    const screen = await render(row('grid'));
    const resize = async (points: number) => {
      const frame = hostNodes(screen, 'View').find((view) => view.props.onLayout);
      await act(async () => frame!.props.onLayout({ nativeEvent: { layout: { width: points } } }));
    };
    try {
      await resize(120);
      const image = hostNode(screen, 'ExpoImage');
      expect(image.props).toMatchObject({
        source: { uri: item.fileUri, width: edge, height: edge },
        contentFit: 'cover',
        allowDownscaling: false,
        enforceEarlyResizing: false,
      });
      await screen.rerender(row('list'));
      await resize(180);
      expect(hostNode(screen, 'ExpoImage')).toBe(image);
      expect(image.props.source).toMatchObject({ width: 4096, height: 4096 });
      expect(measure).toHaveBeenCalledTimes(1);
    } finally {
      await screen.unmount();
      density.mockRestore();
      measure.mockRestore();
      platform.restore();
    }
  }
);

it.each(['light', 'dark'] as const)(
  '文件名、链接与正文同字重，缺少附件时弱化内容并保留标题（%s）',
  async (mode) => {
    mockTheme = createTheme(mode, mode, 'blue');
    const { recordInk, recordSecondary, textTertiary } = mockTheme.colors;
    const text = createHistoryItem({
      type: 'Text',
      text: '普通文字',
      timestamp: 1,
      profileHash: 'body',
      hasData: false,
    });
    const row = (item: typeof text, imageLayout?: 'list') => (
      <HistoryListItem
        item={item}
        imageLayout={imageLayout}
        onCopy={jest.fn()}
        onShare={jest.fn()}
        menuItems={[]}
        allowAutoDownload={false}
      />
    );
    const screen = await render(row(text));
    const style = (value: string) => StyleSheet.flatten(screen.getByText(value).props.style);
    try {
      const weight = style(text.text).fontWeight;
      const link = 'https://example.org';
      await screen.rerender(row({ ...text, text: link }));
      expect(style(link).fontWeight).toBe(weight);
      expect(style(link).color).toBe(recordInk);
      for (const type of ['File', 'Group', 'Image'] as const) {
        const item = {
          ...text,
          type,
          text: type === 'Image' ? 'photo.png' : 'report.zip',
          hasData: true,
        };
        const layout = type === 'Image' ? 'list' : undefined;
        await screen.rerender(row(item, layout));
        expect(style(item.text).fontWeight).toBe(weight);
        expect(style(item.text).color).toBe(recordSecondary);
        await screen.rerender(row({ ...item, title: '标题' }, layout));
        expect(style('标题')).toMatchObject({ fontWeight: '600', color: recordInk });
        expect(style(item.text).color).toBe(textTertiary);
        await screen.rerender(row({ ...item, fileUri: 'file:///local' }, layout));
        expect(style(item.text).fontWeight).toBe(weight);
        expect(style(item.text).color).toBe(recordInk);
      }
    } finally {
      mockTheme = createTheme('light', 'light');
      await screen.unmount();
    }
  }
);

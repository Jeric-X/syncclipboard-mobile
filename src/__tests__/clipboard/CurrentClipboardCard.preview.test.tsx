import { act, render, userEvent, fireEvent } from '@testing-library/react-native';
import { hostNode, hostNodes } from '../helpers/renderer';
import { createTheme } from '@/theme';
import { lightColors, darkColors } from '@/theme/colors';
import { createHistoryItem } from '@/types/clipboard';
import { Linking, StyleSheet } from 'react-native';
import { historyService } from '@/services/history/HistoryService';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { shareAsync } from 'expo-sharing';
import { resetSharingState } from 'native-util';
import { saveContentDataToDirectory } from '@/utils/clipboard/clipboardContentUtils';
import type { ProgressInfo } from '@/types/progress';
import { CurrentClipboardCard } from '@/components/CurrentClipboardCard';
import { ClipboardBadge } from '@/components/ClipboardBadge';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
let mockColors = lightColors;
let mockTemplate = 'blue';
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: { colors: mockColors }, selectedTemplate: { id: mockTemplate } }),
}));
jest.mock('@/stores', () => ({ useSettingsStore: () => ({}) }));
const mockShowMessage = jest.fn();
jest.mock('@/stores/messageStore', () => ({
  useMessageStore: () => ({ showMessage: mockShowMessage }),
}));
jest.mock('@/services/history/HistoryService', () => ({
  historyService: { setStarred: jest.fn() },
}));
jest.mock('@/services/clipboard/LocalClipboard', () => ({
  localClipboard: { readTextFromFileUri: jest.fn() },
}));
jest.mock('@/components/ClipboardTypeIcon', () => ({ ClipboardTypeIcon: 'Icon' }));
jest.mock('@/components/TopRightMenu', () => ({ TopRightMenu: 'Menu' }));
jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('@/utils', () => ({
  formatFileSize: (bytes: number) => String(bytes),
}));
jest.mock('expo-sharing', () => ({ shareAsync: jest.fn() }));
jest.mock('native-util', () => ({ resetSharingState: jest.fn() }));
jest.mock('expo-intent-launcher', () => ({}));
jest.mock('@/i18n', () => ({ t: (key: string) => key }));
jest.mock('@/utils/fileActions', () => ({
  ...jest.requireActual('@/utils/fileActions'),
  pickSaveDirectory: async () => 'file:///dest',
}));
jest.mock('@/utils/clipboard/clipboardContentUtils', () => ({
  saveContentDataToDirectory: jest.fn(),
}));

it('首页满一小时后显示时分，跨日保留日期', async () => {
  const timestamp = new Date(2026, 11, 17, 22, 40).getTime();
  jest.useFakeTimers({ now: timestamp + 3_599_999 });
  const screen = await render(
    <CurrentClipboardCard
      clipboard={{ type: 'Text', text: 'example', timestamp, hasData: false }}
      onPreviewImage={jest.fn()}
    />
  );
  try {
    expect(screen.getByText(/common.timeMinutesAgo/)).toBeOnTheScreen();
    await act(async () => jest.advanceTimersByTime(1));
    expect(screen.getByText('common.typeText · 22:40')).toBeOnTheScreen();
    await act(async () => jest.advanceTimersByTime(20 * 60_000));
    const date = new Date(timestamp).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    expect(screen.getByText(`common.typeText · ${date}`)).toBeOnTheScreen();
  } finally {
    await screen.unmount();
    jest.useRealTimers();
  }
});

it('剪贴板徽标由文本切到图片时外框明确无填充', async () => {
  const card = (type: 'Text' | 'Image') => (
    <ClipboardBadge item={{ type, text: 'example' }} compact />
  );
  const screen = await render(card('Text'));
  await screen.rerender(card('Image'));
  const frame = hostNode(screen, 'RNSVGRect');
  expect(frame.props.fill).toBeNull();
  expect(frame.props.propList).toContain('fill');
});

it('首页横向长图按比例收缩，同一路径换图时不沿用旧比例', async () => {
  const card = (localClipboardHash: string) => (
    <CurrentClipboardCard
      clipboard={{
        type: 'Image',
        text: '',
        fileUri: 'file:///image.png',
        hasData: true,
        localClipboardHash,
      }}
      onPreviewImage={jest.fn()}
    />
  );
  const screen = await render(card('wide'));
  const image = () => hostNode(screen, 'Image');
  const load = (width: number, height: number) =>
    fireEvent(image(), 'load', { nativeEvent: { source: { width, height } } });
  await load(2400, 200);
  expect(image()).toHaveStyle({ width: '100%', maxWidth: '100%', aspectRatio: 12, maxHeight: 210 });
  expect(StyleSheet.flatten(image().props.style).height).toBeUndefined();

  await screen.rerender(card('portrait'));
  expect(image()).not.toHaveStyle({ aspectRatio: 12 });
  await load(600, 1200);
  expect(image()).toHaveStyle({ aspectRatio: 0.5, maxHeight: 210, alignSelf: 'center' });
});

it('收藏按对应记录和当前选中状态写入，记录已移除时提示变更', async () => {
  const clipboard = { type: 'Text' as const, profileHash: 'test', text: '内容', hasData: false };
  const item = createHistoryItem({ ...clipboard, timestamp: 1 });
  const card = (record?: typeof item) => (
    <CurrentClipboardCard clipboard={clipboard} record={record} onPreviewImage={jest.fn()} />
  );
  const screen = await render(card());
  expect(screen.queryByText('history.tabStarred')).toBeNull();
  jest.mocked(historyService.setStarred).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await screen.rerender(card(item));
  await fireEvent.press(
    screen.getByRole('button', { name: 'history.tabStarred', selected: false })
  );
  expect(historyService.setStarred).toHaveBeenLastCalledWith(['test'], true);
  await screen.rerender(card({ ...item, starred: true }));
  await fireEvent.press(screen.getByRole('button', { name: 'history.tabStarred', selected: true }));
  expect(historyService.setStarred).toHaveBeenLastCalledWith(['test'], false);
  expect(mockShowMessage).toHaveBeenCalledWith('history.changed', 'error');
});

it('远程文本的复制固定在最右侧，行宽不足时只折叠链接、分享和分词', async () => {
  const clipboard = {
    type: 'Text' as const,
    profileHash: 'link',
    text: 'https://example.com',
    hasData: false,
  };
  const record = createHistoryItem({ ...clipboard, timestamp: 1, starred: true });
  const screen = await render(
    <CurrentClipboardCard
      isRemote
      clipboard={clipboard}
      record={record}
      onWordPick={jest.fn()}
      onCopy={jest.fn()}
      onPreviewImage={jest.fn()}
    />
  );
  const button = (name: string) => screen.getByRole('button', { name });
  const row = button('clipboard.openLink').parent!;
  const layout = (width: number) => ({ nativeEvent: { layout: { width } } });
  const menuIds = () =>
    hostNode(screen, 'Menu').props.items.map((action: { id: string }) => action.id);
  expect(screen.getAllByRole('button').at(-1)).toBe(button('common.copy'));
  await fireEvent(row, 'layout', layout(136));
  await fireEvent(button('clipboard.openLink'), 'layout', layout(80));
  await fireEvent(button('clipboard.share'), 'layout', layout(52));
  await fireEvent(button('clipboard.wordPick'), 'layout', layout(52));
  expect(button('clipboard.openLink')).toBeOnTheScreen();
  expect(menuIds()).toEqual(['share', 'wordPick']);
  await fireEvent(row, 'layout', layout(184));
  expect(button('clipboard.share')).toBeOnTheScreen();
  expect(menuIds()).toEqual(['wordPick']);
  expect(button('history.tabStarred')).toBeOnTheScreen();
  expect(button('common.copy')).toBeOnTheScreen();
  await fireEvent(row, 'layout', layout(212));
  expect(hostNodes(screen, 'Menu')).toHaveLength(0);
  expect(button('clipboard.share')).toBeOnTheScreen();
  await fireEvent(row, 'layout', layout(96));
  expect(menuIds()).toEqual(['openLink', 'share', 'wordPick']);
  expect(button('common.copy')).toBeOnTheScreen();
  expect(button('history.tabStarred')).toBeOnTheScreen();
  const previousCopy = button('common.copy');
  await screen.rerender(
    <CurrentClipboardCard
      isRemote
      clipboard={{ ...clipboard, profileHash: 'next', text: 'https://example.com/next' }}
      onWordPick={jest.fn()}
      onCopy={jest.fn()}
      onPreviewImage={jest.fn()}
    />
  );
  expect(hostNodes(screen, 'Menu')).toHaveLength(0);
  expect(button('common.copy')).not.toBe(previousCopy);
});

it('远程图片下载完成后以普通按钮分享和复制当前文件', async () => {
  const onCopy = jest.fn();
  const image = { type: 'Image' as const, fileName: 'sample.png', text: '', hasData: true };
  const card = (fileUri?: string, hideCopy = false) => (
    <CurrentClipboardCard
      isRemote
      hideCopy={hideCopy}
      clipboard={{ ...image, fileUri }}
      onAction={jest.fn()}
      onCopy={onCopy}
      onPreviewImage={jest.fn()}
    />
  );
  const screen = await render(card());
  const button = (name: string) => screen.getByRole('button', { name });
  const primary = { backgroundColor: lightColors.remoteActionFill };
  expect(button('clipboard.download')).toHaveStyle(primary);
  const uri = 'file:///sample.png';
  await screen.rerender(card(uri));
  expect(StyleSheet.flatten(button('common.copy').props.style).backgroundColor).toBeUndefined();
  expect(StyleSheet.flatten(button('clipboard.share').props.style).backgroundColor).toBeUndefined();
  expect(screen.getByText('clipboard.share')).toHaveStyle({ color: lightColors.textSecondary });
  await fireEvent.press(button('clipboard.share'));
  expect(shareAsync).toHaveBeenCalledWith(uri, expect.anything());
  expect(onCopy).not.toHaveBeenCalled();
  await fireEvent.press(button('common.copy'));
  expect(onCopy).toHaveBeenCalledWith({ ...image, fileUri: uri });
  await screen.rerender(card(uri, true));
  expect(screen.queryByText('common.copy')).toBeNull();
  expect(button('clipboard.share')).toBeOnTheScreen();
});

it('长文本摘要的链接在下载后从完整附件打开', async () => {
  const text = 'https://example.com/part';
  const content = { type: 'Text' as const, text, hasData: true, fileName: 'long.txt' };
  const card = (fileUri?: string) => (
    <CurrentClipboardCard clipboard={{ ...content, fileUri }} isRemote onPreviewImage={jest.fn()} />
  );
  const screen = await render(card());
  expect(screen.queryByText('clipboard.openLink')).toBeNull();
  await screen.rerender(card('file:///long.txt'));
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  try {
    jest.mocked(localClipboard.readTextFromFileUri).mockResolvedValueOnce(text + '-two');
    await fireEvent.press(screen.getByText('clipboard.openLink'));
    expect(open).toHaveBeenCalledWith(text + '-two');
  } finally {
    open.mockRestore();
  }
});

it('远程长文本下载后才可分享，清理残留分享状态后仍发送完整文本附件', async () => {
  const content = { type: 'Text' as const, text: '摘要…', hasData: true, fileName: 'long.txt' };
  const card = (fileUri?: string) => (
    <CurrentClipboardCard isRemote clipboard={{ ...content, fileUri }} onPreviewImage={jest.fn()} />
  );
  const screen = await render(card());
  expect(screen.queryByText('clipboard.share')).toBeNull();
  await screen.rerender(
    <CurrentClipboardCard
      isRemote
      clipboard={{ type: 'Text', text: '', hasData: false }}
      onPreviewImage={jest.fn()}
    />
  );
  expect(screen.queryByText('clipboard.share')).toBeNull();
  await screen.rerender(card('file:///long.txt'));
  jest
    .mocked(shareAsync)
    .mockClear()
    .mockRejectedValueOnce(new Error('Another share request is being processed'));
  jest.mocked(resetSharingState).mockReturnValueOnce(true);
  await fireEvent.press(screen.getByText('clipboard.share'));
  expect(resetSharingState).toHaveBeenCalledTimes(1);
  expect(shareAsync).toHaveBeenCalledTimes(2);
  expect(shareAsync).toHaveBeenLastCalledWith(
    'file:///long.txt',
    expect.objectContaining({ mimeType: 'text/plain', UTI: 'public.plain-text' })
  );
});

it('limits a multiline attachment preview even when omitting an emoji leaves only 200 units', async () => {
  const text = 'a\n'.repeat(98) + 'a...';
  const screen = await render(
    <CurrentClipboardCard
      clipboard={{ type: 'Text', text, hasData: true }}
      onPreviewImage={jest.fn()}
    />
  );
  expect(screen.getByText(text, { normalizer: (value) => value }).props.numberOfLines).toBe(8);
});

it.each([
  [-1, 0, 0, 'common.cancel'],
  [-1, 132, 0, '132 · common.cancel'],
  [0.5, 132, 264, '50%  132 / 264'],
] as const)(
  'renders the Group download control for progress %s and %i bytes',
  async (progress, bytesTransferred, totalBytes, label) => {
    const onCancelAction = jest.fn();
    const screen = await render(
      <CurrentClipboardCard
        clipboard={{
          type: 'Group',
          text: '甲.txt\n乙.txt',
          fileName: 'group.zip',
          hasData: true,
        }}
        isRemote
        acting
        actionProgress={{ progress, bytesTransferred, totalBytes }}
        onAction={jest.fn()}
        onCancelAction={onCancelAction}
        onPreviewImage={jest.fn()}
      />
    );
    const button = screen.getByRole('button', { name: 'common.cancel' });
    expect(button).toHaveStyle({
      backgroundColor: lightColors.remoteActionFill,
      height: 43,
      borderRadius: 22,
      overflow: 'hidden',
    });
    const widths = hostNodes(screen, 'View').map(
      (view) => StyleSheet.flatten(view.props.style)?.width
    );
    if (progress >= 0) {
      expect(widths).toContain('50%');
    } else {
      expect(widths).not.toContain('-100%');
    }
    expect(button).toHaveAccessibilityValue({ text: label });
    if (bytesTransferred) {
      const size = totalBytes ? '132 / 264' : '132';
      expect(screen.getByText(`common.typeFile · ${size} · common.timeJustNow`)).toBeOnTheScreen();
    }
    const caption = progress >= 0 ? '50%' : 'common.cancel';
    await fireEvent.press(screen.getByText(caption));
    expect(onCancelAction).toHaveBeenCalledTimes(1);
  }
);

it('本地上传占用原按钮，取消后即使残留进度也恢复字符数和上传操作', async () => {
  const onAction = jest.fn();
  const onCancelAction = jest.fn();
  const card = (acting: boolean) => (
    <CurrentClipboardCard
      clipboard={{ type: 'Text', text: '示例', fileSize: 2, hasData: false }}
      onPreviewImage={jest.fn()}
      onAction={onAction}
      onCancelAction={onCancelAction}
      acting={acting}
      actionProgress={{ progress: 0.5, bytesTransferred: 132, totalBytes: 264 }}
    />
  );
  const screen = await render(card(false));
  const upload = () => screen.getByRole('button', { name: 'clipboard.upload' });
  const row = upload().parent;
  await screen.rerender(card(true));
  expect(screen.getByText('common.typeText · 132 / 264 · common.timeJustNow')).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'history.cancelUpload' }).parent).toBe(row);
  await fireEvent.press(screen.getByText('50%'));
  expect(onCancelAction).toHaveBeenCalledTimes(1);
  expect(onAction).not.toHaveBeenCalled();
  await screen.rerender(card(false));
  expect(
    screen.getByText('common.typeText · history.characters · common.timeJustNow')
  ).toBeOnTheScreen();
  await fireEvent.press(upload());
  expect(onAction).toHaveBeenCalledTimes(1);
});

it('文件组解压总量未知时不绘制负宽度，进度可计算后显示百分比并能取消', async () => {
  let report!: (info: ProgressInfo) => void;
  let signal!: AbortSignal;
  jest.mocked(saveContentDataToDirectory).mockImplementationOnce(
    (_content, _directory, abortSignal, onProgress) =>
      new Promise<void>((_resolve, reject) => {
        report = onProgress!;
        signal = abortSignal!;
        signal.addEventListener('abort', () =>
          reject(Object.assign(new Error(), { name: 'AbortError' }))
        );
      })
  );
  const screen = await render(
    <CurrentClipboardCard
      clipboard={{ type: 'Group', text: 'a.txt', fileUri: 'file:///group.zip', hasData: true }}
      onPreviewImage={jest.fn()}
    />
  );
  const widths = () =>
    hostNodes(screen, 'View').map((view) => StyleSheet.flatten(view.props.style)?.width);
  await userEvent.press(screen.getByText('clipboard.save'));
  await act(async () => report({ progress: -1, totalBytes: 0, bytesTransferred: 0 }));
  expect(screen.getByText('clipboard.saving')).toBeOnTheScreen();
  expect(widths()).not.toContain('-100%');
  await act(async () => report({ progress: 0.5, totalBytes: 100, bytesTransferred: 50 }));
  expect(widths()).toContain('50%');
  await fireEvent.press(screen.getByText(/50%/));
  expect(signal.aborted).toBe(true);
});

it.each([lightColors, darkColors])(
  '内置蓝色在首页突出传输操作或已就绪的远程文本复制，展示标题和标签 %#',
  async (colors) => {
    mockColors = { ...colors, recordTagFill: '#FFFFFF', recordTag: '#000000' };
    const text = 'https://example.com';
    const clipboard = { type: 'Text' as const, text, hasData: false };
    const record = createHistoryItem({
      ...clipboard,
      title: '设计资料',
      tags: ['设计'],
      profileHash: 'sample',
      timestamp: 1,
    });
    const props = {
      clipboard,
      record,
      onWordPick: jest.fn(),
      onPreviewImage: jest.fn(),
      onAction: jest.fn(),
      onCopy: jest.fn(),
    };
    const screen = await render(<CurrentClipboardCard {...props} />);
    const button = (name: string) => screen.getByRole('button', { name });
    const capsule = { height: 43, borderRadius: 22 };
    const primary = { ...capsule, backgroundColor: colors.remoteActionFill };
    try {
      expect(screen.getByRole('header')).toHaveStyle({ color: colors.primaryMuted });
      expect(screen.getByText('设计资料')).toBeOnTheScreen();
      expect(screen.getByText('设计')).toBeOnTheScreen();
      expect(button('clipboard.upload')).toHaveStyle(primary);
      expect(screen.getByText('clipboard.upload')).toHaveStyle({ color: colors.remoteActionText });
      expect(screen.getByText('clipboard.openLink')).toHaveStyle({ color: colors.textSecondary });
      await screen.rerender(<CurrentClipboardCard {...props} isRemote />);
      expect(button('common.copy')).toHaveStyle(primary);
      expect(screen.getByText('common.copy')).toHaveStyle({ color: colors.remoteActionText });
      await fireEvent.press(button('common.copy'));
      expect(props.onCopy).toHaveBeenCalledWith(clipboard);
      expect(screen.getByText('clipboard.wordPick')).toHaveStyle({ color: colors.textSecondary });
      const longText = { ...clipboard, hasData: true, fileName: 'text.txt' };
      await screen.rerender(<CurrentClipboardCard {...props} isRemote clipboard={longText} />);
      expect(button('clipboard.download')).toHaveStyle(primary);
      expect(screen.queryByText('common.copy')).toBeNull();
      const downloaded = { ...longText, fileUri: 'file:///text.txt' };
      await screen.rerender(<CurrentClipboardCard {...props} isRemote clipboard={downloaded} />);
      expect(button('common.copy')).toHaveStyle(primary);
      expect(screen.queryByText('clipboard.download')).toBeNull();
      await screen.rerender(
        <CurrentClipboardCard {...props} isRemote clipboard={downloaded} hideCopy />
      );
      expect(screen.queryByText('common.copy')).toBeNull();
    } finally {
      mockColors = lightColors;
      await screen.unmount();
    }
  }
);

it.each(['light', 'dark'] as const)(
  '青绿主题收藏星标与背景可区分，上传按钮保留填充色（%s）',
  async (mode) => {
    const { colors } = createTheme(mode, mode, 'teal');
    mockTemplate = 'teal';
    mockColors = colors;
    const clipboard = {
      type: 'Text' as const,
      text: 'sample',
      hasData: false,
      profileHash: 'sample',
    };
    try {
      const screen = await render(
        <CurrentClipboardCard
          clipboard={clipboard}
          record={createHistoryItem({ ...clipboard, timestamp: 1, starred: true })}
          onPreviewImage={jest.fn()}
          onAction={jest.fn()}
        />
      );
      const favorite = screen.getByRole('button', { name: 'history.tabStarred', selected: true });
      expect(StyleSheet.flatten(favorite.props.style).backgroundColor).toBeUndefined();
      expect(screen.getByText('clipboard.share')).toHaveStyle({ color: colors.textSecondary });
      const upload = screen.getByRole('button', { name: 'clipboard.upload' });
      expect(upload).toHaveStyle({ backgroundColor: colors.remoteActionFill });
    } finally {
      mockTemplate = 'blue';
      mockColors = lightColors;
    }
  }
);

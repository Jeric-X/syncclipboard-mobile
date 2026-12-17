import { act, fireEvent, render } from '@testing-library/react-native';
import { AccentPickerScreen } from '@/screens/settings/AccentPicker';
import { createTheme } from '@/theme';
import { hostNodes } from '../helpers/renderer';

const mockBack = jest.fn();
const mockSetAccent = jest.fn();
jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({ goBack: mockBack }) }));
jest.mock('react-native-feather', () => ({
  Clock: 'Clock',
  Star: 'Star',
  ChevronRight: 'ChevronRight',
  Edit3: 'Edit3',
}));
jest.mock('@/components/BottomSheetOverlay', () => ({ BottomSheetOverlay: 'Overlay' }));
beforeEach(() => {
  mockSetAccent.mockClear();
  mockBack.mockClear();
  mockAccent = '#FF0000';
});
let mockAccent = '#FF0000';
const mockTheme = createTheme('light', 'light');
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    theme: mockTheme,
    accent: mockAccent,
    setAccent: mockSetAccent,
    autoOptimizeAccent: true,
  }),
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it('调色盘和色相条拖出边界后沿边移动，重新进入时继续跟手', async () => {
  const screen = await render(<AccentPickerScreen />);
  const [plane, hue] = hostNodes(screen, 'View').filter((view) => view.props.onResponderGrant);
  const hex = () => screen.getByLabelText('HEX').props.value;
  const start = async (view: typeof plane) => {
    await act(async () => {
      view.props.onLayout({ nativeEvent: { layout: { width: 200, height: 100 } } });
    });
    await act(async () => {
      view.props.onResponderGrant({
        nativeEvent: { pageX: 120, pageY: 450, locationX: 100, locationY: 50 },
      });
    });
  };
  const move = async (view: typeof plane, pageX: number, pageY: number) => {
    await act(async () => {
      view.props.onResponderMove({ nativeEvent: { pageX, pageY, locationX: 0, locationY: 100 } });
    });
  };
  await start(plane);
  await move(plane, 120, 380);
  expect(hex()).toBe('FF8080');
  await move(plane, 260, 380);
  expect(hex()).toBe('FF0000');
  await move(plane, 220, 450);
  expect(hex()).toBe('800000');
  await start(hue);
  await move(hue, 120, 530);
  expect(hex()).toBe('008080');
  await move(hue, 10, 450);
  expect(hex()).toBe('800000');
});

it('主题色预览跟随输入和明暗切换，只有保存时应用原色并返回', async () => {
  const screen = await render(<AccentPickerScreen />);
  const hex = screen.getByLabelText('HEX');
  await fireEvent.changeText(hex, '#6bb2ff');
  const expected = (mode: 'dark' | 'light') => {
    const c = createTheme('auto', mode, '#6BB2FF', true).colors;
    for (const value of [
      c.localActionFill,
      c.localActionText,
      c.remoteActionFill,
      c.remoteActionText,
      c.tabBarActive,
      c.recordTag,
      c.recordLens,
      c.recordImage,
      c.recordLink,
      c.recordFile,
    ]) {
      expect(screen.getAllByText(value.toUpperCase()).length).toBeGreaterThan(0);
    }
  };
  expected('light');
  await fireEvent.press(screen.getByText('settings.accentPreview.dark'));
  expected('dark');
  expect(mockSetAccent).not.toHaveBeenCalled();
  expect(mockBack).not.toHaveBeenCalled();
  const save = screen.getByRole('button', { name: 'common.save' });
  await fireEvent.changeText(hex, '#6bb');
  expect(save).toBeDisabled();
  await fireEvent.changeText(hex, '6bb2ff');
  await fireEvent.press(save);
  expect(mockSetAccent).toHaveBeenCalledWith('#6BB2FF', {});
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it('单击色值按用途编辑，能恢复主题值，最后统一保存', async () => {
  mockAccent = 'blue';
  const screen = await render(<AccentPickerScreen />);
  const open = async (name: string) => fireEvent.press(screen.getByRole('button', { name }));
  const dismiss = async () =>
    act(async () => {
      hostNodes(screen, 'Overlay')[0].props.onDismiss();
    });
  const apply = async (hex: string) => {
    await fireEvent.changeText(screen.getAllByLabelText('HEX')[1], hex);
    await open('settings.accentPreview.apply');
    await dismiss();
  };
  await open('history.tabStarred');
  await apply('C100FF');
  expect(screen.getByText('#C100FF')).toBeOnTheScreen();
  await open('history.tabStarred');
  await open('settings.accentPreview.follow');
  await dismiss();
  expect(screen.queryByText('#C100FF')).toBeNull();
  await open('settings.accentPreview.local · settings.accentPreview.label');
  await apply('#F5F6F7');
  await fireEvent.press(screen.getByText('settings.accentPreview.dark'));
  await open('common.typeImage');
  await apply('012345');
  await open('settings.accentPreview.category · settings.accentPreview.background');
  await apply('11AA3344');
  expect(mockSetAccent).not.toHaveBeenCalled();
  await open('common.save');
  expect(mockSetAccent).toHaveBeenCalledWith('#007AFF', {
    light: { localActionText: '#F5F6F7' },
    dark: { recordImage: '#012345', recordLens: '#11AA3344' },
  });
});

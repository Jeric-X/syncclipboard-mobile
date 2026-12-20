import { act, fireEvent, render } from '@testing-library/react-native';
import { AccentPickerScreen } from '@/screens/settings/AccentPicker';
import { createTheme } from '@/theme';
import { hostNodes } from '../helpers/renderer';

import { Alert } from 'react-native';

const mockBack = jest.fn();
const mockDispatch = jest.fn();
const mockNavigation = { goBack: mockBack, dispatch: mockDispatch, setOptions: jest.fn() };
const headerSave = () => mockNavigation.setOptions.mock.lastCall?.[0].headerRight();
const pressSave = () =>
  act(async () => {
    headerSave().props.onPress();
  });
const action = { type: 'GO_BACK' };
type ExitCallback = (event: { data: { action: typeof action } }) => void;
let mockPreventRemove: ExitCallback | undefined;

const mockChangeTemplate = jest.fn();
jest.mock('expo-crypto', () => ({ randomUUID: () => 'new-id' }));
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: mockParams }),
  useNavigation: () => mockNavigation,
  usePreventRemove: (enabled: boolean, handler: ExitCallback) => {
    mockPreventRemove = enabled ? handler : undefined;
  },
}));
jest.mock('react-native-feather', () => ({
  Clock: 'Clock',
  Star: 'Star',
  ChevronRight: 'ChevronRight',
}));
jest.mock('@/components/BottomSheetOverlay', () => ({ BottomSheetOverlay: 'Overlay' }));
beforeEach(() => {
  mockChangeTemplate.mockClear().mockResolvedValue(true);
  mockDispatch.mockClear();
  mockNavigation.setOptions.mockClear();
  mockPreventRemove = undefined;
  mockBack.mockClear();
  mockParams = { kind: 'new' };
});
let mockParams: { kind: string; id?: string } = { kind: 'new' };
const mockSource = {
  id: 'source',
  name: 'Lagoon',
  base: '#226655',
  overrides: { light: { localActionFill: '#EEDDAA' }, dark: { recordFile: '#DDEEAA' } },
};
const mockTheme = createTheme('light', 'light');
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    theme: mockTheme,
    changeTemplate: mockChangeTemplate,
    library: { selected: 'blue', custom: [mockSource] },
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
  await fireEvent.changeText(screen.getByLabelText('HEX'), 'FF0000');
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

it('主题色预览跟随输入和明暗切换，右上角保存最新色值并返回', async () => {
  const screen = await render(<AccentPickerScreen />);
  const hex = screen.getByLabelText('HEX');
  await fireEvent.changeText(hex, '#6bb2ff');
  const expected = (mode: 'dark' | 'light') => {
    const c = createTheme('auto', mode, '#6BB2FF').colors;
    for (const value of [
      c.primaryMuted,
      c.outlineActionFill,
      c.outlineActionText,
      c.localActionFill,
      c.localActionText,
      c.remoteActionFill,
      c.remoteActionText,
      c.tabBarActive,
      c.recordLine,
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
  expect(mockChangeTemplate).not.toHaveBeenCalled();
  expect(mockBack).not.toHaveBeenCalled();
  expect(headerSave().props.children.props.children).toBe('common.save');
  await fireEvent.changeText(hex, '#6bb');
  expect(headerSave().props.disabled).toBe(true);
  await fireEvent.changeText(hex, '6bb2ff');
  expect(headerSave().props.disabled).toBe(false);
  await pressSave();
  expect(mockChangeTemplate).toHaveBeenCalledWith({
    type: 'save',
    item: expect.objectContaining({ id: 'new-id', base: '#6BB2FF', overrides: {} }),
  });
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it('单击色值按用途编辑，能恢复主题值，最后统一保存', async () => {
  mockParams = { kind: 'copy', id: 'blue' };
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
  await open('settings.accentPreview.buttonStyle1 · settings.accentPreview.label');
  await apply('#F5F6F7');
  await open('settings.accentPreview.buttonStyle2 · settings.accentPreview.background');
  await apply('#CADDEE');
  await open('settings.accentPreview.buttonStyle3 · settings.accentPreview.label');
  await apply('#123456');
  await open('settings.accentPreview.divider');
  await apply('#ABCD12');
  await fireEvent.press(screen.getByText('settings.accentPreview.dark'));
  expect(screen.queryByText('#ABCD12')).toBeNull();
  await open('common.typeImage');
  await apply('012345');
  await open('settings.accentPreview.category · settings.accentPreview.background');
  await apply('11AA3344');
  expect(mockChangeTemplate).not.toHaveBeenCalled();
  expect(mockPreventRemove).toBeDefined();
  await pressSave();
  expect(mockChangeTemplate).toHaveBeenCalledWith({
    type: 'save',
    item: expect.objectContaining({
      id: 'new-id',
      base: 'blue',
      overrides: {
        light: {
          localActionText: '#F5F6F7',
          remoteActionFill: '#CADDEE',
          outlineActionText: '#123456',
          recordLine: '#ABCD12',
        },
        dark: { recordImage: '#012345', recordLens: '#11AA3344' },
      },
    }),
  });
});

it('分割线可直接确认预览色以统一不同默认色，关闭或恢复跟随主题时不覆盖', async () => {
  mockParams = { kind: 'copy', id: 'teal' };
  const screen = await render(<AccentPickerScreen />);
  const press = async (name: string) =>
    fireEvent.press(screen.getByRole('button', { name: 'settings.accentPreview.' + name }));
  const dismiss = async () => act(async () => hostNodes(screen, 'Overlay')[0].props.onDismiss());

  await press('divider');
  await act(async () => hostNodes(screen, 'Overlay')[0].props.onRequestClose());
  await dismiss();
  expect(mockPreventRemove).toBeUndefined();

  await press('divider');
  await press('apply');
  await dismiss();
  expect(mockPreventRemove).toBeDefined();

  await press('divider');
  await press('follow');
  await dismiss();
  expect(mockPreventRemove).toBeUndefined();
});

it('从用户模板复制会保留两套单项值，空名称和重复名称不能覆盖来源', async () => {
  mockParams = { kind: 'copy', id: 'source' };
  const screen = await render(<AccentPickerScreen />);
  const name = screen.getByLabelText('settings.templates.name');
  await fireEvent.changeText(name, '   ');
  expect(headerSave().props.disabled).toBe(true);
  await fireEvent.changeText(name, ' lagoon ');
  expect(headerSave().props.disabled).toBe(true);
  await fireEvent.changeText(name, 'Forest');
  await fireEvent.changeText(screen.getByLabelText('HEX'), '#778833');
  expect(headerSave().props.disabled).toBe(false);
  await pressSave();
  expect(mockChangeTemplate).toHaveBeenCalledWith({
    type: 'save',
    item: { id: 'new-id', name: 'Forest', base: '#778833', overrides: mockSource.overrides },
  });
  expect(mockSource.base).toBe('#226655');
});
it('编辑用户模板时沿用模板标识', async () => {
  mockParams = { kind: 'edit', id: 'source' };
  const screen = await render(<AccentPickerScreen />);
  await fireEvent.changeText(screen.getByLabelText('settings.templates.name'), 'Lake');
  await pressSave();
  expect(mockChangeTemplate).toHaveBeenCalledWith({
    type: 'save',
    item: { ...mockSource, name: 'Lake' },
  });
});

it('未改动、仅切换预览或改回原值不拦截，名称或基色修改后可放弃或保存再返回', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    const screen = await render(<AccentPickerScreen />);
    expect(mockPreventRemove).toBeUndefined();
    await fireEvent.press(screen.getByText('settings.accentPreview.dark'));
    expect(mockPreventRemove).toBeUndefined();
    const name = screen.getByLabelText('settings.templates.name');
    const original = name.props.value;
    await fireEvent.changeText(name, 'Custom');
    expect(mockPreventRemove).toBeDefined();
    await fireEvent.changeText(name, original);
    expect(mockPreventRemove).toBeUndefined();
    await fireEvent.changeText(screen.getByLabelText('HEX'), '778899');
    mockPreventRemove!({ data: { action } });
    const buttons = alert.mock.calls[0][2]!;
    expect(buttons.map((item) => item.text)).toEqual([
      'history.discardChanges',
      'common.save',
      'common.cancel',
    ]);
    expect(buttons[2].style).toBe('cancel');
    buttons[2].onPress?.();
    expect(mockDispatch).not.toHaveBeenCalled();
    expect(mockChangeTemplate).not.toHaveBeenCalled();
    expect(mockPreventRemove).toBeDefined();
    buttons[0].onPress?.();
    expect(mockDispatch).toHaveBeenCalledWith(action);
    mockDispatch.mockClear();
    await act(async () => {
      buttons[1].onPress?.();
    });
    expect(mockChangeTemplate).toHaveBeenCalledTimes(1);
    expect(mockDispatch).toHaveBeenCalledWith(action);
    expect(mockPreventRemove).toBeUndefined();
  } finally {
    alert.mockRestore();
  }
});

it('单项颜色编辑中关闭面板会拦截，放弃后模板无修改，保存失败后继续拦截', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    const screen = await render(<AccentPickerScreen />);
    await fireEvent.press(screen.getByText('history.tabStarred'));
    await fireEvent.changeText(screen.getAllByLabelText('HEX')[1], '44AA11');
    await act(async () => hostNodes(screen, 'Overlay')[0].props.onRequestClose());
    const buttons = alert.mock.calls[0][2]!;
    expect(buttons.map((item) => item.text)).toEqual([
      'history.discardChanges',
      'common.save',
      'common.cancel',
    ]);
    await act(async () => {
      buttons[0].onPress?.();
    });
    await act(async () => hostNodes(screen, 'Overlay')[0].props.onDismiss());
    expect(mockPreventRemove).toBeUndefined();
    await fireEvent.changeText(screen.getByLabelText('HEX'), 'AAB');
    mockPreventRemove!({ data: { action } });
    const invalid = alert.mock.calls[1][2]!;
    expect(invalid).toHaveLength(3);
    invalid[1].onPress?.();
    expect(alert).toHaveBeenLastCalledWith('settings.templates.invalidColor');
    expect(mockChangeTemplate).not.toHaveBeenCalled();
    expect(mockDispatch).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('HEX'), 'AA3344');
    mockChangeTemplate.mockResolvedValueOnce(false);
    await pressSave();
    expect(alert).toHaveBeenLastCalledWith('settings.templates.failed');
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockPreventRemove).toBeDefined();
  } finally {
    alert.mockRestore();
  }
});

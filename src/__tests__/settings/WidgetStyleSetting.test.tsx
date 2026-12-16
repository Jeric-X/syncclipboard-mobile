import { fireEvent, render } from '@testing-library/react-native';
import { NavigationOverlayHost } from '@/components/NavigationOverlay';
import { WidgetStyleSetting } from '@/screens/settings/WidgetStyleSetting';
import { setWidgetStyle } from 'native-util';

jest.mock('native-util', () => ({
  getWidgetAppearance: () => ({
    style: 'lake',
    artworkRoot: 'file:///widgets/',
    simplifiedChinese: true,
  }),
  setWidgetStyle: jest.fn(),
}));
jest.mock('expo-image', () => ({ Image: 'Image', useImage: (uri: string) => uri }));
jest.mock('react-native-feather', () => ({
  CheckCircle: 'CheckCircle',
  ChevronRight: 'ChevronRight',
}));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));

const save = jest.mocked(setWidgetStyle);
const showMessage = jest.fn();

function screen(covered = false) {
  return (
    <NavigationOverlayHost covered={covered}>
      <WidgetStyleSetting showMessage={showMessage} />
    </NavigationOverlayHost>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
});

it('预览和取消不刷新桌面，快捷操作期间隐藏样式选择器', async () => {
  const tree = await render(screen());
  await fireEvent.press(tree.getByText('settings.widgetStyle'));
  await fireEvent.press(tree.getByLabelText('settings.widgetStyles.blue'));
  expect(
    tree.getByRole('radio', { name: 'settings.widgetStyles.blue', checked: true })
  ).toBeVisible();
  await tree.rerender(screen(true));
  expect(tree.queryByText('settings.applyWidgetStyle')).toBeNull();
  await tree.rerender(screen());
  await fireEvent.press(tree.getByText('common.cancel'));
  expect(save).not.toHaveBeenCalled();
  expect(tree.getByText('settings.widgetStyles.lake')).toBeVisible();
});

it('确认后应用所选样式，保存失败时保留原值并提示错误', async () => {
  const tree = await render(screen());
  save.mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce(undefined);
  for (const expected of ['lake', 'blue']) {
    await fireEvent.press(tree.getByText('settings.widgetStyle'));
    await fireEvent.press(tree.getByLabelText('settings.widgetStyles.blue'));
    await fireEvent.press(tree.getByText('settings.applyWidgetStyle'));
    expect(tree.getByText(`settings.widgetStyles.${expected}`)).toBeVisible();
  }
  expect(showMessage).toHaveBeenCalledWith('Unavailable', 'error');
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenCalledWith('blue');
});

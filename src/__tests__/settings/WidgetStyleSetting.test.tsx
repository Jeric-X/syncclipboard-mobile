import { fireEvent, render } from '@testing-library/react-native';
import { WidgetStyleScreen } from '@/screens/settings/WidgetStyleSetting';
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
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));

it('保存失败显示横幅并保留选择，切换到其他样式后可重新选择', async () => {
  const save = jest.mocked(setWidgetStyle);
  save.mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue(undefined);
  const tree = await render(<WidgetStyleScreen />);
  await fireEvent.press(tree.getByLabelText('settings.widgetStyles.blue'));
  expect(tree.getByText('common.setFailed Unavailable')).toBeOnTheScreen();
  expect(
    tree.getByRole('radio', { name: 'settings.widgetStyles.blue', checked: true })
  ).toBeVisible();
  await fireEvent.press(tree.getByLabelText('settings.widgetStyles.blue'));
  await fireEvent.press(tree.getByLabelText('settings.widgetStyles.classic'));
  await fireEvent.press(tree.getByLabelText('settings.widgetStyles.blue'));
  expect(save.mock.calls).toEqual([['blue'], ['classic'], ['blue']]);
});

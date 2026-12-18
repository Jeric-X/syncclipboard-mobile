import { act, fireEvent, render } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { WidgetStyleScreen, WidgetStyleSetting } from '@/screens/settings/WidgetStyleSetting';
import { getWidgetAppearance, setWidgetStyle } from 'native-util';

jest.mock('native-util', () => ({
  getWidgetAppearance: jest.fn(() => ({
    style: 'lake',
    artworkRoot: 'file:///widgets/',
    simplifiedChinese: true,
  })),
  setWidgetStyle: jest.fn(),
}));
jest.mock('expo-image', () => ({ Image: 'Image', useImage: (uri: string) => uri }));
jest.mock('react-native-feather', () => ({
  CheckCircle: 'CheckCircle',
  ChevronRight: 'ChevronRight',
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));

const save = jest.mocked(setWidgetStyle);

afterEach(() => {
  jest.restoreAllMocks();
  save.mockReset();
});

it('保存失败恢复已选样式，允许留在当前页重试', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const tree = await render(<WidgetStyleScreen />);
  save
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce(undefined);
  await fireEvent.press(tree.getByLabelText('settings.widgetStyles.classic'));
  jest
    .mocked(getWidgetAppearance)
    .mockReturnValueOnce({ ...getWidgetAppearance(), style: 'classic' });
  await fireEvent.press(tree.getByLabelText('settings.widgetStyles.blue'));
  expect(alert).toHaveBeenCalledWith('common.setFailed', 'Unavailable');
  expect(
    tree.getByRole('radio', { name: 'settings.widgetStyles.classic', checked: true })
  ).toBeVisible();
  await fireEvent.press(tree.getByLabelText('settings.widgetStyles.blue'));
  expect(
    tree.getByRole('radio', { name: 'settings.widgetStyles.blue', checked: true })
  ).toBeVisible();
  expect(save).toHaveBeenCalledTimes(3);
  expect(save).toHaveBeenLastCalledWith('blue');
});

it('写入期间返回设置，完成后入口仍更新，重复点选不会并发写入', async () => {
  let finish!: () => void;
  save.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  const entry = <WidgetStyleSetting onPress={jest.fn()} />;
  const tree = await render(
    <>
      {entry}
      <WidgetStyleScreen />
    </>
  );
  await fireEvent.press(tree.getByLabelText('settings.widgetStyles.mist'));
  expect(save).toHaveBeenCalledWith('mist');
  expect(
    tree.getByRole('radio', { name: 'settings.widgetStyles.mist', checked: true })
  ).toBeVisible();
  await fireEvent.press(tree.getByLabelText('settings.widgetStyles.classic'));
  expect(save).toHaveBeenCalledTimes(1);
  await tree.rerender(<>{entry}</>);
  await act(async () => finish());
  expect(tree.getByText('settings.widgetStyles.mist')).toBeVisible();
});

it('原生端已写入但刷新失败时，显示已保存的样式并允许重试刷新', async () => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const tree = await render(
    <>
      <WidgetStyleSetting onPress={jest.fn()} />
      <WidgetStyleScreen />
    </>
  );
  save.mockRejectedValueOnce(new Error('Refresh failed')).mockResolvedValueOnce(undefined);
  jest
    .mocked(getWidgetAppearance)
    .mockReturnValueOnce({ ...getWidgetAppearance(), style: 'midnight' });
  await fireEvent.press(tree.getByLabelText('settings.widgetStyles.midnight'));
  expect(
    tree.getByRole('radio', { name: 'settings.widgetStyles.midnight', checked: true })
  ).toBeVisible();
  expect(tree.getAllByText('settings.widgetStyles.midnight')).toHaveLength(2);
  await fireEvent.press(tree.getByLabelText('settings.widgetStyles.midnight'));
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith('midnight');
});

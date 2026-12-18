import { fireEvent, render } from '@testing-library/react-native';
import { Linking } from 'react-native';
import i18n from '@/i18n';
import { AboutSettings } from '@/screens/settings/AboutSettings';

let mockEnableBuiltinUpdate = false;
jest.mock('@/constants', () => ({
  APP_VERSION: '1.0.0',
  get ENABLE_BUILTIN_UPDATE() {
    return mockEnableBuiltinUpdate;
  },
}));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('@/hooks/useUpdateDialog', () => ({ useUpdateDialog: () => ({}) }));
jest.mock('@/services/update', () => ({ updateService: {} }));
jest.mock('@/serviceState/UpdateState', () => ({ useUpdateServiceStore: () => ({}) }));
jest.mock('@/stores', () => ({ useSettingsStore: () => ({}) }));
jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: 'MaterialCommunityIcons' }));
jest.mock('react-native-feather', () => ({ ChevronDown: 'ChevronDown' }));

afterEach(() => {
  mockEnableBuiltinUpdate = false;
  jest.restoreAllMocks();
});

it.each([
  { language: 'zh', label: '隐私政策', url: 'https://syncclipboard.top/privacy', updates: false },
  {
    language: 'en',
    label: 'Privacy Policy',
    url: 'https://syncclipboard.top/en/privacy',
    updates: true,
  },
])('按应用语言打开官网隐私政策（$language）', async ({ language, label, url, updates }) => {
  mockEnableBuiltinUpdate = updates;
  await i18n.changeLanguage(language);
  const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const screen = await render(<AboutSettings showMessage={jest.fn()} />);
  await fireEvent.press(screen.getByText(label));
  expect(openURL).toHaveBeenCalledWith(url);
});

it('无法打开隐私政策时提示用户', async () => {
  await i18n.changeLanguage('zh');
  jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('No browser'));
  const showMessage = jest.fn();
  const screen = await render(<AboutSettings showMessage={showMessage} />);
  await fireEvent.press(screen.getByText('隐私政策'));
  expect(showMessage).toHaveBeenCalledWith('打开失败', 'error');
});

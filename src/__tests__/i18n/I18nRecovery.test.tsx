import { act, render, type RenderResult } from '@testing-library/react-native';
import { Text } from 'react-native';
import { I18nProvider } from '@/contexts/I18nContext';
import { initializeAppFoundation } from '@/services/AppFoundation';

jest.mock('@/services/AppFoundation', () => ({
  initializeAppFoundation: jest.fn(),
  isAppFoundationReady: () => false,
}));
jest.mock('expo-localization', () => ({ useLocales: () => [{ languageCode: 'en' }] }));
jest.mock('@/services/RuntimeLanguage', () => {
  const state = { language: 'zh', resolvedLanguage: 'zh', systemLanguage: 'en' };
  return {
    getRuntimeLanguageState: () => state,
    subscribeRuntimeLanguage: () => () => {},
    refreshRuntimeSystemLanguage: jest.fn().mockResolvedValue(undefined),
  };
});

let root: RenderResult;

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  (initializeAppFoundation as jest.Mock)
    .mockReset()
    .mockRejectedValueOnce(new Error('transient'))
    .mockResolvedValue(undefined);
});
afterEach(async () => {
  await root?.unmount();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('初始化瞬时失败后重试，已挂载的 UI 可以恢复', async () => {
  root = await render(
    <I18nProvider>
      <Text>就绪</Text>
    </I18nProvider>
  );
  expect(root.toJSON()).toBeNull();
  await act(() => jest.advanceTimersByTimeAsync(1100));
  expect(root.getByText('就绪')).toBeOnTheScreen();
  expect(initializeAppFoundation).toHaveBeenCalledTimes(2);
});

it('Provider 卸载后取消待执行的重试', async () => {
  root = await render(<I18nProvider>{null}</I18nProvider>);
  await root.unmount();
  await act(() => jest.advanceTimersByTimeAsync(1100));
  expect(initializeAppFoundation).toHaveBeenCalledTimes(1);
});

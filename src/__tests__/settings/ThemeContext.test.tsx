import { act, renderHook } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { useTheme } from '@/hooks/useTheme';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
}));

it('主题色优化默认开启，关闭后重启保留开关和原始颜色', async () => {
  const saved = new Map<string, string>();
  jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => saved.get(key) ?? null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {
    saved.set(key, value);
  });
  const mount = () => renderHook(useTheme, { wrapper: ThemeProvider });
  const first = await mount();
  expect(first.result.current.autoOptimizeAccent).toBe(true);
  await act(async () => {
    await first.result.current.setAccent('#6BB2FF', {
      light: { recordFavorite: '#A12342' },
      dark: { recordImage: '#AA4455' },
    });
    await first.result.current.setAutoOptimizeAccent(false);
  });
  expect(first.result.current.theme.colors.localActionFill).toBe('#6BB2FF');
  await first.unmount();
  const next = await mount();
  expect(next.result.current.accentOverrides).toEqual({
    light: { recordFavorite: '#A12342' },
    dark: { recordImage: '#AA4455' },
  });
  expect(next.result.current.autoOptimizeAccent).toBe(false);
  expect(next.result.current.theme.colors.tabBarActive).toBe('#6BB2FF');
  await act(async () => {
    await next.result.current.setAutoOptimizeAccent(true);
  });
  expect(next.result.current.theme.colors.localActionFill).not.toBe('#6BB2FF');
  expect(next.result.current.accent).toBe('#6BB2FF');

  await act(async () => {
    await next.result.current.setAccent('teal');
  });
  await next.unmount();
  const preset = await mount();
  expect(preset.result.current.accent).toBe('teal');
  expect(preset.result.current.theme.colors.recordFavorite).not.toBe('#A12342');
  expect(preset.result.current.customAccent).toBe('#6BB2FF');
  expect(preset.result.current.accentOverrides.light?.recordFavorite).toBe('#A12342');
  await act(async () => {
    await preset.result.current.setAccent(preset.result.current.customAccent!);
  });
  expect(preset.result.current.theme.colors.recordFavorite).toBe('#A12342');
});

import { act, render } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert, Text } from 'react-native';
import i18n from '@/i18n';
import { I18nProvider } from '@/contexts/I18nContext';
import { useI18n } from '@/hooks/useI18n';
import { initializeAppFoundation, setAppLanguage } from '@/services/AppFoundation';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
}));
jest.mock('expo-localization', () => ({
  getLocales: () => [{ languageCode: 'en' }],
  useLocales: () => [{ languageCode: 'en' }],
}));

it('UI 等待基础初始化，首次显示正确语言，多入口不重复初始化且切换共享', async () => {
  const seen: string[] = [];
  let selectLanguage!: ReturnType<typeof useI18n>['setLanguage'];
  function Content() {
    const { resolvedLanguage, setLanguage } = useI18n();
    selectLanguage = setLanguage;
    seen.push(resolvedLanguage);
    return <Text>{i18n.t('common.uploaded', { preview: 'abc' })}</Text>;
  }
  let resolveLanguage!: (language: string) => void;
  (AsyncStorage.getItem as jest.Mock).mockImplementation(
    () =>
      new Promise<string>((resolve) => {
        resolveLanguage = resolve;
      })
  );
  (AsyncStorage.setItem as jest.Mock).mockResolvedValue(undefined);
  await i18n.changeLanguage('en');
  const changeLanguage = jest.spyOn(i18n, 'changeLanguage');
  try {
    const root = await render(
      <I18nProvider>
        <Content />
      </I18nProvider>
    );
    expect(root.toJSON()).toBeNull();
    expect(seen).toEqual([]);
    const headless = initializeAppFoundation();
    await act(async () => {
      resolveLanguage('zh');
      await headless;
    });
    expect(root.getByText('已上传\nabc', { normalizer: (text) => text })).toBeTruthy();
    expect(seen.every((language) => language === 'zh')).toBe(true);
    const secondRoot = await render(
      <I18nProvider>
        <Content />
      </I18nProvider>
    );
    expect(secondRoot.getByText('已上传\nabc', { normalizer: (text) => text })).toBeTruthy();
    expect(AsyncStorage.getItem).toHaveBeenCalledTimes(1);
    expect(changeLanguage).toHaveBeenCalledTimes(1);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const logError = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
      await act(async () => {
        await selectLanguage('en');
      });
      expect(alert).toHaveBeenCalledWith('设置失败', '操作失败，请重试');
      expect(root.getByText('已上传\nabc', { normalizer: (text) => text })).toBeTruthy();
    } finally {
      alert.mockRestore();
      logError.mockRestore();
    }
    await act(async () => {
      await setAppLanguage('en');
    });
    expect(
      root.getByText(i18n.t('common.uploaded', { preview: 'abc' }), { normalizer: (text) => text })
    ).toBeTruthy();
    expect(secondRoot.toJSON()).toEqual(root.toJSON());
    await initializeAppFoundation();
    expect(i18n.language).toBe('en');
    expect(AsyncStorage.getItem).toHaveBeenCalledTimes(1);
    expect(changeLanguage).toHaveBeenCalledTimes(2);
  } finally {
    changeLanguage.mockRestore();
  }
});

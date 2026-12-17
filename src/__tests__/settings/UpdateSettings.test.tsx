import { render } from '@testing-library/react-native';
import { AboutSettings } from '@/screens/settings/AboutSettings';
import { LogsAndDebugSettings } from '@/screens/settings/LogsAndDebugSettings';
import { hostNodes } from '../helpers/renderer';

let mockEnabled = true;
jest.mock('@/constants', () => ({
  APP_VERSION: '1.2.3',
  get ENABLE_BUILTIN_UPDATE() {
    return mockEnabled;
  },
}));
jest.mock('@/components/settings', () => ({
  SettingsSection: 'SettingsSection',
  SettingItem: 'SettingItem',
  SettingAction: 'SettingAction',
  SettingDropdown: 'SettingDropdown',
  SettingSwitch: 'SettingSwitch',
}));
jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: 'MaterialCommunityIcons' }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh' } }),
}));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('@/hooks/useUpdateDialog', () => ({ useUpdateDialog: () => ({}) }));
jest.mock('@/hooks/useStatisticsRecords', () => ({ useStatisticsRecords: () => [] }));
jest.mock('@/stores', () => ({
  useSettingsStore: () => ({ config: { debugMode: true, autoCheckUpdate: true } }),
}));
jest.mock('@/serviceState/UpdateState', () => ({ useUpdateServiceStore: () => ({}) }));
jest.mock('@/services/update', () => ({}));
jest.mock('@/services/ConfigService', () => ({}));
jest.mock('@/services/clipboard/LocalClipboard', () => ({}));
jest.mock('@/stores/statisticsStore', () => ({}));
jest.mock('@/tasks/SmsUploadTask', () => ({}));
jest.mock('@/utils', () => ({}));

it.each([false, true])(
  '内置更新开关为 %s 时同步控制关于和调试页，始终保留版本及开源链接',
  async (enabled) => {
    mockEnabled = enabled;
    const view = await render(
      <>
        <AboutSettings showMessage={jest.fn()} />
        <LogsAndDebugSettings showMessage={jest.fn()} />
      </>
    );
    const items = hostNodes(view, 'SettingItem');
    const actions = hostNodes(view, 'SettingAction');
    const version = [...items, ...actions].find(
      (item) => item.props.label === 'settings.version 1.2.3'
    );
    expect(version?.props.buttonText).toBe(enabled ? 'settings.checkUpdate' : undefined);
    expect(version?.type).toBe(enabled ? 'SettingAction' : 'SettingItem');
    expect(items.some((item) => item.props.description === 'settings.openSource')).toBe(true);
    const controls = [...hostNodes(view, 'SettingDropdown'), ...hostNodes(view, 'SettingSwitch')];
    const labels = controls.map((control) => control.props.label);
    for (const key of [
      'autoCheckUpdate',
      'updateToBeta',
      'updateChannel',
      'debugUpdateCheckNoLimit',
    ]) {
      expect(labels.includes(`settings.${key}`)).toBe(enabled);
    }
  }
);

import { act, render, type RenderResult } from '@testing-library/react-native';
import { hostNodes } from '../helpers/renderer';
import { Alert } from 'react-native';
import { BackgroundSettings } from '@/screens/settings/BackgroundSettings';
import { requestServiceRuntime } from '@/services/ServiceRuntime';
import { useSettingsStore } from '@/stores';

jest.mock('@/components/settings', () => ({
  SettingsSection: 'section',
  SettingSwitch: 'setting-switch',
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/stores', () => ({ useSettingsStore: jest.fn() }));
jest.mock('@/services/ServiceRuntime', () => ({ requestServiceRuntime: jest.fn() }));
jest.mock('@/services/ConfigService', () => ({ configService: {} }));
jest.mock('@/utils/notificationPermission', () => ({ requestNotificationPermission: jest.fn() }));
jest.mock('clipboard-overlay', () => ({}));
jest.mock('shizuku-clipboard', () => ({}));

const mockEnable = jest.fn();
const mockPause = jest.fn();
const showMessage = jest.fn();
let root: RenderResult;
function toggle() {
  return hostNodes(root, 'setting-switch')[0];
}
async function renderSettings(paused: boolean) {
  (useSettingsStore as unknown as jest.Mock).mockReturnValue({
    config: { enableBackgroundTasks: paused },
    isTempDisabledBackgroundTasks: paused,
    setEnableBackgroundTasks: mockEnable,
    setTempDisabledBackgroundTasks: mockPause,
  });
  root = await render(<BackgroundSettings showMessage={showMessage} />);
}
beforeEach(() => {
  jest.clearAllMocks();
  (requestServiceRuntime as jest.Mock).mockResolvedValue(undefined);
});
afterEach(async () => {
  await root?.unmount();
  jest.restoreAllMocks();
});
it('临时停止后，按钮等待共享运行时恢复再显示开启', async () => {
  let release!: () => void;
  (requestServiceRuntime as jest.Mock).mockReturnValue(
    new Promise<void>((resolve) => {
      release = resolve;
    })
  );
  await renderSettings(true);
  let pending!: Promise<void>;
  await act(async () => {
    pending = toggle().props.onChange(true);
  });
  const requested = (requestServiceRuntime as jest.Mock).mock.calls;
  const enabledEarly = toggle().props.value;
  release();
  await act(async () => {
    await pending;
  });
  expect(requested).toEqual([[true]]);
  expect(enabledEarly).toBe(false);
  expect(toggle().props.value).toBe(true);
});
it('恢复失败保留关闭显示并提示原因', async () => {
  (requestServiceRuntime as jest.Mock).mockRejectedValueOnce(new Error('startup failed'));
  await renderSettings(true);
  await act(async () => {
    await toggle().props.onChange(true);
  });
  expect(toggle().props.value).toBe(false);
  expect(showMessage).toHaveBeenCalledWith('startup failed', 'error');
});
it('永久停止后的确认开启也请求运行时', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await renderSettings(false);
  await act(async () => {
    await toggle().props.onChange(true);
  });
  const buttons = alert.mock.calls[0][2]!;
  await act(async () => {
    await buttons[1].onPress?.();
  });
  expect(requestServiceRuntime).toHaveBeenCalledWith(true);
  expect(mockEnable).toHaveBeenCalledWith(true);
});

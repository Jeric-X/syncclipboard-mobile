import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖提供 renderer，但未附带类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { SyncAndHistorySettings } from '@/screens/settings/SyncAndHistorySettings';
import { DEFAULT_APP_CONFIG } from '@/types/storage';

const mockUpdate = jest.fn();
const mockConfig = { ...DEFAULT_APP_CONFIG };
jest.mock('@/components/settings', () => ({
  SettingAction: 'SettingAction',
  SettingDropdown: 'SettingDropdown',
  SettingInput: 'SettingInput',
  SettingsSection: 'SettingsSection',
  SettingSwitch: 'SettingSwitch',
}));
jest.mock('@/services/history/HistorySyncService', () => ({}));
jest.mock('@/storage', () => ({}));
jest.mock('@/stores', () => ({ useSettingsStore: () => ({ config: mockConfig }) }));
jest.mock('@/services/ConfigService', () => ({
  configService: { updateModule: (...args: unknown[]) => mockUpdate(...args) },
}));
jest.mock('@/utils/notificationPermission', () => ({}));
jest.mock('sms-forwarder', () => ({}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const showMessage = jest.fn();
let root: ReturnType<typeof TestRenderer.create>;
const testGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const before = testGlobal.IS_REACT_ACT_ENVIRONMENT;
const input = () => root.root.findByProps({ label: 'settings.conflictWindow' }).props;
const rule = () => root.root.findByProps({ label: 'settings.conflictResolution' }).props;

beforeEach(async () => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  jest.clearAllMocks();
  await act(async () => {
    root = TestRenderer.create(<SyncAndHistorySettings showMessage={showMessage} />);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  testGlobal.IS_REACT_ACT_ENVIRONMENT = before;
});

it('默认等待一秒且不处理冲突，可以选择三个方向', async () => {
  expect(input().value).toBe('1');
  expect(rule().value).toBe('skip');
  expect(rule().options.map((item: { value: string }) => item.value)).toEqual([
    'skip',
    'local',
    'remote',
  ]);
  await act(async () => rule().onChange('remote'));
  expect(mockUpdate).toHaveBeenCalledWith('sync', { conflictResolution: 'remote' });
});

it.each([
  ['0', 0],
  ['2', 2000],
  ['0,5', 500],
] as const)('输入 %s 秒按毫秒保存', async (value, ms) => {
  await act(async () => input().onChangeText(value));
  await act(async () => input().onBlur());
  expect(mockUpdate).toHaveBeenCalledWith('sync', { conflictWindowMs: ms });
});

it.each(['', '-1', '1.1234', '999999999'])('输入 %s 无效时保留原设置', async (value) => {
  await act(async () => input().onChangeText(value));
  await act(async () => input().onBlur());
  expect(mockUpdate).not.toHaveBeenCalled();
  expect(input().value).toBe('1');
  expect(showMessage).toHaveBeenCalledWith('settings.invalidNumber', 'error');
});

it('设置保存失败时恢复已保存的时长', async () => {
  mockUpdate.mockRejectedValueOnce(new Error('storage unavailable'));
  await act(async () => input().onChangeText('2'));
  await act(async () => input().onBlur());
  expect(input().value).toBe('1');
  expect(showMessage).toHaveBeenCalledWith('storage unavailable', 'error');
});

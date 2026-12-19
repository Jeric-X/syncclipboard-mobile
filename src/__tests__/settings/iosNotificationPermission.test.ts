import { Alert, Platform } from 'react-native';
import { iosNotificationPermission } from 'native-util';
import {
  hasNotificationPermission,
  requestNotificationPermission,
} from '@/utils/notificationPermission';

jest.mock('native-util', () => ({ iosNotificationPermission: jest.fn() }));

describe('iOS 本地通知授权', () => {
  const originalOS = Platform.OS;
  const permission = jest.mocked(iosNotificationPermission);
  beforeEach(() => {
    Platform.OS = 'ios';
    permission.mockReset();
  });

  afterEach(() => {
    Platform.OS = originalOS;
    jest.restoreAllMocks();
  });

  it('查询权限不弹窗，已授权时不再次请求', async () => {
    permission.mockResolvedValue('granted');
    await expect(hasNotificationPermission()).resolves.toBe(true);
    await expect(requestNotificationPermission()).resolves.toBe(true);
    expect(permission.mock.calls).toEqual([[false], [false]]);
  });

  it('首次选择系统通知时申请权限', async () => {
    permission.mockResolvedValueOnce('undetermined').mockResolvedValueOnce('granted');
    await expect(requestNotificationPermission()).resolves.toBe(true);
    expect(permission.mock.calls).toEqual([[false], [true]]);
  });

  it('拒绝权限后提示用户可以到系统设置开启', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    permission.mockResolvedValue('denied');
    await expect(requestNotificationPermission()).resolves.toBe(false);
    expect(alert).toHaveBeenCalledWith(expect.any(String), expect.any(String), [
      expect.objectContaining({ style: 'cancel' }),
      expect.objectContaining({ onPress: expect.any(Function) }),
    ]);
  });
});

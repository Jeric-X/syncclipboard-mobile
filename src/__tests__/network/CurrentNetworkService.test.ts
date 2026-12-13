import NetInfo, { NetInfoStateType } from '@react-native-community/netinfo';
import { Platform } from 'react-native';
import { wifiLocationPermission } from 'native-util';
import { currentNetworkService } from '@/services/CurrentNetworkService';

jest.mock('native-util', () => ({ wifiLocationPermission: jest.fn() }));

const permission = jest.mocked(wifiLocationPermission);
const originalOS = Platform.OS;

beforeEach(() => {
  Platform.OS = 'ios';
  jest.clearAllMocks();
});
afterEach(() => {
  Platform.OS = originalOS;
});

it.each(['undetermined', 'blocked', 'limited', 'disabled', 'granted'] as const)(
  '查询 iOS Wi-Fi 授权状态 %s 不触发权限申请',
  async (state) => {
    permission.mockResolvedValueOnce(state);
    expect(await currentNetworkService.getWifiPermissionState()).toBe(state);
    expect(permission).toHaveBeenCalledWith(false);
  }
);

it('精确位置授权后刷新网络，选服和填入名称能读取新快照中的 SSID', async () => {
  permission.mockResolvedValueOnce('granted');
  jest.mocked(NetInfo.refresh).mockResolvedValueOnce({
    type: NetInfoStateType.wifi,
    isConnected: true,
    isInternetReachable: true,
    details: { ssid: 'Office', ipAddress: '192.168.0.2', isConnectionExpensive: false },
  } as Awaited<ReturnType<typeof NetInfo.refresh>>);
  expect(await currentNetworkService.requestWifiPermission()).toBe('granted');
  expect(permission).toHaveBeenCalledWith(true);
  expect(await currentNetworkService.getSnapshot(true)).toMatchObject({
    ssid: 'Office',
    ipAddresses: ['192.168.0.2'],
    unavailableReasons: [],
  });
  expect(NetInfo.refresh).toHaveBeenCalledTimes(1);
});

it.each(['blocked', 'limited', 'disabled'] as const)(
  '权限为 %s 时不触发额外读取',
  async (state) => {
    permission.mockResolvedValueOnce(state);
    expect(await currentNetworkService.requestWifiPermission()).toBe(state);
    expect(NetInfo.refresh).not.toHaveBeenCalled();
  }
);

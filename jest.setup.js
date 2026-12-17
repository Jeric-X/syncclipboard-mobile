jest.mock('@react-native-community/netinfo', () =>
  jest.requireActual('@react-native-community/netinfo/jest/netinfo-mock.js')
);

jest.mock('expo-modules-core', () => ({
  requireNativeModule: jest.fn(),
  requireOptionalNativeModule: jest.fn(() => null),
}));

// SDK 58 的 Expo 包从 expo 入口获取原生接口，测试中复用各套用例的模块替身。
jest.mock('expo', () => jest.requireMock('expo-modules-core'));

jest.mock('expo-crypto', () => ({
  digestStringAsync: jest.fn(),
  CryptoDigestAlgorithm: {
    SHA256: 'SHA-256',
  },
  CryptoEncoding: {
    HEX: 'hex',
  },
}));

jest.mock('expo-image', () => ({ Image: 'ExpoImage' }));

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: jest.fn() }));

jest.mock('expo-clipboard', () => ({
  getStringAsync: jest.fn(),
  setStringAsync: jest.fn(),
  getImageAsync: jest.fn(),
  setImageAsync: jest.fn(),
}));

jest.mock('expo-media-library', () => ({}));
jest.mock('expo-file-system/legacy', () => ({}));

jest.mock('expo-file-system', () => {
  const { extname } = jest.requireActual('node:path');
  const { URL } = jest.requireActual('node:url');
  const makeDir = (base, ...parts) => {
    const path = [base, ...parts].join('/').replace(/\/+/g, '/');
    return {
      uri: path,
      exists: jest.fn().mockResolvedValue(false),
      create: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn().mockResolvedValue(undefined),
      list: jest.fn().mockResolvedValue([]),
      copy: jest.fn().mockResolvedValue(undefined),
      move: jest.fn().mockResolvedValue(undefined),
    };
  };
  const makeFile = (base, ...parts) => {
    const path = [base, ...parts].join('/').replace(/\/+/g, '/');
    return {
      uri: path,
      exists: jest.fn().mockResolvedValue(false),
      create: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn().mockResolvedValue(undefined),
      copy: jest.fn().mockResolvedValue(undefined),
      move: jest.fn().mockResolvedValue(undefined),
      info: jest.fn().mockReturnValue({ exists: true, size: 1000 }),
      open: jest.fn().mockReturnValue({
        readBytes: jest.fn().mockReturnValue(new Uint8Array(10)),
        close: jest.fn(),
      }),
    };
  };
  return {
    File: jest.fn().mockImplementation((...args) => makeFile(...args)),
    Directory: jest.fn().mockImplementation((...args) => makeDir(...args)),
    Paths: {
      extname: (uri) => extname(decodeURIComponent(new URL(uri).pathname)),
      document: 'file://documents',
      cache: 'file://cache',
      downloads: 'file://downloads',
    },
    DocumentDirectory: 'file://documents/',
    CacheDirectory: 'file://cache/',
  };
});

jest.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: jest.fn(),
    setItem: jest.fn(),
    removeItem: jest.fn(),
    clear: jest.fn(),
  },
}));

jest.mock('native-util', () => ({
  getLegacyHistoryDatabasePath: jest.fn(() => null),
  getCurrentNetworkInfo: jest.fn(() => null),
  addNetworkChangeListener: jest.fn(() => ({ remove: jest.fn() })),
  isLocationServicesEnabled: jest.fn(() => true),
  openLocationSettings: jest.fn(() => true),
  showNotification: jest.fn(() => true),
  cancelNotification: jest.fn(() => true),
  isIgnoringBatteryOptimizations: jest.fn(() => true),
  requestIgnoreBatteryOptimizations: jest.fn(() => true),
  setExcludeFromRecents: jest.fn(() => true),
  getSupportedAbis: jest.fn(() => []),
  nativeCalculateTextHash: jest.fn(async (text) => ({
    hash: jest.requireActual('node:crypto').createHash('sha256').update(text).digest('hex').toUpperCase(),
    byteLength: Buffer.byteLength(text),
  })),
  nativeCalculateFileHash: jest.fn(),
  nativeCopyFile: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@microsoft/signalr', () => ({
  HubConnectionBuilder: jest.fn().mockImplementation(() => ({
    withUrl: jest.fn().mockReturnThis(),
    withAutomaticReconnect: jest.fn().mockReturnThis(),
    configureLogging: jest.fn().mockReturnThis(),
    build: jest.fn(),
  })),
}));

// 原生背景模糊由设备渲染。
jest.mock('expo-blur', () => ({ BlurTargetView: 'BlurTarget', BlurView: 'BlurSurface' }));

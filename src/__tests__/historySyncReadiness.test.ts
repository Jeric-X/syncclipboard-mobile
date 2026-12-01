import { getReadyHistorySyncService } from '../services/history/historySyncReadiness';

jest.mock('../services/history/HistorySyncService', () => ({
  getHistorySyncService: () => mockService,
}));
jest.mock('../services/ServiceRuntime', () => ({
  requestServiceRuntime: () => mockRequestRuntime(),
}));
jest.mock('../services/ConfigService', () => ({
  configService: { getConfig: async () => mockConfig },
}));

jest.mock('../longRunningTask/LongRunningTaskManager', () => ({
  longRunningTaskManager: { refresh: () => mockRefresh() },
}));
const mockRefresh = jest.fn();

const mockBoundAPI = {};
const mockService = { getBoundAPI: jest.fn() };
const mockRequestRuntime = jest.fn();
let mockConfig: {
  enableHistorySync: boolean;
  activeServerIndex: number;
  servers: { type: string }[];
};

beforeEach(() => {
  jest.resetAllMocks();
  mockRefresh.mockResolvedValue(undefined);
  mockService.getBoundAPI.mockReturnValue(false);
  mockConfig = {
    enableHistorySync: true,
    activeServerIndex: 0,
    servers: [{ type: 'syncclipboard' }],
  };
});

test('enabled sync waits for runtime startup instead of reporting disabled', async () => {
  let resolve!: () => void;
  mockRequestRuntime.mockReturnValue(
    new Promise<void>((done) => {
      resolve = done;
    })
  );
  let settled = false;
  const waiting = getReadyHistorySyncService().then((service) => {
    settled = true;
    return service;
  });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(settled).toBe(false);
  expect(mockRequestRuntime).toHaveBeenCalledTimes(1);
  mockService.getBoundAPI.mockReturnValue(mockBoundAPI);
  resolve();
  expect(await waiting).toBe(mockService);
});

test('startup failure is propagated rather than mislabeled as sync disabled', async () => {
  mockRequestRuntime.mockRejectedValue(new Error('migration failed'));
  await expect(getReadyHistorySyncService()).rejects.toThrow('migration failed');
});

test('disabling sync while waiting prevents a late transfer', async () => {
  mockRequestRuntime.mockImplementation(async () => {
    mockConfig.enableHistorySync = false;
    mockService.getBoundAPI.mockReturnValue(mockBoundAPI);
  });
  expect(await getReadyHistorySyncService()).toBeNull();
  expect(mockRequestRuntime).toHaveBeenCalledTimes(1);
});

test('disabled sync does not start the runtime even if an old service is still ready', async () => {
  mockConfig.enableHistorySync = false;
  mockService.getBoundAPI.mockReturnValue(mockBoundAPI);
  expect(await getReadyHistorySyncService()).toBeNull();
  expect(mockRequestRuntime).not.toHaveBeenCalled();
});

test('runtime success without a ready history API remains an initialization error', async () => {
  mockRequestRuntime.mockResolvedValue(undefined);
  await expect(getReadyHistorySyncService()).rejects.toThrow('History API not initialized');
});

test('a ready service is reused without starting another runtime session', async () => {
  mockService.getBoundAPI.mockReturnValue(mockBoundAPI);
  expect(await getReadyHistorySyncService()).toBe(mockService);
  expect(mockRequestRuntime).not.toHaveBeenCalled();
});

test('visible rows share the coordinator refresh for the same server', async () => {
  let finish!: () => void;
  mockRefresh.mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  const rows = Promise.all([getReadyHistorySyncService(), getReadyHistorySyncService()]);
  await new Promise((resolve) => setImmediate(resolve));
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  mockService.getBoundAPI.mockReturnValue(mockBoundAPI);
  finish();
  await expect(rows).resolves.toEqual([mockService, mockService]);
});

import type { ServerConfig } from '../../types/api';
import { sameHistoryServer } from './historyServer';
import { getHistorySyncService, type HistorySyncService } from './HistorySyncService';
import { requestServiceRuntime } from '../ServiceRuntime';
import { configService } from '../ConfigService';
import { isHistorySyncEnabled } from '../../utils/config';
import { longRunningTaskManager } from '../../longRunningTask/LongRunningTaskManager';
import { HistoryAPINotInitializedError } from '../../errors';

let refreshing: { server: ServerConfig; promise: Promise<void> } | undefined;

function refreshHistoryBinding(server: ServerConfig): Promise<void> {
  if (refreshing && sameHistoryServer(refreshing.server, server)) return refreshing.promise;
  const promise = longRunningTaskManager.refresh(true).finally(() => {
    if (refreshing?.promise === promise) refreshing = undefined;
  });
  refreshing = { server, promise };
  return promise;
}

/** 等待运行时初始化历史服务，并在返回时确认同步配置仍然适用。 */
export async function getReadyHistoryBinding(expectedServer?: ServerConfig) {
  const initial = await configService.getConfig();
  if (!isHistorySyncEnabled(initial)) return null;
  const server = expectedServer ?? initial.servers[initial.activeServerIndex];
  if (!sameHistoryServer(server, initial.servers[initial.activeServerIndex])) return null;
  if (!getHistorySyncService().getBoundAPI(server)) {
    await requestServiceRuntime();
    // 运行时可在个别任务启动失败后就绪；通过协调器重试，避免在 UI 另建生命周期。
    if (!getHistorySyncService().getBoundAPI(server)) await refreshHistoryBinding(server);
  }
  // 等待期间可能切换服务器或关闭同步，必须重新读取状态和服务实例。
  const config = await configService.getConfig();
  if (!isHistorySyncEnabled(config)) return null;
  const activeServer = config.servers[config.activeServerIndex];
  if (!sameHistoryServer(server, activeServer)) return null;
  const service = getHistorySyncService();
  const api = service.getBoundAPI(server);
  if (!api) throw new HistoryAPINotInitializedError();
  return { service, api, signal: service.bindingSignal };
}

export async function getReadyHistorySyncService(
  expectedServer?: ServerConfig
): Promise<HistorySyncService | null> {
  return (await getReadyHistoryBinding(expectedServer))?.service ?? null;
}

/** 取消单次附件传输时立即结束等待，其他操作仍可共用正在启动的运行时。 */
export async function waitForHistoryTransfer(server: ServerConfig, signal?: AbortSignal) {
  const aborted = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });
  if (signal?.aborted) throw aborted();

  const ready = getReadyHistoryBinding(server);
  let onAbort: (() => void) | undefined;
  try {
    const binding = signal
      ? await Promise.race([
          ready,
          new Promise<never>((_, reject) => {
            onAbort = () => reject(aborted());
            signal.addEventListener('abort', onAbort);
          }),
        ])
      : await ready;
    if (!binding || binding.signal.aborted || signal?.aborted) throw aborted();
    return binding;
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

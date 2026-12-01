import type { ServerConfig } from '../../types/api';
import { getHistorySyncService, type HistorySyncService } from './HistorySyncService';
import { requestServiceRuntime } from '../ServiceRuntime';
import { configService } from '../ConfigService';
import { isHistorySyncEnabled } from '../../utils/config';
import { longRunningTaskManager } from '../../longRunningTask/LongRunningTaskManager';
import { HistoryAPINotInitializedError } from '../../errors';

/** 等待运行时初始化历史服务，并在返回时确认同步配置仍然适用。 */
export async function getReadyHistorySyncService(
  expectedServer?: ServerConfig
): Promise<HistorySyncService | null> {
  if (!isHistorySyncEnabled(await configService.getConfig())) return null;
  if (!getHistorySyncService().isInitialized()) {
    await requestServiceRuntime();
    // 运行时可在个别任务启动失败后就绪；通过协调器重试，避免在 UI 另建生命周期。
    if (!getHistorySyncService().isInitialized()) await longRunningTaskManager.refresh(true);
  }
  // 等待期间可能切换服务器或关闭同步，必须重新读取状态和服务实例。
  const config = await configService.getConfig();
  if (!isHistorySyncEnabled(config)) return null;
  const activeServer = config.servers[config.activeServerIndex];
  if (
    expectedServer &&
    (expectedServer.id !== activeServer.id ||
      expectedServer.url !== activeServer.url ||
      expectedServer.username !== activeServer.username ||
      expectedServer.password !== activeServer.password)
  )
    return null;
  const service = getHistorySyncService();
  if (!service.isInitialized()) throw new HistoryAPINotInitializedError();
  return service;
}

/** 取消单次附件传输时立即结束等待，其他操作仍可共用正在启动的运行时。 */
export async function waitForHistoryTransfer(
  server: ServerConfig,
  signal?: AbortSignal
): Promise<void> {
  const aborted = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });
  if (signal?.aborted) throw aborted();

  const ready = getReadyHistorySyncService(server);
  let onAbort: (() => void) | undefined;
  try {
    const service = signal
      ? await Promise.race([
          ready,
          new Promise<never>((_, reject) => {
            onAbort = () => reject(aborted());
            signal.addEventListener('abort', onAbort);
          }),
        ])
      : await ready;
    if (!service || signal?.aborted) throw aborted();
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

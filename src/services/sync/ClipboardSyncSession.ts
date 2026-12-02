import { sameServerConnection } from '@/utils/config';
import { throwIfAborted } from '@/utils/abort';
import type { ServerConfig } from '@/types/api';
import type { AppConfig } from '@/types/storage';
import { configService } from '../ConfigService';
import { createClientFromConfig } from '../ClientFactory';
import type { ISyncClipboardAPI } from '@/api/clients/APIClient';
import { clearJustUploadedHash } from './JustSetHash';
import { clipboardSyncState } from './SyncState';
import i18n from '@/i18n';

/** 一次剪贴板同步始终使用同一客户端。切服时中止该会话下的所有请求。 */
export class ClipboardSyncSession {
  private client?: ISyncClipboardAPI;
  private readonly controller = new AbortController();
  constructor(readonly server: ServerConfig) {}
  get signal() {
    return this.controller.signal;
  }
  get api() {
    throwIfAborted(this.signal);
    return (this.client ??= createClientFromConfig(this.server));
  }
  readonly readProfile = (signal: AbortSignal) => this.api.getClipboard(signal);
  cancel() {
    this.controller.abort();
  }
}

let current: ClipboardSyncSession | null = null;
let initialized = false;
let subscribed = false;

function applyConfig(config: AppConfig) {
  const server = config.servers[config.activeServerIndex];
  initialized = true;
  if (sameServerConnection(current?.server, server)) return;
  const previous = current;
  current = server ? new ClipboardSyncSession({ ...server }) : null;
  previous?.cancel();
  if (previous) {
    clearJustUploadedHash();
    clipboardSyncState.setState({
      remoteContent: null,
      downloadProgress: null,
      uploadingClipboard: false,
      downloadingRemote: false,
      uploadProgress: null,
      syncError: null,
    });
  }
}

/** 手动操作也可在后台任务启动前取得同一个会话。 */
export async function getClipboardSession() {
  if (!subscribed) {
    configService.subscribe(applyConfig);
    subscribed = true;
  }
  if (!initialized) {
    const config = await configService.getConfig();
    if (!initialized) applyConfig(config);
  }
  return current;
}

export async function requireClipboardSession() {
  const session = await getClipboardSession();
  if (!session) throw new Error(i18n.t('common.serverNotConfigured'));
  throwIfAborted(session.signal);
  return session;
}

/** 设置切换与调用者取消均能终止一次传输，完成后解除监听。 */
export async function runClipboardOperation<T>(
  session: ClipboardSyncSession,
  caller: AbortSignal | undefined,
  operation: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  throwIfAborted(session.signal);
  throwIfAborted(caller);
  session.signal.addEventListener('abort', abort);
  caller?.addEventListener('abort', abort);
  try {
    const result = await operation(controller.signal);
    throwIfAborted(controller.signal);
    return result;
  } finally {
    caller?.removeEventListener('abort', abort);
    session.signal.removeEventListener('abort', abort);
  }
}

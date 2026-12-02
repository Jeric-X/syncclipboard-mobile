import { getSignalRClient } from 'signalr-client';
import { remoteClipboardMonitor } from './RemoteClipboardMonitor';
import {
  getClipboardSession,
  requireClipboardSession,
  runClipboardOperation,
  type ClipboardSyncSession,
} from './ClipboardSyncSession';
import { clipboardSyncState } from './SyncState';
import { configService } from '../ConfigService';
import { logStartupPoint } from '../StartupTiming';

export function fetchClipboardProfile(session: ClipboardSyncSession, signal?: AbortSignal) {
  return runClipboardOperation(session, signal, (linked) =>
    remoteClipboardMonitor.fetchLatest(session.readProfile, linked)
  );
}

export async function fetchRemoteClipboard(signal?: AbortSignal) {
  return fetchClipboardProfile(await requireClipboardSession(), signal);
}

async function refresh(session: ClipboardSyncSession) {
  try {
    await fetchClipboardProfile(session);
  } catch (error) {
    if (session.signal.aborted || (error as Error)?.name === 'AbortError') return;
    console.error('[RemoteClipboardSync] Failed to fetch latest:', error);
    clipboardSyncState.setSyncError({ title: '服务器连接断开' });
  }
}

export async function refreshRemoteClipboard() {
  const session = await getClipboardSession();
  if (session) await refresh(session);
}

/** 用当前同步会话配置远端监听。运行时只通知启停、配置变化和前后台切换。 */
export class RemoteClipboardSync {
  private session: ClipboardSyncSession | null = null;
  private interval?: number;
  private version = 0;

  async reconnect(refreshConnected = false) {
    const version = ++this.version;
    const [session, config] = await Promise.all([getClipboardSession(), configService.getConfig()]);
    if (version !== this.version || session?.signal.aborted) return;
    const changed = session !== this.session || config.remotePollingInterval !== this.interval;
    if (changed && this.session) await remoteClipboardMonitor.disconnect();
    if (version !== this.version || session?.signal.aborted) return;
    this.session = session;
    this.interval = config.remotePollingInterval;
    if (!session) {
      clipboardSyncState.setRemoteContent(null);
      return;
    }
    if (!changed && remoteClipboardMonitor.isConnected()) {
      if (refreshConnected) void refresh(session);
      return;
    }
    logStartupPoint('remote.connect', { serverType: session.server.type });
    void remoteClipboardMonitor
      .connect({
        read: session.readProfile,
        connectSignalR:
          session.server.type === 'syncclipboard'
            ? () => getSignalRClient().connect(session.server)
            : undefined,
        interval: this.interval,
        signal: session.signal,
        refresh: () => refresh(session),
      })
      .catch((error) => {
        if (version !== this.version || session.signal.aborted) return;
        console.error('[RemoteClipboardSync] Connection failed:', error);
        clipboardSyncState.setSyncError({ title: '服务器连接断开' });
      });
  }

  async stop() {
    this.version++;
    this.session = null;
    await remoteClipboardMonitor.disconnect();
  }

  async background() {
    this.version++;
    await remoteClipboardMonitor.handleBackground();
  }
}

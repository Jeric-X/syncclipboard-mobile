import type { ServerConfig } from '@/types/api';
import { AppConfig } from '@/types/storage';

export function isHistorySyncEnabled(cfg: AppConfig | null | undefined): boolean {
  if (!cfg?.enableHistorySync) {
    return false;
  }
  if (!cfg?.servers?.length || cfg.activeServerIndex < 0) {
    return false;
  }
  const serverConfig = cfg.servers[cfg.activeServerIndex];
  return serverConfig?.type === 'syncclipboard';
}

/** 连接身份包含账号和存储位置，修改显示名称不影响传输。 */
export function sameServerConnection(a?: ServerConfig, b?: ServerConfig): boolean {
  if (!a || !b) {
    return a === b;
  }
  // 历史队列按原始 URL 和凭据切换绑定，剪贴板也必须同步取消。
  if (a.type === 'syncclipboard') {
    return (
      b.type === a.type &&
      a.id === b.id &&
      a.url === b.url &&
      a.username === b.username &&
      a.password === b.password
    );
  }
  const endpoint = (server: ServerConfig) => {
    const url = server.type === 's3' ? server.url?.trim() : server.url;
    return (url ?? '').replace(/\/+$/, '');
  };
  const username = (server: ServerConfig) =>
    (server.type === 's3' ? server.username?.trim() : server.username) ?? '';
  const sameAccount =
    a.id === b.id &&
    a.type === b.type &&
    endpoint(a) === endpoint(b) &&
    username(a) === username(b) &&
    (a.password ?? '') === (b.password ?? '');
  if (!sameAccount || a.type !== 's3') {
    return sameAccount;
  }
  const normalizePrefix = (prefix?: string) => (prefix || '').replace(/^\/+|\/+$/g, '');
  const sameAddressing =
    !endpoint(a) || (a.forcePathStyle ?? false) === (b.forcePathStyle ?? false);
  return (
    a.bucketName?.trim() === b.bucketName?.trim() &&
    (a.region || 'us-east-1').trim() === (b.region || 'us-east-1').trim() &&
    normalizePrefix(a.objectPrefix) === normalizePrefix(b.objectPrefix) &&
    sameAddressing
  );
}

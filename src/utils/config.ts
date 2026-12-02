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

/** 连接和存储目标的身份；显示名称与连接无关。 */
export function sameServerConnection(a?: ServerConfig | null, b?: ServerConfig | null): boolean {
  if (!a || !b) return !a && !b;
  return (
    a.type === b.type &&
    a.id === b.id &&
    a.url === b.url &&
    a.username === b.username &&
    a.password === b.password &&
    (a.type !== 's3' ||
      (a.region === b.region &&
        a.bucketName === b.bucketName &&
        a.objectPrefix === b.objectPrefix &&
        a.forcePathStyle === b.forcePathStyle))
  );
}

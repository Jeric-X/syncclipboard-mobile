import type { ServerConfig } from '@/types/api';

/** 标识一次历史服务绑定的目标账号，包括尚无稳定 ID 的旧配置。 */
export function sameHistoryServer(a: ServerConfig, b: ServerConfig): boolean {
  return (
    a.type === b.type &&
    a.id === b.id &&
    a.url === b.url &&
    a.username === b.username &&
    a.password === b.password
  );
}

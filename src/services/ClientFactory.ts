/**
 * Client Factory Service
 * 统一的 API 客户端工厂服务。
 *
 * - 无需传入参数，内部直接读取 configService 的当前激活服务器配置。
 * - 活动连接配置提交后替换客户端，同步通知订阅者，再释放旧实例。
 */

import { SyncClipboardClient } from '../api/clients/SyncClipboardClient';
import { WebDAVClient } from '../api/clients/WebDAVClient';
import { S3Client } from '../api/clients/S3Client';
import { AuthService } from '../api/AuthService';
import { ConfigurationError } from '../errors';
import type { ISyncClipboardAPI } from '../api/clients/APIClient';
import type { ServerConfig } from '../types/api';
import { configService } from './ConfigService';

// ─── 内部纯工厂函数 ───────────────────────────────────────────────────────────

/**
 * 根据指定的服务器配置创建 API 客户端（同步）。
 * 适用于需要临时测试特定配置（如连接测试）的场景。
 */
export function createClientFromConfig(config: ServerConfig): ISyncClipboardAPI {
  const { type, url, username, password, deletePreviousFilesOnPush } = config;

  if (type === 'syncclipboard') {
    if (!url) {
      throw new ConfigurationError('Server URL is required');
    }
    const authService = username && password ? new AuthService(username, password) : undefined;
    return new SyncClipboardClient({ baseURL: url, authService });
  }

  if (type === 's3') {
    if (!config.bucketName) {
      throw new ConfigurationError('Bucket name is required for S3');
    }
    if (!username || !password) {
      throw new ConfigurationError('Access Key ID and Secret Access Key are required for S3');
    }
    return new S3Client({
      serviceURL: url || undefined,
      region: config.region,
      bucketName: config.bucketName,
      objectPrefix: config.objectPrefix,
      forcePathStyle: config.forcePathStyle,
      deletePreviousFilesOnPush,
      accessKeyId: username,
      secretAccessKey: password,
    });
  }

  // 非 SyncClipboard/S3 服务器，使用 WebDAV 客户端
  if (!url) {
    throw new ConfigurationError('Server URL is required');
  }
  return new WebDAVClient({ baseURL: url, username, password, deletePreviousFilesOnPush });
}

type ActiveClientListener = (client: ISyncClipboardAPI | null) => void;

const listeners = new Set<ActiveClientListener>();
// undefined 表示尚未读取持久化配置，null 表示已确认无活动服务器。
let serializedActiveClientConfig: string | null | undefined;
let activeClient: ISyncClipboardAPI | null = null;
let creationError: unknown;

function serializeClientConfig(server: ServerConfig | null): string | null {
  if (!server) {
    return null;
  }
  const { id, type, url, username, password, region, bucketName, objectPrefix, forcePathStyle } =
    server;
  const fields = [id, type, url, username, password];
  if (type === 's3') {
    return JSON.stringify([...fields, region, bucketName, objectPrefix, forcePathStyle]);
  }
  return JSON.stringify(fields);
}

async function disposeClient(client: ISyncClipboardAPI): Promise<void> {
  try {
    await client.dispose?.();
  } catch (error) {
    console.error('[ClientFactory] Failed to dispose previous client:', error);
  }
}

function replaceActiveClient(server: ServerConfig | null): void {
  const serializedConfig = serializeClientConfig(server);
  if (serializedConfig === serializedActiveClientConfig) {
    if (activeClient instanceof WebDAVClient || activeClient instanceof S3Client) {
      activeClient.setDeletePreviousFilesOnPush(server?.deletePreviousFilesOnPush === true);
    }
    return;
  }

  serializedActiveClientConfig = serializedConfig;
  creationError = undefined;
  try {
    activeClient = server ? createClientFromConfig(server) : null;
  } catch (error) {
    // 无效配置也已提交，后续读取应报告构造错误。
    activeClient = null;
    creationError = error;
  }
}

configService.subscribe((config, previous) => {
  const server = config.servers[config.activeServerIndex] ?? null;
  const oldClient = activeClient;
  const previousServer = previous?.servers[previous.activeServerIndex] ?? null;
  const previousConfig =
    serializedActiveClientConfig === undefined
      ? serializeClientConfig(previousServer)
      : serializedActiveClientConfig;
  replaceActiveClient(server);
  // 首次提交无关设置也可能加载磁盘上的服务器；只有实际的连接变化才通知。
  if (previousConfig === serializedActiveClientConfig || oldClient === activeClient) {
    return;
  }

  for (const listener of [...listeners]) {
    try {
      listener(activeClient);
    } catch (error) {
      console.error('[ClientFactory] Active client listener failed:', error);
    }
  }
  if (oldClient) {
    void disposeClient(oldClient);
  }
});

/** 订阅活动客户端实例变更；回调收到新实例，取消选择或配置无效时收到 null。 */
export function subscribeActiveClientChange(listener: ActiveClientListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 获取当前活动客户端；首次读取期间若已有配置提交，以已提交的新实例为准。 */
export async function getAPIClient(): Promise<ISyncClipboardAPI> {
  if (serializedActiveClientConfig === undefined) {
    const server = await configService.getActiveServer();
    if (serializedActiveClientConfig === undefined) {
      // 读取持久化配置只用于初始化，显式切服由配置提交路径通知。
      replaceActiveClient(server);
    }
  }
  if (!activeClient) {
    throw creationError ?? new ConfigurationError('No active server configured');
  }
  return activeClient;
}

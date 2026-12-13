/**
 * WebDAV Client
 * Implements SyncClipboard API using WebDAV protocol
 */

import { DOMParser, onErrorStopParsing, type Element } from '@xmldom/xmldom';
import { fetch } from 'expo/fetch';
import { File } from 'expo-file-system';
import { sha256 } from 'js-sha256';
import { abortError, AsyncSemaphore, subscribeToAbort, waitAsync } from '@/utils/async';
import { contentToProfileDto } from '@/utils/clipboard/convert';
import { nativeUploadFile, type ProgressInfo } from 'native-util';
import { APIClient, ISyncClipboardAPI, PutContentOptions } from './APIClient';
import { ProfileDto, ServerInfo } from '@/types/api';
import type { ClipboardContent } from '@/types/clipboard';
import { ValidationError, ServerError, TimeoutError } from '@/errors';
import { AuthService } from '../AuthService';

/**
 * WebDAV 客户端配置
 */
export interface WebDAVConfig {
  baseURL: string;
  username?: string;
  password?: string;
  timeout?: number;
  deletePreviousFilesOnPush?: boolean;
}

function davChildren(parent: Element, name: string): Element[] {
  return Array.from(parent.children).filter(
    (child) => child.namespaceURI === 'DAV:' && child.localName === name
  );
}

function directoryKey(url: URL): string {
  const path = url.pathname
    .replace(/\/+$/, '')
    .split('/')
    .map((segment) => {
      try {
        return encodeURIComponent(decodeURIComponent(segment));
      } catch {
        return segment;
      }
    })
    .join('/');
  return url.origin + path;
}

/** 只接受目标资源成功返回的 DAV:resourcetype，忽略子目录及失败的属性。 */
function isDirectoryResponse(xml: string, baseURL: string): boolean {
  try {
    const parser = new DOMParser({ onError: onErrorStopParsing });
    const root = parser.parseFromString(xml, 'application/xml').documentElement;
    if (root?.namespaceURI !== 'DAV:' || root.localName !== 'multistatus') {
      return false;
    }
    const target = directoryKey(new URL(baseURL));
    for (const response of davChildren(root, 'response')) {
      const href = davChildren(response, 'href')[0]?.textContent?.trim();
      if (!href || directoryKey(new URL(href, baseURL)) !== target) {
        continue;
      }
      for (const propstat of davChildren(response, 'propstat')) {
        const status = davChildren(propstat, 'status')[0]?.textContent?.trim() ?? '';
        if (!/^HTTP\/\S+\s+2\d\d\b/i.test(status)) {
          continue;
        }
        const prop = davChildren(propstat, 'prop')[0];
        const type = prop && davChildren(prop, 'resourcetype')[0];
        if (type && davChildren(type, 'collection').length > 0) {
          return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * WebDAV 客户端
 * 使用 WebDAV 协议实现剪贴板同步
 */
export class WebDAVClient extends APIClient implements ISyncClipboardAPI {
  private static readonly PROFILE_FILENAME = 'SyncClipboard.json';

  // 客户端替换时，已发出的 DELETE 可能尚未完成。相同目录共享队列，空闲后释放。
  private static readonly pendingDeletes = new Map<string, number>();
  private static readonly uploads = new Map<string, { lock: AsyncSemaphore; users: number }>();
  private readonly accountKey: string;
  private deletePreviousFilesOnPush: boolean;
  private readonly lifetime = new AbortController();

  constructor(config: WebDAVConfig) {
    const { baseURL, username, password, timeout } = config;
    const rawUsername = username ?? '';
    const rawPassword = password ?? '';
    const hasCredentials = Boolean(rawUsername.trim() || rawPassword.trim());
    const authService = hasCredentials ? new AuthService() : undefined;
    authService?.setCredentials(rawUsername, rawPassword);

    super({
      baseURL,
      timeout,
      authService,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
      },
    });
    // 同一地址可能按用户名或仅按口令区分工作目录，不在共享状态中保留凭据。
    this.accountKey = sha256(JSON.stringify([rawUsername, rawUsername ? '' : rawPassword]));
    this.deletePreviousFilesOnPush = config.deletePreviousFilesOnPush === true;
  }

  /**
   * 获取剪贴板配置
   */
  async getClipboard(signal?: AbortSignal): Promise<ProfileDto> {
    try {
      // WebDAV GET 请求获取文件
      const profile = await this.get<ProfileDto>(
        `/${WebDAVClient.PROFILE_FILENAME}`,
        signal
          ? {
              signal,
              headers: { 'Cache-Control': 'no-cache' },
            }
          : {
              headers: { 'Cache-Control': 'no-cache' },
            }
      );

      // 验证响应数据
      this.validateProfile(profile);

      return profile;
    } catch (error) {
      // 404 表示远程剪贴板为空（首次连接），返回默认空配置
      if (error instanceof ServerError && error.statusCode === 404) {
        return { type: 'Text', text: '', hasData: false } as ProfileDto;
      }
      console.error('[WebDAVClient] Failed to get clipboard:', error);
      throw error;
    }
  }

  /** 仅更新推送策略，保留当前监听与去重状态。 */
  setDeletePreviousFilesOnPush(enabled: boolean): void {
    this.deletePreviousFilesOnPush = enabled;
  }

  /** 切换账号时撤销旧客户端的排队和上传。 */
  dispose(): void {
    this.lifetime.abort();
  }

  /** 短信与普通推送共用同一把锁。等待过久时交由短信任务按原有时限重试。 */
  private async runPush(
    signal: AbortSignal | undefined,
    upload: (signal?: AbortSignal) => Promise<void>
  ): Promise<void> {
    const key = directoryKey(new URL(this.baseURL));
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const disconnect = subscribeToAbort([this.lifetime.signal, signal], cancel);
    // 前台和自动推送由调用方控制取消。无取消信号的短信任务有独立的重试窗口。
    const queue = WebDAVClient.uploads.get(key) ?? { lock: new AsyncSemaphore(1), users: 0 };
    WebDAVClient.uploads.set(key, queue);
    queue.users++;
    const timer = signal ? undefined : setTimeout(cancel, 5000);
    try {
      await queue.lock.acquire(controller.signal);
      clearTimeout(timer);
      try {
        await upload(controller.signal);
      } finally {
        queue.lock.release();
      }
    } finally {
      clearTimeout(timer);
      disconnect();
      queue.users--;
      if (!queue.users) {
        WebDAVClient.uploads.delete(key);
      }
    }
  }

  /** 附件在 putContent 内已持锁并准备目录。短信等直接推送的短文本在此排队。 */
  async putClipboard(profile: ProfileDto, signal?: AbortSignal): Promise<void> {
    this.validateProfile(profile);
    const path = `/${WebDAVClient.PROFILE_FILENAME}`;
    if (profile.hasData) {
      await this.put(path, profile, { signal });
      return;
    }
    await this.runPush(signal, async (active) => {
      await this.prepareUpload(false, active);
      await this.put(path, profile, { signal: active });
    });
  }

  /**
   * 上传文件数据
   * @param fileName 服务器上的文件名
   * @param fileUri 本地文件的 URI，避免将大文件加载到内存中
   */
  async putFile(
    fileName: string,
    fileUri: string,
    signal?: AbortSignal,
    onProgress?: (info: ProgressInfo) => void
  ): Promise<void> {
    if (!fileName) {
      throw new ValidationError('File name is required');
    }

    if (!fileUri) {
      throw new ValidationError('File URI is required');
    }

    console.log(`[WebDAVClient] Uploading file: ${fileName}`);

    if (!new File(fileUri).exists) {
      throw new ValidationError('Attachment file not found');
    }

    const url = `${this.baseURL}/file/${encodeURIComponent(fileName)}`;
    await this.prepareUpload(true, signal);

    const headers = await this.getHeaders();
    headers['Content-Type'] = 'application/octet-stream';

    try {
      await nativeUploadFile(url, headers, fileUri, signal, onProgress);
      console.log(`[WebDAVClient] File uploaded successfully: ${fileName}`);
    } catch (error) {
      console.error(`[WebDAVClient] Failed to put file ${fileName}:`, error);
      throw error;
    }
  }

  /**
   * 获取服务器时间
   */
  async getServerTime(): Promise<Date> {
    try {
      // WebDAV PROPFIND 请求获取根目录属性
      const response = await this.client.request({
        method: 'PROPFIND',
        url: '/',
        headers: {
          Depth: '0',
        },
      });

      // 尝试从响应头获取时间
      const dateHeader = response.headers['date'];
      if (dateHeader) {
        return new Date(dateHeader);
      }

      return new Date();
    } catch (error) {
      console.error('[WebDAVClient] Failed to get server time:', error);
      return new Date();
    }
  }

  /**
   * 获取服务器版本
   */
  async getVersion(): Promise<string> {
    try {
      // WebDAV 通常会在响应头中包含服务器信息
      const response = await this.client.options('/');
      const serverHeader = response.headers['server'];
      return serverHeader || 'Unknown WebDAV Server';
    } catch (error) {
      console.error('[WebDAVClient] Failed to get version:', error);
      return 'Unknown WebDAV Server';
    }
  }

  /**
   * 获取服务器信息
   */
  async getServerInfo(): Promise<ServerInfo> {
    try {
      const [version, serverTime] = await Promise.all([this.getVersion(), this.getServerTime()]);

      return {
        version,
        serverTime,
        online: true,
      };
    } catch (error) {
      console.error('[WebDAVClient] Failed to get server info:', error);
      return {
        version: 'Unknown',
        serverTime: new Date(),
        online: false,
      };
    }
  }

  private async directoryDeleted(
    headers: Record<string, string>,
    signal?: AbortSignal,
    attempts = 1
  ): Promise<boolean> {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) {
        await waitAsync(new Promise<void>((resolve) => setTimeout(resolve, 250 * attempt)), signal);
      }
      const status = await this.cleanupRequest('PROPFIND', { ...headers, Depth: '0' }, signal);
      if (status === 404) {
        return true;
      }
    }
    return false;
  }

  /** 删除与探测均禁止重定向。仅探测可主动取消，已发出的删除等待结果或独立超时。 */
  private async cleanupRequest(
    method: 'DELETE' | 'PROPFIND',
    headers: Record<string, string>,
    signal?: AbortSignal
  ): Promise<number> {
    const controller = new AbortController();
    const disconnect = subscribeToAbort([signal], () => controller.abort());
    const timeout = setTimeout(() => controller.abort(), this.client.defaults.timeout || 30000);
    try {
      const response = await fetch(this.baseURL + '/file/', {
        method,
        redirect: 'error',
        credentials: 'omit',
        headers,
        signal: controller.signal,
      });
      return response.status;
    } catch (error) {
      if (signal?.aborted) {
        throw abortError();
      }
      if (controller.signal.aborted) {
        throw new TimeoutError('WebDAV ' + method + ' timeout', error);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      disconnect();
    }
  }

  /** 与桌面端一致，专用 file/ 目录在推送前整体清理。多设备同时推送可能相互覆盖。 */
  private async prepareUpload(hasAttachment: boolean, signal?: AbortSignal): Promise<void> {
    // 带查询或片段的地址会让拼接后的 DELETE 落到工作目录。
    const cleanupEnabled = this.deletePreviousFilesOnPush;
    if (cleanupEnabled && /[?#]/.test(this.baseURL)) {
      throw new ValidationError('WebDAV directory URL cannot contain a query or fragment');
    }
    const key = this.accountKey + directoryKey(new URL(this.baseURL));
    // 服务端异步删除或网关超时后，先确认旧目录已经消失，本次不重复发起删除。
    const retryAfter = WebDAVClient.pendingDeletes.get(key);
    const pending = retryAfter !== undefined && Date.now() < retryAfter;
    const headers: Record<string, string> = {};
    const needsAuth = cleanupEnabled || pending;
    if (needsAuth && this.authService) {
      headers.Authorization = this.authService.getAuthHeader();
    }
    let alreadyDeleted = false;
    if (pending) {
      alreadyDeleted = await this.directoryDeleted(headers, signal);
      if (!alreadyDeleted) {
        throw new ServerError('WebDAV directory deletion is still pending', 202);
      }
    }
    WebDAVClient.pendingDeletes.delete(key);
    await this.tryCreateDirectory('/', signal);
    // 准备目录期间新开启的清理策略从下次推送生效，关闭则立即生效。
    const shouldDelete = cleanupEnabled && this.deletePreviousFilesOnPush && !alreadyDeleted;
    if (shouldDelete) {
      if (signal?.aborted) {
        throw abortError();
      }
      let status: number;
      try {
        status = await this.cleanupRequest('DELETE', headers);
        const uncertain =
          status === 202
            ? !(await this.directoryDeleted(headers, signal, 4))
            : [408, 502, 504].includes(status);
        if (uncertain) {
          throw new ServerError('WebDAV directory deletion is still pending', status);
        }
      } catch (error) {
        // 从结果不明确时起保护一分钟，避免慢请求耗尽等待时间。
        WebDAVClient.pendingDeletes.set(key, Date.now() + 60_000);
        if (signal?.aborted) {
          throw abortError();
        }
        throw error;
      }
      if (signal?.aborted) {
        throw abortError();
      }
      // 目录可能不存在或禁止删除。沿用桌面端行为，继续尝试创建并写入。
      if (status >= 300 && status !== 404) {
        console.warn(`[WebDAVClient] DELETE /file/ returned HTTP ${status}`);
      }
    }
    if (hasAttachment || shouldDelete || alreadyDeleted) {
      await this.tryCreateDirectory('/file', signal);
    }
  }

  /** 已有目录也可能拒绝 MKCOL，实际写入结果以 PUT 为准。取消和网络异常仍向上传递。 */
  private async tryCreateDirectory(path: string, signal?: AbortSignal): Promise<void> {
    const { status } = await this.client.request({
      method: 'MKCOL',
      signal,
      url: path,
      validateStatus: () => true,
    });
    if (status < 200 || status >= 300) {
      console.warn(`[WebDAVClient] MKCOL ${path} returned HTTP ${status}`);
    }
  }

  /**
   * 列出目录内容
   */
  async listDirectory(path: string = '/'): Promise<string[]> {
    try {
      await this.client.request({
        method: 'PROPFIND',
        url: path,
        headers: {
          Depth: '1',
        },
      });

      // 解析 WebDAV XML 响应
      // 简化处理，实际应该使用 XML 解析器
      const files: string[] = [];
      // TODO: 实现 XML 解析逻辑
      return files;
    } catch (error) {
      console.error(`[WebDAVClient] Failed to list directory ${path}:`, error);
      throw error;
    }
  }

  /**
   * 删除文件
   */
  async deleteFile(fileName: string): Promise<void> {
    if (!fileName) {
      throw new ValidationError('File name is required');
    }

    try {
      const url = `/file/${encodeURIComponent(fileName)}`;
      await this.delete(url);
    } catch (error) {
      console.error(`[WebDAVClient] Failed to delete file ${fileName}:`, error);
      throw error;
    }
  }

  /**
   * 验证 ProfileDto 数据
   */
  private validateProfile(profile: ProfileDto): void {
    if (!profile) {
      throw new ValidationError('Profile is required');
    }

    if (!profile.type) {
      throw new ValidationError('Profile type is required');
    }

    const validTypes = ['Text', 'Image', 'File', 'Group'];
    if (!validTypes.includes(profile.type)) {
      throw new ValidationError(`Invalid profile type: ${profile.type}`);
    }

    if (typeof profile.text !== 'string') {
      throw new ValidationError('Profile text must be a string');
    }

    if (typeof profile.hasData !== 'boolean') {
      throw new ValidationError('Profile hasData must be a boolean');
    }

    if (profile.hasData && !profile.dataName) {
      throw new ValidationError('Profile dataName is required when hasData is true');
    }
  }

  /**
   * 测试 WebDAV 连接
   * 使用 PROPFIND 验证路径是否为合法文件夹
   */
  async testConnection(signal?: AbortSignal): Promise<void> {
    const { status, data, request } = await this.client.request<string>({
      method: 'PROPFIND',
      url: '/',
      headers: {
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      data: '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>',
      responseType: 'text',
      signal,
    });
    const directoryURL = (request as XMLHttpRequest | undefined)?.responseURL || this.baseURL;
    if (status !== 207 || !isDirectoryResponse(data, directoryURL)) {
      throw new ValidationError('Expected a WebDAV directory');
    }
  }

  /**
   * 上传剪贴板内容
   * 先上传数据文件（如果有），再上传配置
   */
  async putContent(content: ClipboardContent, options?: PutContentOptions): Promise<void> {
    const profile = await contentToProfileDto(content, { signal: options?.signal });
    if (!content.hasData && !profile.hasData) {
      return this.putClipboard(profile, options?.signal);
    }
    const { dataName } = profile;
    const { fileUri } = content;
    if (!dataName || !fileUri) {
      throw new ValidationError('Attachment name and file URI are required');
    }
    await this.runPush(options?.signal, async (active) => {
      await this.putFile(dataName, fileUri, active, options?.onProgress);
      await this.putClipboard(profile, active);
    });
  }
}

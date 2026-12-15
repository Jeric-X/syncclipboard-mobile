/**
 * WebDAV Client
 * Implements SyncClipboard API using WebDAV protocol
 */

import { DOMParser, onErrorStopParsing, type Element } from '@xmldom/xmldom';
import { File } from 'expo-file-system';
import { commitWhenReady } from '@/utils/DedupedOperation';
import { contentToProfileDto } from '@/utils/clipboard/convert';
import { nativeUploadFile, type ProgressInfo } from 'native-util';
import { APIClient, ISyncClipboardAPI, PutContentOptions } from './APIClient';
import { ProfileDto, ServerInfo } from '@/types/api';
import type { ClipboardContent } from '@/types/clipboard';
import { ValidationError, ServerError } from '@/errors';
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

/** 部分 WebDAV 服务会把编码后的问号或井号也当作 URL 分隔符。 */
export function hasUnsupportedWebDAVPath(url: string): boolean {
  return /[?#]|%3f|%23/i.test(url);
}

function checkedWebDAVURL(url: string): string {
  if (hasUnsupportedWebDAVPath(url)) {
    throw new ValidationError('WebDAV directory URL cannot contain ? or #, even when encoded');
  }
  return url;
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
    .map((segment) => encodeURIComponent(decodeURIComponent(segment)))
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

  private deletePreviousFilesOnPush: boolean;

  constructor(config: WebDAVConfig) {
    const { baseURL, username, password, timeout } = config;
    const rawUsername = username ?? '';
    const rawPassword = password ?? '';
    const hasCredentials = Boolean(rawUsername.trim() || rawPassword.trim());
    const authService = hasCredentials ? new AuthService() : undefined;
    authService?.setCredentials(rawUsername, rawPassword);

    super({
      baseURL: checkedWebDAVURL(baseURL),
      timeout,
      authService,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
      },
    });
    this.deletePreviousFilesOnPush = config.deletePreviousFilesOnPush === true;
  }

  override setBaseURL(baseURL: string): void {
    super.setBaseURL(checkedWebDAVURL(baseURL));
  }

  /** 更新当前账号的清理策略，无需重启监听。 */
  setDeletePreviousFilesOnPush(enabled: boolean): void {
    this.deletePreviousFilesOnPush = enabled;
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

  /**
   * 上传剪贴板配置
   */
  async putClipboard(profile: ProfileDto, signal?: AbortSignal): Promise<void> {
    try {
      // 验证输入数据
      this.validateProfile(profile);

      // 附件上传时已创建工作目录。
      if (!profile.hasData) {
        await this.prepareUpload(false, signal);
      }

      // WebDAV PUT 请求上传文件
      await this.put(`/${WebDAVClient.PROFILE_FILENAME}`, profile, signal ? { signal } : undefined);
    } catch (error) {
      console.error('[WebDAVClient] Failed to put clipboard:', error);
      throw error;
    }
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

    await this.prepareUpload(true, signal);

    const url = `${this.baseURL}/file/${encodeURIComponent(fileName)}`;

    const headers = await this.getHeaders();
    headers['Content-Type'] = 'application/octet-stream';

    try {
      await commitWhenReady(signal, () =>
        nativeUploadFile(url, headers, fileUri, signal, onProgress)
      );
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
      if (typeof serverHeader === 'string' && serverHeader.length > 0) {
        return serverHeader;
      }
      return 'Unknown WebDAV Server';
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

  /** 开关只控制清理。仅上传附件时检查并按需创建 file/。 */
  private async prepareUpload(hasAttachment: boolean, signal?: AbortSignal): Promise<void> {
    await this.tryCreateDirectory('/', signal);
    if (this.deletePreviousFilesOnPush) {
      await this.tryDeleteFileDirectory(signal);
    }
    if (!hasAttachment) {
      return;
    }

    const { status } = await this.client.request({
      method: 'PROPFIND',
      url: '/file/',
      headers: { Depth: '1' },
      signal,
      validateStatus: (code) => code === 404 || (code >= 200 && code < 300),
    });
    if (status === 404) {
      await this.client.request({ method: 'MKCOL', url: '/file', signal });
    }
  }

  private async tryDeleteFileDirectory(signal?: AbortSignal): Promise<void> {
    // 通用拦截器会忽略认证头生成错误，禁止以匿名身份清理已配置凭据的目录。
    const headers = this.authService
      ? { Authorization: this.authService.getAuthHeader() }
      : undefined;
    try {
      await commitWhenReady(signal, () => this.client.delete('/file/', { signal, headers }));
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      // 目录可能不存在或禁止删除，继续推送。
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
    const { status, data, request, config } = await this.client.request<string>({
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
    const directoryURL =
      (request as XMLHttpRequest | undefined)?.responseURL || this.client.getUri(config);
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
    if (content.hasData || profile.hasData) {
      if (!profile.dataName || !content.fileUri) {
        throw new ValidationError('Attachment name and file URI are required');
      }
      await this.putFile(profile.dataName, content.fileUri, options?.signal, options?.onProgress);
    }
    await this.putClipboard(profile, options?.signal);
  }
}

/**
 * S3 Client
 * Implements SyncClipboard API using S3-compatible object storage
 * Uses AWS Signature V4 for authentication
 */

import { commitWhenReady } from '@/utils/DedupedOperation';
import { contentToProfileDto } from '@/utils/clipboard/convert';
import { DOMParser, onErrorStopParsing, type Element } from '@xmldom/xmldom';
import axios, { AxiosInstance } from 'axios';
import { sha256 } from 'js-sha256';
import {
  nativeUploadFile,
  nativeDownloadFile,
  nativeCalculateStringMD5Base64,
  nativeCalculateFileMD5Base64,
  type ProgressInfo,
} from 'native-util';
import { ISyncClipboardAPI, PutContentOptions, DownloadProgressCallback } from './APIClient';
import { ProfileDto, ServerInfo } from '@/types/api';
import type { ClipboardContent } from '@/types/clipboard';
import { ValidationError, ServerError, NetworkError, TimeoutError, APIError } from '@/errors';
import { APP_NAME, APP_VERSION } from '@/constants';

/**
 * S3 客户端配置
 */
export interface S3ClientConfig {
  /** S3 兼容端点 URL（AWS 原生留空） */
  serviceURL?: string;
  /** AWS 区域 */
  region?: string;
  /** 存储桶名称 */
  bucketName: string;
  /** 对象 key 前缀 */
  objectPrefix?: string;
  /** 是否使用路径风格寻址 */
  forcePathStyle?: boolean;
  deletePreviousFilesOnPush?: boolean;
  /** Access Key ID */
  accessKeyId: string;
  /** Secret Access Key */
  secretAccessKey: string;
  /** 超时时间（毫秒） */
  timeout?: number;
}

/**
 * 已解析的端点信息
 */
interface ResolvedEndpoint {
  baseURL: string;
  host: string;
  /** 用于 SigV4 的端点子路径和路径寻址下的桶名。 */
  canonicalBucketPath: string;
}

const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';
const PROFILE_FILENAME = 'SyncClipboard.json';
const FILE_FOLDER = 'file';

function isMissingDeleteMd5(error: unknown): boolean {
  if (!axios.isAxiosError(error)) {
    return false;
  }
  const data = error.response?.data;
  return (
    typeof data === 'string' &&
    /<Message>\s*Missing required header for this request: Content-MD5\s*<\/Message>/.test(data)
  );
}

function childText(parent: Element, name: string): string | undefined {
  return (
    Array.from(parent.children).find((child) => child.localName === name)?.textContent ?? undefined
  );
}

/** S3 批量删除使用 XML 文本，不能把对象名直接拼入请求体。 */
function deleteBody(keys: string[]): string {
  const objects = keys.map((key) => {
    const escaped = key
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\r/g, '&#13;');
    return `<Object><Key>${escaped}</Key></Object>`;
  });
  return `<Delete xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${objects.join('')}<Quiet>true</Quiet></Delete>`;
}

/**
 * S3 兼容对象存储客户端
 * 使用 AWS Signature V4 认证
 */
export class S3Client implements ISyncClipboardAPI {
  private client: AxiosInstance;
  private endpoint: ResolvedEndpoint;
  private region: string;
  private objectPrefix: string;
  private bucketName: string;
  private deletePreviousFilesOnPush: boolean;
  private accessKeyId: string;
  private secretAccessKey: string;

  constructor(config: S3ClientConfig) {
    this.validateConfig(config);

    this.region = (config.region || 'us-east-1').trim();
    this.objectPrefix = (config.objectPrefix || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    this.bucketName = config.bucketName.trim();
    this.deletePreviousFilesOnPush = config.deletePreviousFilesOnPush === true;
    this.accessKeyId = config.accessKeyId.trim();
    this.secretAccessKey = config.secretAccessKey;

    this.endpoint = this.resolveEndpoint(config);

    this.client = axios.create({
      timeout: config.timeout || 30000,
      // S3 返回 XML，不自动解析
      transformResponse: (data) => data,
      headers: {
        'User-Agent': `${APP_NAME}/${APP_VERSION}`,
      },
    });
  }

  setDeletePreviousFilesOnPush(enabled: boolean): void {
    this.deletePreviousFilesOnPush = enabled;
  }

  // ─── ISyncClipboardAPI 实现 ────────────────────────────────────

  /**
   * 获取剪贴板配置
   */
  async getClipboard(signal?: AbortSignal): Promise<ProfileDto> {
    const key = this.buildObjectKey(PROFILE_FILENAME);

    try {
      const { url, headers } = this.signRequest('GET', key);
      const response = await this.client.get(url, { headers, signal });

      const profile: ProfileDto =
        typeof response.data === 'string' ? JSON.parse(response.data) : response.data;
      this.validateProfile(profile);
      return profile;
    } catch (error) {
      // 404 表示远程剪贴板为空（首次连接），返回默认空配置
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        return { type: 'Text', text: '', hasData: false } as ProfileDto;
      }
      console.error('[S3Client] Failed to get clipboard:', error);
      throw this.wrapError(error);
    }
  }

  /**
   * 上传剪贴板配置
   */
  async putClipboard(profile: ProfileDto, signal?: AbortSignal): Promise<void> {
    this.validateProfile(profile);

    const key = this.buildObjectKey(PROFILE_FILENAME);
    const body = JSON.stringify(profile);

    try {
      const contentMD5 = nativeCalculateStringMD5Base64(body);
      // 附件已在 putFile 上传前清理过，不能再删除刚上传的对象。
      if (!profile.hasData) {
        await this.cleanupPreviousFiles(signal);
      }
      const extraHeaders: Record<string, string> = {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-MD5': contentMD5,
      };
      await commitWhenReady(signal, () => {
        const { url, headers } = this.signRequest('PUT', key, extraHeaders);
        return this.client.put(url, body, { headers, signal });
      });
    } catch (error) {
      console.error('[S3Client] Failed to put clipboard:', error);
      throw this.wrapError(error);
    }
  }

  /**
   * 下载文件到指定路径
   */
  async downloadFile(
    fileName: string,
    destinationUri: string,
    signal?: AbortSignal,
    onProgress?: DownloadProgressCallback
  ): Promise<string> {
    if (!fileName) throw new ValidationError('File name is required');
    if (!destinationUri) throw new ValidationError('Destination URI is required');

    const key = this.buildObjectKey(`${FILE_FOLDER}/${fileName}`);

    try {
      const { url, headers } = this.signRequest('GET', key);
      console.log(`[S3Client] Downloading file ${fileName} to ${destinationUri}`);
      await nativeDownloadFile(url, headers, destinationUri, signal, onProgress);
      console.log(`[S3Client] File downloaded successfully: ${fileName}`);
      return destinationUri;
    } catch (error) {
      console.error(`[S3Client] Failed to download file ${fileName}:`, error);
      throw this.wrapError(error);
    }
  }

  /**
   * 上传文件
   */
  async putFile(
    fileName: string,
    fileUri: string,
    signal?: AbortSignal,
    onProgress?: (info: ProgressInfo) => void
  ): Promise<void> {
    if (!fileName) throw new ValidationError('File name is required');
    if (!fileUri) throw new ValidationError('File URI is required');

    const key = this.buildObjectKey(`${FILE_FOLDER}/${fileName}`);

    try {
      const contentMD5 = await nativeCalculateFileMD5Base64(fileUri, signal);
      await this.cleanupPreviousFiles(signal);
      await this.ensureFileFolderExists(signal);
      const extraHeaders: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
        'Content-MD5': contentMD5,
      };
      await commitWhenReady(signal, () => {
        const { url, headers } = this.signRequest('PUT', key, extraHeaders);
        console.log(`[S3Client] Uploading file: ${fileName}`);
        return nativeUploadFile(url, headers, fileUri, signal, onProgress);
      });
      console.log(`[S3Client] File uploaded successfully: ${fileName}`);
    } catch (error) {
      console.error(`[S3Client] Failed to put file ${fileName}:`, error);
      throw this.wrapError(error);
    }
  }

  /**
   * 上传剪贴板内容（先上传文件，再上传配置）
   */
  async putContent(content: ClipboardContent, options?: PutContentOptions): Promise<void> {
    try {
      console.log('[S3Client] Starting putContent:', {
        type: content.type,
        hasData: content.hasData,
        fileName: content.fileName,
      });

      const profile = await contentToProfileDto(content, { signal: options?.signal });

      if (content.hasData || profile.hasData) {
        if (!profile.hasData || !profile.dataName || !content.fileUri) {
          throw new ValidationError('Attachment name and file URI are required');
        }
        console.log(`[S3Client] Uploading data file: ${profile.dataName}`);
        await this.putFile(profile.dataName, content.fileUri, options?.signal, options?.onProgress);
      }

      console.log('[S3Client] Uploading profile...');
      await this.putClipboard(profile, options?.signal);
      console.log('[S3Client] putContent completed successfully');
    } catch (error) {
      console.error('[S3Client] Failed to put content:', error);
      throw error;
    }
  }

  /**
   * 获取服务器时间（S3 从响应头 Date 获取）
   */
  async getServerTime(signal?: AbortSignal): Promise<Date> {
    try {
      const response = await this.listObjects(signal);
      const dateHeader = response.headers['date'];
      return dateHeader ? new Date(dateHeader) : new Date();
    } catch {
      return new Date();
    }
  }

  /**
   * 获取服务器版本
   */
  async getVersion(): Promise<string> {
    return 'S3 Compatible Storage';
  }

  /**
   * 获取服务器信息
   */
  async getServerInfo(): Promise<ServerInfo> {
    try {
      const serverTime = await this.getServerTime();
      return {
        version: 'S3 Compatible Storage',
        serverTime,
        online: true,
      };
    } catch {
      return {
        version: 'S3 Compatible Storage',
        serverTime: new Date(),
        online: false,
      };
    }
  }

  /**
   * 测试连接（ListObjectsV2）
   */
  async testConnection(signal?: AbortSignal): Promise<void> {
    try {
      await this.listObjects(signal);
      console.log('[S3Client] Connection test succeeded');
    } catch (error) {
      if (axios.isAxiosError(error) && error.response) {
        console.error(
          '[S3Client] Connection test failed:',
          error.response.status,
          error.response.data
        );
      } else {
        console.error('[S3Client] Connection test failed:', error);
      }
      throw this.wrapError(error);
    }
  }

  // ─── S3 内部方法 ──────────────────────────────────────────────

  private async listObjects(signal?: AbortSignal) {
    try {
      return await this.listPrefix(this.objectPrefix, signal);
    } catch (error) {
      // 先按桌面端的前缀列举。旧账号可能仅获准列举带末尾斜杠的目录。
      const denied = axios.isAxiosError(error) && error.response?.status === 403;
      if (!denied || !this.objectPrefix || signal?.aborted) {
        throw error;
      }
      return this.listPrefix(`${this.objectPrefix}/`, signal);
    }
  }

  private listPrefix(prefix: string, signal?: AbortSignal, maxKeys = 1, token?: string) {
    const query = this.buildCanonicalQueryString({
      'list-type': '2',
      'max-keys': String(maxKeys),
      prefix,
      ...(token && { 'continuation-token': token }),
    });
    const { url, headers } = this.signRequest('GET', '', {}, query);
    return this.client.get<string>(url, { headers, signal });
  }

  /** 按桌面端的顺序，逐页清空当前桶内专用的 file/ 前缀，包括子目录。 */
  private async cleanupPreviousFiles(signal?: AbortSignal): Promise<void> {
    if (!this.deletePreviousFilesOnPush) {
      return;
    }
    const prefix = this.buildObjectKey(`${FILE_FOLDER}/`);
    const tokens = new Set<string>();
    let token: string | undefined;
    do {
      const { data } = await this.listPrefix(prefix, signal, 1000, token);
      const parser = new DOMParser({ onError: onErrorStopParsing });
      const root = parser.parseFromString(data, 'application/xml').documentElement;
      if (root?.localName !== 'ListBucketResult') {
        throw new ValidationError('Expected an S3 object listing');
      }
      const bucket = childText(root, 'Name');
      const listedPrefix = childText(root, 'Prefix');
      const decode = childText(root, 'EncodingType') === 'url' ? decodeURIComponent : String;
      const wrongBucket = bucket !== undefined && bucket !== this.bucketName;
      const wrongPrefix = listedPrefix !== undefined && decode(listedPrefix) !== prefix;
      if (wrongBucket || wrongPrefix) {
        throw new ValidationError('Unexpected S3 bucket or prefix');
      }

      const keys = Array.from(root.children)
        .filter((entry) => entry.localName === 'Contents')
        .map((entry) => decode(childText(entry, 'Key') ?? ''));
      if (keys.some((key) => !key.startsWith(prefix))) {
        throw new ValidationError('Unexpected object outside the S3 file prefix');
      }
      token = undefined;
      if (childText(root, 'IsTruncated') === 'true') {
        token = childText(root, 'NextContinuationToken');
        if (!token || tokens.has(token)) {
          throw new ValidationError('Invalid S3 continuation token');
        }
        tokens.add(token);
      }
      if (keys.length) {
        await commitWhenReady(signal, () => this.deleteObjects(keys, signal));
      }
    } while (token);
  }

  private async deleteObjects(keys: string[], signal?: AbortSignal): Promise<void> {
    const body = deleteBody(keys);
    const { url, headers } = this.signRequest(
      'POST',
      '',
      {
        'Content-Type': 'application/xml',
        'Content-MD5': nativeCalculateStringMD5Base64(body),
      },
      'delete='
    );
    try {
      const { data } = await this.client.post<string>(url, body, { headers, signal });
      const parser = new DOMParser({ onError: onErrorStopParsing });
      const result = parser.parseFromString(data, 'application/xml').documentElement;
      // DeleteObjects 即使返回 HTTP 200，也可能只删除了部分对象。
      if (
        result?.localName !== 'DeleteResult' ||
        result.getElementsByTagNameNS('*', 'Error').length
      ) {
        throw new ServerError(this.extractS3ErrorMessage(data), 200);
      }
    } catch (error) {
      if (!isMissingDeleteMd5(error)) {
        throw error;
      }
      // 与桌面端一致，仅在服务端报缺少 Content-MD5 时退回逐个删除。
      for (const key of keys) {
        if (key.split('/').some((part) => part === '.' || part === '..')) {
          throw new ValidationError('Unsafe S3 object path for individual deletion');
        }
        await commitWhenReady(signal, () => {
          const request = this.signRequest('DELETE', key);
          return this.client.delete(request.url, { headers: request.headers, signal });
        });
      }
    }
  }

  /** 与桌面端一样，仅在标记不存在时创建。目录初始化失败不阻止附件上传。 */
  private async ensureFileFolderExists(signal?: AbortSignal): Promise<void> {
    const key = this.buildObjectKey(`${FILE_FOLDER}/`);
    try {
      const { url, headers } = this.signRequest('HEAD', key);
      await this.client.head(url, { headers, signal });
      return;
    } catch (error) {
      if (signal?.aborted || axios.isCancel(error)) {
        throw this.wrapError(error);
      }
      if (!axios.isAxiosError(error) || error.response?.status !== 404) {
        console.warn(
          '[S3Client] Failed to check file folder marker:',
          this.wrapError(error).message
        );
        return;
      }
    }

    try {
      const { url, headers } = this.signRequest('PUT', key, {
        'Content-Type': 'application/x-directory',
        'Content-MD5': nativeCalculateStringMD5Base64(''),
      });
      await this.client.put(url, '', { headers, signal });
    } catch (error) {
      if (signal?.aborted || axios.isCancel(error)) {
        throw this.wrapError(error);
      }
      console.warn(
        '[S3Client] Failed to create file folder marker:',
        this.wrapError(error).message
      );
    }
  }

  /**
   * 构建对象 Key（含前缀）
   */
  private buildObjectKey(relativePath: string): string {
    const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!this.objectPrefix) return normalized;
    if (!normalized) return this.objectPrefix;
    return `${this.objectPrefix}/${normalized}`;
  }

  /**
   * 解析 S3 端点
   */
  private resolveEndpoint(config: S3ClientConfig): ResolvedEndpoint {
    const serviceURL = config.serviceURL?.trim();
    const url = new URL(serviceURL || this.awsEndpoint());
    const bucket = config.bucketName.trim();
    const forcePathStyle = !!serviceURL && config.forcePathStyle;
    const pathStyle = forcePathStyle || !this.canUseVirtualHost(url, bucket);
    const host = pathStyle ? url.host : `${bucket}.${url.host}`;
    const endpointPath = url.pathname.replace(/\/+$/, '');
    const bucketPath = pathStyle ? `/${this.uriEncode(bucket)}` : '';
    // 桌面 AWSSDK.S3 保留端点的转义路径，签名时再对该路径编码。对象 key 独立编码一次。
    return {
      baseURL: `${url.protocol}//${host}${endpointPath}${bucketPath}`,
      host,
      canonicalBucketPath: this.encodePath(endpointPath) + bucketPath,
    };
  }

  private awsEndpoint(): string {
    if (this.region === 'us-east-1') {
      return 'https://s3.amazonaws.com';
    }
    const suffix = this.region.startsWith('cn-') ? 'amazonaws.com.cn' : 'amazonaws.com';
    return `https://s3.${this.region}.${suffix}`;
  }

  /** 对齐桌面 AWS SDK 的桶名和端点寻址规则。 */
  private canUseVirtualHost(url: URL, bucket: string): boolean {
    const ipv4 = /^\d+\.\d+\.\d+\.\d+$/;
    // Expo 无法解析在 IP 地址前拼接桶名的 URL，包括 HTTP 下带点的桶名。
    if (url.hostname.includes(':') || ipv4.test(url.hostname)) {
      return false;
    }
    if (url.protocol === 'https:' && bucket.includes('.')) {
      return false;
    }
    if (bucket.length < 3 || bucket.length > 63 || ipv4.test(bucket)) {
      return false;
    }
    return bucket.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label));
  }

  // ─── AWS Signature V4 ────────────────────────────────────────

  /** 实际 URL 和 SigV4 签名共用已编码的对象 key 和查询串。 */
  private signRequest(
    method: string,
    key: string,
    extraHeaders: Record<string, string> = {},
    canonicalQueryString = ''
  ): { url: string; headers: Record<string, string> } {
    const encodedKey = this.encodePath(key);
    const canonicalUri = `${this.endpoint.canonicalBucketPath}/${encodedKey}`;
    const query = canonicalQueryString ? `?${canonicalQueryString}` : '';
    const url = `${this.endpoint.baseURL}/${encodedKey}${query}`;
    const now = new Date();
    const amzDate = this.formatAmzDate(now);
    const dateStamp = amzDate.substring(0, 8);

    // 构建要签名的 headers
    const headers: Record<string, string> = {
      host: this.endpoint.host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': UNSIGNED_PAYLOAD,
      ...extraHeaders,
    };

    // 1. 构建 Canonical Request
    const { canonicalHeaders, signedHeaders } = this.buildCanonicalHeaders(headers);
    const payloadHash = UNSIGNED_PAYLOAD;

    const canonicalRequest = [
      method.toUpperCase(),
      canonicalUri,
      canonicalQueryString,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    console.debug(
      '[S3Client] Canonical Request:',
      JSON.stringify({
        method: method.toUpperCase(),
        canonicalUri,
        canonicalQueryString,
        signedHeaders,
        host: headers.host,
        region: this.region,
      })
    );

    // 2. 构建 String to Sign
    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256(canonicalRequest),
    ].join('\n');

    // 3. 计算签名
    const signingKey = this.deriveSigningKey(dateStamp);
    const signature = sha256.hmac(signingKey, stringToSign);

    // 4. 构建 Authorization 头
    headers['Authorization'] =
      `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, ` +
      `Signature=${signature}`;

    // 移除 host 头（由 HTTP 客户端自动添加）
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() !== 'host') {
        result[key] = value;
      }
    }
    return { url, headers: result };
  }

  /**
   * 派生 AWS Sig V4 签名密钥
   */
  private deriveSigningKey(dateStamp: string): number[] {
    const kDate = sha256.hmac
      .create('AWS4' + this.secretAccessKey)
      .update(dateStamp)
      .array();
    const kRegion = sha256.hmac.create(kDate).update(this.region).array();
    const kService = sha256.hmac.create(kRegion).update('s3').array();
    const kSigning = sha256.hmac.create(kService).update('aws4_request').array();
    return kSigning;
  }

  /**
   * 格式化 AMZ 日期：20260419T120000Z
   */
  private formatAmzDate(date: Date): string {
    return date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  }

  /** 保留对象名中的连续斜杠及目录标记的末尾斜杠。 */
  private encodePath(path: string): string {
    return path
      .split('/')
      .map((segment) => this.uriEncode(segment))
      .join('/');
  }

  /** AWS 仅保留 RFC 3986 非保留字符。 */
  private uriEncode(str: string): string {
    return encodeURIComponent(str).replace(
      /[!'()*]/g,
      (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
    );
  }

  /**
   * 构建 canonical query string（参数按字典序排列）
   */
  private buildCanonicalQueryString(params: Record<string, string>): string {
    return Object.keys(params)
      .sort()
      .map((key) => `${this.uriEncode(key)}=${this.uriEncode(params[key])}`)
      .join('&');
  }

  /**
   * 构建 canonical headers 和 signed headers
   */
  private buildCanonicalHeaders(headers: Record<string, string>): {
    canonicalHeaders: string;
    signedHeaders: string;
  } {
    const sorted = Object.entries(headers)
      .map(([k, v]) => [k.toLowerCase().trim(), v.trim()] as const)
      .sort(([a], [b]) => a.localeCompare(b));

    const canonicalHeaders = sorted.map(([k, v]) => `${k}:${v}\n`).join('');
    const signedHeaders = sorted.map(([k]) => k).join(';');

    return { canonicalHeaders, signedHeaders };
  }

  // ─── 工具方法 ─────────────────────────────────────────────────

  /**
   * 验证配置
   */
  private validateConfig(config: S3ClientConfig): void {
    if (!config.bucketName?.trim()) {
      throw new ValidationError('Bucket name is required');
    }
    if (!config.accessKeyId?.trim()) {
      throw new ValidationError('Access Key ID is required');
    }
    if (!config.secretAccessKey) {
      throw new ValidationError('Secret Access Key is required');
    }
  }

  /**
   * 验证 ProfileDto
   */
  private validateProfile(profile: ProfileDto): void {
    if (!profile) throw new ValidationError('Profile is required');
    if (!profile.type) throw new ValidationError('Profile type is required');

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
   * 包装错误为统一格式
   */
  private wrapError(error: unknown): Error {
    if (error instanceof APIError) return error;

    if (axios.isAxiosError(error)) {
      if (error.code === 'ERR_CANCELED' || error.name === 'CanceledError') {
        const cancelError = new APIError('Request cancelled');
        cancelError.name = 'AbortError';
        return cancelError;
      }
      if (!error.response) {
        if (error.code === 'ECONNABORTED' || error.message.includes('timeout')) {
          return new TimeoutError('Request timeout', error);
        }
        return new NetworkError('Network request failed', error);
      }
      const { status, data } = error.response;
      if (status === 401 || status === 403) {
        const detail = typeof data === 'string' ? this.extractS3ErrorMessage(data) : '';
        return new ServerError(
          detail || 'S3 authentication failed: check Access Key and Secret',
          status,
          data
        );
      }
      if (status === 404) {
        return new ServerError('S3 object not found', status, data);
      }
      const msg = typeof data === 'string' ? this.extractS3ErrorMessage(data) : `HTTP ${status}`;
      return new ServerError(msg, status, data);
    }

    return error instanceof Error ? error : new Error(String(error));
  }

  /**
   * 从 S3 XML 错误响应中提取错误消息
   */
  private extractS3ErrorMessage(xml: string): string {
    const codeMatch = xml.match(/<Code>(.*?)<\/Code>/);
    const messageMatch = xml.match(/<Message>(.*?)<\/Message>/);
    if (codeMatch && messageMatch) {
      return `S3 Error: ${codeMatch[1]} - ${messageMatch[1]}`;
    }
    if (messageMatch) {
      return `S3 Error: ${messageMatch[1]}`;
    }
    return 'S3 request failed';
  }
}

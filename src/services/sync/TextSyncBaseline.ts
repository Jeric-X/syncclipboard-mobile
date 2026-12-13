import { configService } from '../ConfigService';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { sha256 } from 'js-sha256';
import type { ServerConfig } from '@/types/api';
import type { ClipboardContent } from '@/types/clipboard';
import { abortError, AsyncSemaphore, throwIfAborted } from '@/utils/async';
import { calculateTextHash } from '@/utils/hash';

const KEY = '@syncclipboard/text-baseline';

interface Pair {
  local: string;
  remote: string;
}

function targetKey(server?: ServerConfig): string | undefined {
  if (!server) {
    return undefined;
  }
  const { id, type, url, username, region, bucketName, objectPrefix, forcePathStyle } = server;
  return sha256(
    JSON.stringify([id, type, url, username, region, bucketName, objectPrefix, forcePathStyle])
  );
}

/** 长文本只能使用全文指纹，不能把预览当作完整内容。 */
export async function textFingerprint(content: ClipboardContent | null) {
  if (content?.type !== 'Text') {
    return null;
  }
  if (content.hasData) {
    return content.profileHash || null;
  }
  if (!content.text) {
    return null;
  }
  return content.profileHash || calculateTextHash(content.text);
}

/** 只保留当前目标最后确认的一对指纹。切换目标时旧写入不能更新新基准。 */
export class TextSyncBaseline {
  private target?: string;
  private initialized = false;
  private storage = Promise.resolve();
  private readonly writes = new AsyncSemaphore(1);
  private targetVersion = 0;
  private generation = 0;
  private busy = 0;
  verifyRemote?: (content: ClipboardContent, signal?: AbortSignal) => Promise<boolean>;
  private versions = { local: 0, remote: 0 };

  select(server?: ServerConfig) {
    const key = targetKey(server);
    if (this.initialized && key === this.target) {
      return false;
    }
    if (this.initialized || !key) {
      this.persist(() => AsyncStorage.removeItem(KEY));
    }
    this.initialized = true;
    this.target = key;
    this.targetVersion++;
    this.generation++;
    return true;
  }

  async initialize() {
    if (!this.initialized) {
      const server = await configService.getActiveServer();
      if (!this.initialized) {
        this.select(server ?? undefined);
      }
    }
  }

  /** 非文本上传后再出现相同文本，也不能沿用上传前的比较基准。 */
  remoteReplaced() {
    this.persist(() => AsyncStorage.removeItem(KEY));
    this.versions.remote++;
    this.generation++;
  }

  /** 在开始拉取远端时记录来源版本，下载附件期间的上传会使旧内容失效。 */
  remoteCheckpoint() {
    const version = this.targetVersion;
    const remote = this.versions.remote;
    const sameTarget = () => version === this.targetVersion;
    return Object.assign(() => sameTarget() && remote === this.versions.remote, { sameTarget });
  }

  /** 检查期间若有人已开始写入，不能再使用旧快照做决定。 */
  checkpoint() {
    const generation = this.generation;
    const ready = !!this.target && this.busy === 0;
    return () => ready && generation === this.generation;
  }

  private persist(operation: () => Promise<void>) {
    this.storage = this.storage.then(operation).catch((error) => {
      console.warn('[TextSyncBaseline] Failed to persist baseline', error);
    });
    return this.storage;
  }

  async read(): Promise<Pair | null> {
    await this.storage;
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw || !this.target) {
      return null;
    }
    const pair = JSON.parse(raw);
    if (pair?.target !== this.target) {
      return null;
    }
    if (typeof pair.local !== 'string' || typeof pair.remote !== 'string') {
      return null;
    }
    return { local: pair.local, remote: pair.remote };
  }

  confirm(pair: Pair) {
    const target = this.target;
    if (target) {
      return this.persist(() => AsyncStorage.setItem(KEY, JSON.stringify({ target, ...pair })));
    }
  }

  /** 与手动同步共用写入顺序。分享的内容不一定来自本机剪贴板，不能确认两端相同。 */
  async write<T>(
    operation: () => Promise<T>,
    syncedContent: (result: T) => ClipboardContent | undefined,
    signal?: AbortSignal,
    destination: 'local' | 'remote' | 'share' = 'remote',
    remote?: ClipboardContent
  ): Promise<T> {
    if (!this.initialized) {
      await this.initialize();
    }
    if (!this.target) {
      return operation();
    }
    const version = this.targetVersion;
    const source = destination === 'local' ? 'remote' : 'local';
    const sourceVersion = this.versions[source];
    this.generation++;
    this.busy++;
    try {
      await this.writes.acquire(...(signal ? [signal] : []));
      try {
        throwIfAborted(signal);
        if (version !== this.targetVersion) {
          throw abortError();
        }
        if (destination !== 'share' && sourceVersion !== this.versions[source]) {
          // 服务端确认上传前可能已收到下一条推送，重新读取才能区分新内容和旧快照。
          const stillCurrent = remote && (await this.verifyRemote?.(remote, signal));
          if (!stillCurrent || version !== this.targetVersion) {
            throw abortError();
          }
          throwIfAborted(signal);
        }
        const result = await operation();
        if (destination === 'local' && result === undefined) {
          return result;
        }
        this.versions[destination === 'local' ? 'local' : 'remote']++;
        const content = syncedContent(result);
        if (content) {
          try {
            const fingerprint = await textFingerprint(content);
            const previous = destination === 'share' ? await this.read() : null;
            const local = destination === 'share' ? previous?.local : fingerprint;
            const current = version === this.targetVersion && !signal?.aborted;
            if (local && fingerprint && current) {
              await this.confirm({ local, remote: fingerprint });
            }
          } catch (error) {
            console.warn('[TextSyncBaseline] Failed to identify written text', error);
          }
        }
        return result;
      } finally {
        this.writes.release();
      }
    } finally {
      this.busy--;
    }
  }
}

export const textSyncBaseline = new TextSyncBaseline();

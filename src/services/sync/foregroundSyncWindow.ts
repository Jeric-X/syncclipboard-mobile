import AsyncStorage from '@react-native-async-storage/async-storage';
import { sha256 } from 'js-sha256';
import type { ServerConfig } from '@/types/api';
import type { ClipboardContent } from '@/types/clipboard';
import type { AppConfig } from '@/types/storage';
import { ConflictResolution } from '@/types/sync';
import { getAutoSyncSignal, getAutoSyncPauseVersion, pauseAutoSync } from './autoSyncPause';
import { subscribeToAbort } from '@/utils/async';
import { isSameContent } from './clipboardTransfer';

const key = '@syncclipboard/foreground-sync';
type Side = 'local' | 'remote';
type Pair = Record<Side, string>;
type Round = Partial<Record<Side, ClipboardContent | null>>;
type Apply = (source: Side, content: ClipboardContent, signal: AbortSignal) => Promise<void>;

function targetId(server?: ServerConfig) {
  if (!server) {
    return '';
  }
  const { id, type, url, username, region, bucketName, objectPrefix, forcePathStyle } = server;
  return sha256(
    JSON.stringify([id, type, url, username, region, bucketName, objectPrefix, forcePathStyle])
  );
}

function fingerprint(content: ClipboardContent) {
  // 内联内容可直接计算摘要，附件不能用预览文字代替原始数据。
  const hash =
    content.profileHash ||
    content.transferDataHash?.toUpperCase() ||
    (!content.hasData && typeof content.text === 'string'
      ? sha256(content.text).toUpperCase()
      : undefined);
  return hash ? content.type + ':' + hash : undefined;
}

function direction(previous: Pair | undefined, current: Pair, rule: ConflictResolution) {
  if (!previous || current.local === current.remote) {
    return;
  }
  const local = current.local !== previous.local;
  const remote = current.remote !== previous.remote;
  if (local && remote) {
    return rule;
  }
  if (local) {
    return ConflictResolution.UseLocal;
  }
  if (remote) {
    return ConflictResolution.UseRemote;
  }
}

/** 监听器照常读取，窗口只负责暂停自动同步并在到期时判定一次。 */
export class ForegroundSyncWindow {
  private target?: string;
  private round?: Round;
  private controller?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private readonly awaiting = new Set<Side>();
  private readonly late = new WeakSet<ClipboardContent>();
  private pending?: { content: ClipboardContent; pair: Pair } | null;
  private writes = Promise.resolve();
  private rule = ConflictResolution.Skip;
  enabled = false;

  configure(config: AppConfig) {
    const target = targetId(config.servers[config.activeServerIndex]);
    const changed = target !== this.target;
    this.enabled = !!target && config.autoSync && config.conflictWindowMs > 0;
    this.rule = config.conflictResolution;
    if (changed || !this.enabled) {
      this.cancel();
    }
    if (changed && this.target !== undefined) {
      this.save();
    }
    this.target = target;
    return changed;
  }

  start(config: AppConfig, apply: Apply) {
    this.cancel();
    this.configure(config);
    if (!this.enabled) {
      return;
    }
    this.generation++;
    const round: Round = {};
    this.round = round;
    const controller = new AbortController();
    this.controller = controller;
    const alreadyPaused = getAutoSyncSignal().aborted;
    const release = pauseAutoSync(controller.signal);
    const version = getAutoSyncPauseVersion();
    this.timer = setTimeout(() => {
      this.round = undefined;
      // 本机返回 null 时跳过本轮，但下一次复制要放行。远端离线则等首次成功拉取。
      if (round.local === undefined) {
        this.awaiting.add('local');
      }
      if (!round.remote) {
        this.awaiting.add('remote');
      }
      release();
      if (alreadyPaused || version !== getAutoSyncPauseVersion()) {
        return;
      }
      const { local, remote } = round;
      if (local && remote) {
        this.pending = null;
        const disconnect = subscribeToAbort([getAutoSyncSignal()], () => controller.abort());
        void this.resolve(local, remote, controller.signal, apply)
          .catch((error) => {
            if (!controller.signal.aborted) {
              console.warn('[ForegroundSyncWindow] Failed to sync clipboard', error);
            }
          })
          .finally(() => {
            disconnect();
            if (this.controller === controller) {
              this.pending = undefined;
            }
          });
      }
    }, config.conflictWindowMs);
  }

  cancel() {
    clearTimeout(this.timer);
    this.controller?.abort();
    this.controller = undefined;
    this.round = undefined;
    this.pending = undefined;
    this.awaiting.clear();
  }

  /** 在去重前收集本轮读取，拒绝、离线和未变化的结果都不能用界面缓存替代。 */
  beginRead(side: Side, push = false) {
    const round = this.round;
    const generation = this.generation;
    // 重复轮询尚未返回时保留窗口内最近一次完成的读取。
    if (round && round[side] === undefined) {
      round[side] = null;
    }
    return (content: ClipboardContent | null) => {
      // 请求可能抛错而根本没有结果。只有成功读取才能结束首次读取保护。
      const latePull =
        content && generation === this.generation && this.awaiting.delete(side) && !push;
      const expired = round && round !== this.round && !round[side];
      if (generation !== this.generation || expired || latePull) {
        if (content) {
          this.late.add(content);
        }
        return;
      }
      if (content) {
        this.late.delete(content);
      }
      if (round && round === this.round) {
        round[side] = content;
      }
    };
  }

  get needsRemoteRead() {
    return !!this.round && this.round.remote === undefined;
  }

  resetRemote() {
    if (this.round) {
      delete this.round.remote;
    }
  }

  isLate(content: ClipboardContent) {
    return this.late.has(content);
  }

  /** 窗口外的新变化优先于尚未完成的窗口决定。 */
  onChange(content: ClipboardContent) {
    if (this.pending === null || (this.pending && !isSameContent(this.pending.content, content))) {
      this.cancel();
    }
  }

  private async read(target: string): Promise<Pair | undefined> {
    const raw = await AsyncStorage.getItem(key);
    const pair = raw && JSON.parse(raw);
    if (
      pair?.target === target &&
      typeof pair.local === 'string' &&
      typeof pair.remote === 'string'
    ) {
      return pair;
    }
  }

  private save(pair?: Pair, share = false) {
    const target = this.target;
    this.writes = this.writes
      .then(async () => {
        if (!target || !pair) {
          return AsyncStorage.removeItem(key);
        }
        const local = share ? (await this.read(target))?.local : pair.local;
        if (local) {
          await AsyncStorage.setItem(key, JSON.stringify({ target, local, remote: pair.remote }));
        }
      })
      .catch((error) => console.warn('[ForegroundSyncWindow] Failed to save baseline', error));
  }

  /** 附件只下载时保留窗口看到的本机内容，避免下次误判成本机新变化。 */
  downloaded(content: ClipboardContent) {
    if (this.pending && isSameContent(this.pending.content, content)) {
      this.save(this.pending.pair);
    } else {
      this.confirmed(content, true);
    }
  }

  /** 仅确认完成的写入。分享上传不会改变本机剪贴板。 */
  confirmed(content: ClipboardContent, share = false, server?: ServerConfig) {
    if (server && this.target === undefined) {
      this.target = targetId(server);
    }
    if (!this.target || (server && this.target !== targetId(server))) {
      return;
    }
    this.onChange(content);
    if (this.round) {
      this.cancel();
    }
    const hash = fingerprint(content);
    this.save(hash ? { local: hash, remote: hash } : undefined, share);
  }

  private async resolve(
    local: ClipboardContent,
    remote: ClipboardContent,
    signal: AbortSignal,
    apply: Apply
  ) {
    const left = fingerprint(local);
    const right = fingerprint(remote);
    if (!left || !right || !this.target) {
      return;
    }
    const current = { local: left, remote: right };
    await this.writes;
    const previous = await this.read(this.target);
    if (signal.aborted || getAutoSyncSignal().aborted) {
      return;
    }
    if (previous?.local === left && previous.remote === right) {
      return;
    }
    const source = direction(previous, current, this.rule);
    if (!source || source === ConflictResolution.Skip) {
      this.save(current);
      return;
    }
    const selected = source === ConflictResolution.UseLocal ? local : remote;
    // WebDAV、S3 首次连接明确返回空内容，可建立基准，但不能据此清空另一端。
    if (!selected.hasData && !selected.text) {
      this.save(current);
      return;
    }
    this.pending = { content: selected, pair: current };
    await apply(source, selected, signal);
  }
}

export const foregroundSyncWindow = new ForegroundSyncWindow();

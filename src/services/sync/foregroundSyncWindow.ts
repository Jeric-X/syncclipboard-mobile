import { compareHash } from '@/utils/clipboard/profileId';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { sha256 } from 'js-sha256';
import type { ServerConfig } from '@/types/api';
import type { ClipboardContent } from '@/types/clipboard';
import type { AppConfig } from '@/types/storage';
import { ConflictResolution, isConflictWindowMs } from '@/types/sync';
import { getAutoSyncSignal, pauseAutoSync } from './autoSyncPause';
import { subscribeToAbort } from '@/utils/async';
import { isSameContent } from './clipboardTransfer';

const key = '@syncclipboard/foreground-sync';
type Side = 'local' | 'remote';
type Pair = Partial<Record<Side, string>>;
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
    content.transferDataHash ||
    (!content.hasData && typeof content.text === 'string'
      ? sha256(content.text).toUpperCase()
      : undefined);
  return hash ? content.type + ':' + hash : undefined;
}

function direction(local: boolean, remote: boolean, rule: ConflictResolution) {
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
  private reads?: AbortController;
  private pending?: ClipboardContent | null;
  private writes = Promise.resolve();
  private rule = ConflictResolution.Skip;
  enabled = false;

  configure(config: AppConfig) {
    const target = targetId(config.servers[config.activeServerIndex]);
    const changed = target !== this.target;
    const wait = config.conflictWindowMs;
    this.enabled = !!target && config.autoSync && isConflictWindowMs(wait) && wait > 0;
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

  start(config: AppConfig, apply: Apply, reuseReads = false) {
    this.cancel();
    this.configure(config);
    if (!this.enabled || getAutoSyncSignal().aborted) {
      return;
    }
    // 手动刷新会复用两端已经发出的请求。切服和回前台则要隔离旧读取。
    if (!reuseReads) {
      this.generation++;
    }
    const round: Round = {};
    this.round = round;
    const reads = new AbortController();
    this.reads = reads;
    const resume = pauseAutoSync(reads.signal, undefined, () => this.cancel());
    this.timer = setTimeout(() => {
      this.round = undefined;
      this.reads = undefined;
      // 截止只结束本轮判定。未完成的读取继续，由监听器按普通变化处理。
      resume();
      if ((!round.local && !round.remote) || getAutoSyncSignal().aborted) {
        return;
      }
      const controller = new AbortController();
      this.controller = controller;
      this.pending = null;
      const disconnect = subscribeToAbort([getAutoSyncSignal()], () => controller.abort());
      void this.resolve(round, controller.signal, apply)
        .catch((error) => {
          if (!controller.signal.aborted) {
            console.warn('[ForegroundSyncWindow] Failed to sync clipboard', error);
          }
        })
        .finally(() => {
          disconnect();
          if (this.controller === controller) {
            this.pending = undefined;
            this.controller = undefined;
          }
        });
    }, config.conflictWindowMs);
  }

  cancel() {
    clearTimeout(this.timer);
    this.round = undefined;
    this.reads?.abort();
    this.reads = undefined;
    this.controller?.abort();
    this.controller = undefined;
    this.pending = undefined;
  }

  get readSignal() {
    return this.reads?.signal;
  }

  /** 到期后放行迟到结果，显式取消或切换目标时才丢弃旧读取。 */
  beginRead(side: Side) {
    const round = this.round;
    const generation = this.generation;
    const signal = this.readSignal;
    if (round && round[side] === undefined) {
      round[side] = null;
    }
    return (content: ClipboardContent | null) => {
      if (generation !== this.generation || signal?.aborted) {
        return false;
      }
      // null 也可能表示拒绝粘贴或读取失败，沿用本轮最后一次有效结果。
      if (this.round && content) {
        this.round[side] = content;
      }
      return true;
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

  /** 窗口外的新变化立即交给原有同步逻辑，同时记录观察到的一侧。 */
  onChange(side: Side, content: ClipboardContent) {
    if (this.pending === null || (this.pending && !isSameContent(this.pending, content))) {
      this.cancel();
    }
    if (!this.round && this.enabled && !getAutoSyncSignal().aborted) {
      const hash = fingerprint(content);
      if (hash) {
        this.save({ [side]: hash });
      }
    }
  }

  private async read(target: string): Promise<Pair> {
    const raw = await AsyncStorage.getItem(key);
    const pair = raw && JSON.parse(raw);
    if (pair?.target !== target) {
      return {};
    }
    return {
      local: typeof pair.local === 'string' ? pair.local : undefined,
      remote: typeof pair.remote === 'string' ? pair.remote : undefined,
    };
  }

  /** 独立合并两端的有效结果。缺失的一侧保留原基准。 */
  private save(pair?: Pair) {
    const target = this.target;
    this.writes = this.writes
      .then(async () => {
        if (!target || !pair) {
          return AsyncStorage.removeItem(key);
        }
        const previous = pair.local && pair.remote ? {} : await this.read(target);
        await AsyncStorage.setItem(key, JSON.stringify({ target, ...previous, ...pair }));
      })
      .catch((error) => console.warn('[ForegroundSyncWindow] Failed to save baseline', error));
  }

  /** 仅确认完成的写入。分享上传不会改变本机剪贴板。 */
  confirmed(content: ClipboardContent, share = false, server?: ServerConfig) {
    if (server && this.target === undefined) {
      this.target = targetId(server);
    }
    if (!this.target || (server && this.target !== targetId(server))) {
      return;
    }
    if (this.round) {
      this.cancel();
    }
    const hash = fingerprint(content);
    if (hash) {
      this.save(share ? { remote: hash } : { local: hash, remote: hash });
    }
  }

  private async resolve(round: Round, signal: AbortSignal, apply: Apply) {
    const { local, remote } = round;
    if (!this.target || (remote && !remote.hasData && !remote.text)) {
      return;
    }
    const current: Pair = {};
    if (local) {
      current.local = fingerprint(local);
    }
    if (remote) {
      current.remote = fingerprint(remote);
    }
    if (!current.local && !current.remote) {
      return;
    }
    await this.writes;
    const previous = await this.read(this.target);
    if (signal.aborted) {
      return;
    }
    // 基准反映已观察到的内容，下载限制、传输结果和冲突规则不影响它。
    const changedLocal = !!current.local && !compareHash(current.local, previous.local);
    const changedRemote = !!current.remote && !compareHash(current.remote, previous.remote);
    if (!changedLocal && !changedRemote) {
      return;
    }
    this.save({
      local: changedLocal ? current.local : previous.local,
      remote: changedRemote ? current.remote : previous.remote,
    });
    if (compareHash(current.local, current.remote)) {
      return;
    }
    const source = direction(
      changedLocal && !!previous.local,
      changedRemote && !!previous.remote,
      this.rule
    );
    if (!source || source === ConflictResolution.Skip) {
      return;
    }
    const selected = round[source];
    if (selected) {
      this.pending = selected;
      await apply(source, selected, signal);
    }
  }
}

export const foregroundSyncWindow = new ForegroundSyncWindow();

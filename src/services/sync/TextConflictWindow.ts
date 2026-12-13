import { isSameContent, isSameDownload } from './clipboardTransfer';
import type { ClipboardContent } from '@/types/clipboard';
import { ConflictResolution } from '@/types/sync';
import type { AppConfig } from '@/types/storage';
import type { ClipboardCapture, ClipboardSnapshots } from '../clipboard/ClipboardSnapshots';
import { textFingerprint, textSyncBaseline } from './TextSyncBaseline';

type Transfer = (content: ClipboardContent, signal: AbortSignal) => Promise<void>;

/** 每次进入前台只观察一轮。计时器只限定观察范围，不比较复制时间。 */
export class TextConflictWindow {
  private close?: (expired?: boolean) => void;
  private reschedule?: (ms: number) => void;
  private rule = ConflictResolution.Skip;
  private duration = 0;
  private waiting = false;
  private decision?: AbortController;
  private selected?: ClipboardContent;

  constructor(
    private readonly local: ClipboardSnapshots,
    private readonly remote: ClipboardSnapshots,
    private readonly upload: Transfer,
    private readonly copy: Transfer
  ) {}

  open(config: AppConfig, waitForMonitors = false) {
    this.cancel();
    if (!config.autoSync || !config.conflictWindowMs) {
      return;
    }
    const local = this.local.open();
    const remote = this.remote.open();
    const valid = textSyncBaseline.checkpoint();
    this.waiting = waitForMonitors;
    const finish = () => {
      this.close?.(true);
      const controller = new AbortController();
      this.decision = controller;
      void this.resolve(local, remote, this.rule, controller.signal, valid)
        .catch((error) => {
          if (!controller.signal.aborted) {
            console.error('[TextConflictWindow] Failed to resolve clipboard changes', error);
          }
        })
        .finally(() => {
          if (this.decision === controller) {
            this.decision = undefined;
            this.selected = undefined;
          }
        });
    };
    let timer: ReturnType<typeof setTimeout>;
    this.reschedule = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(finish, ms);
    };
    this.duration = 0;
    this.update(config);
    this.close = (expired) => {
      this.close = undefined;
      this.waiting = false;
      this.reschedule = undefined;
      clearTimeout(timer);
      local.close();
      remote.close(expired);
    };
  }

  /** 改规则不丢弃本轮快照。调整等待时长时按新时长重新计时，设为零立即停止等待。 */
  update(config: AppConfig) {
    if (!config.autoSync || !config.conflictWindowMs) {
      this.cancel();
      return;
    }
    const durationChanged = this.duration !== config.conflictWindowMs;
    const ruleChanged = this.rule !== config.conflictResolution;
    if (durationChanged || ruleChanged) {
      this.decision?.abort();
    }
    this.rule = config.conflictResolution;
    if (durationChanged) {
      this.duration = config.conflictWindowMs;
      if (!this.waiting) {
        this.reschedule?.(this.duration);
      }
    }
  }

  monitorsReady() {
    if (this.waiting) {
      this.waiting = false;
      this.reschedule?.(this.duration);
    }
  }

  cancel() {
    this.close?.();
    this.remote?.clearPendingRead();
    this.decision?.abort();
    this.decision = undefined;
    this.selected = undefined;
  }

  /** 窗口外的新变化优先于仍在读取基准的旧决定。 */
  defer(source: ClipboardSnapshots, content: ClipboardContent) {
    if (content.type !== 'Text') {
      this.decision?.abort();
      return false;
    }
    if (this.close || source.isLate(content)) {
      return true;
    }
    if (this.selected && isSameContent(this.selected, content)) {
      return true;
    }
    this.decision?.abort();
    return false;
  }

  private async resolve(
    localSnapshot: ClipboardCapture,
    remoteSnapshot: ClipboardCapture,
    rule: ConflictResolution,
    signal: AbortSignal,
    valid: () => boolean
  ) {
    const local = localSnapshot.content;
    const remote = remoteSnapshot.content;
    if (!local || !remote || !valid()) {
      return;
    }
    if (local.type !== 'Text' || remote.type !== 'Text') {
      // 混合类型不使用持久化的文本基准。只有窗口内明确发生的单侧文本编辑才同步。
      const localText = local.type === 'Text';
      const source = localText ? localSnapshot : remoteSnapshot;
      const other = localText ? remoteSnapshot : localSnapshot;
      const content = localText ? local : remote;
      const unchanged = other.first && other.content && isSameDownload(other.first, other.content);
      if (!unchanged || !source.first || content.type !== 'Text') {
        return;
      }
      const [before, after] = await Promise.all([
        textFingerprint(source.first),
        textFingerprint(content),
      ]);
      const unknownText = source.first.type === 'Text' && !before;
      if (unknownText || !after || before === after || signal.aborted || !valid()) {
        return;
      }
      this.selected = content;
      return localText ? this.upload(content, signal) : this.copy(content, signal);
    }
    const [left, right, previous] = await Promise.all([
      textFingerprint(local),
      textFingerprint(remote),
      textSyncBaseline.read(),
    ]);
    if (!left || !right || signal.aborted || !valid()) {
      return;
    }
    if (previous && left !== right) {
      const localChanged = left !== previous.local;
      const remoteChanged = right !== previous.remote;
      if (!localChanged && !remoteChanged) {
        return;
      }
      const conflict = localChanged && remoteChanged;
      const direction = conflict
        ? rule
        : localChanged
          ? ConflictResolution.UseLocal
          : ConflictResolution.UseRemote;
      if (direction === ConflictResolution.UseLocal) {
        this.selected = local;
        return this.upload(local, signal);
      }
      if (direction === ConflictResolution.UseRemote) {
        this.selected = remote;
        return this.copy(remote, signal);
      }
    }
    // 首次、两侧已一致或明确保留双方时确认当前状态。传输由实际写入者确认。
    await textSyncBaseline.confirm({ local: left, remote: right });
  }
}

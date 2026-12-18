import React, { useState, useRef, useEffect } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Keyboard,
  UIManager,
  findNodeHandle,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  BottomSheetFlatList,
  BottomSheetOverlay,
  BottomSheetScrollView,
} from './BottomSheetOverlay';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { useMessageStore } from '@/stores/messageStore';
import { historyStorage } from '@/storage';
import type { HistoryChangeCallback } from '@/storage/HistoryStorage';
import { historyService } from '@/services/history/HistoryService';
import {
  editTags,
  normalizeHistoryMetadata,
  normalizeTitleEdit,
  sameTags,
  InvalidHistoryMetadataError,
} from '@/services/history/historyMetadata';
import Ionicons from '@expo/vector-icons/Ionicons';
import { HistorySyncStatus, type HistoryItem } from '@/types/clipboard';
import { compareHash, getProfileId, hashKey } from '@/utils/clipboard/profileId';
import { getExistingFile } from '@/utils/fileActions';
import { formatFileSize } from '@/utils/textUtils';
import { useSettingsStore } from '@/stores';
import { isHistorySyncEnabled } from '@/utils/config';
import { getHistorySyncService } from '@/services/history/HistorySyncService';
import {
  getHistoryTransferQueue,
  type TransferTask,
} from '@/services/history/HistoryTransferQueue';
import {
  recordStatusLabel,
  currentTransfer,
  TransferIndicator,
  TransferProgressButton,
} from './TransferIndicator';
import {
  historyContentActions,
  type HistoryContentHandlers,
  type HistoryActionId,
} from './historyContentActions';
import { displayContent, historyTextLength } from './historyBrowse';

// 退场结束后再打开详情、分词或队列，避免两个面板同时争用导航浮层。
const CloseContext = React.createContext<((next?: () => void) => void) | null>(null);

export function HistoryOption({
  label,
  action,
  danger,
}: {
  label: string;
  action: () => void;
  danger: boolean;
}) {
  const dismiss = React.useContext(CloseContext);
  const {
    theme: { colors: c },
  } = useTheme();
  return (
    <Pressable accessibilityRole="button" style={styles.option} onPress={() => dismiss?.(action)}>
      <Text style={[styles.optionText, { color: danger ? c.error : c.text }]}>{label}</Text>
    </Pressable>
  );
}

export function HistorySheet({
  title,
  preview,
  children,
  close,
  submit,
  saveOnClose,
  error,
  button,
  allowNestedSheets,
  scrollable = true,
  busy = false,
  saved = false,
}: {
  title: string;
  preview?: string;
  children: React.ReactNode;
  close: () => void;
  submit?: () => void;
  saveOnClose?: () => void;
  error?: { message: string };
  button?: string;
  allowNestedSheets?: boolean;
  scrollable?: boolean;
  busy?: boolean;
  saved?: boolean;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  const [closing, setClosing] = useState(false);
  const nextAction = useRef<() => void>(undefined);
  const dismiss = (next?: () => void) => {
    if (closing || busy) {
      return;
    }
    nextAction.current = next;
    setClosing(true);
  };
  return (
    <BottomSheetOverlay
      keyboardAware
      allowNestedSheets={allowNestedSheets}
      title={title}
      visible={!closing && !saved}
      dragFromHeaderOnly={!scrollable}
      dismissDisabled={busy}
      restoreKey={error}
      onRequestClose={saveOnClose ?? (() => dismiss())}
      onDismiss={() => {
        close();
        nextAction.current?.();
      }}
    >
      <CloseContext.Provider value={dismiss}>
        {!!preview && (
          <BottomSheetScrollView
            nestedScrollEnabled
            alwaysBounceVertical={false}
            keyboardShouldPersistTaps="handled"
            style={styles.previewScroll}
          >
            <Text selectable style={[styles.preview, { color: c.textSecondary }]}>
              {preview}
            </Text>
          </BottomSheetScrollView>
        )}
        {scrollable ? (
          <BottomSheetScrollView
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.body}
          >
            {children}
          </BottomSheetScrollView>
        ) : (
          children
        )}
        {error && (
          <View style={styles.failure}>
            <Text accessibilityRole="alert" style={[styles.reason, { color: c.error }]}>
              {error.message}
            </Text>
            {saveOnClose && (
              <Pressable
                disabled={busy}
                accessibilityRole="button"
                onPress={() => dismiss()}
                hitSlop={6}
              >
                <Text style={{ color: c.recordAction }}>{t('history.discardChanges')}</Text>
              </Pressable>
            )}
          </View>
        )}
        {(submit || button) && (
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            style={[styles.save, { backgroundColor: busy ? c.textDisabled : c.localActionFill }]}
            onPress={submit ?? (() => dismiss())}
          >
            <Text style={[styles.strong, { color: c.localActionText }]}>
              {button ?? t('common.save')}
            </Text>
          </Pressable>
        )}
      </CloseContext.Provider>
    </BottomSheetOverlay>
  );
}
export function TagButton({
  name,
  active,
  press,
}: {
  name: string;
  active?: boolean;
  press: () => void;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: !!active }}
      style={[styles.chip, { backgroundColor: active ? c.localActionFill : c.background }]}
      onPress={press}
    >
      <Text style={{ color: active ? c.localActionText : c.text }}>{name}</Text>
    </Pressable>
  );
}

export function toggleTag(tags: string[], tag: string) {
  return tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag];
}
// 与保存时对齐 Unicode 空白和同名判断，保留名称内部的空格和逗号。
function tagName(text: string) {
  const whitespace = /[\s\u0085\u200B]/u;
  let start = 0;
  let end = text.length;
  while (start < end && whitespace.test(text[start])) {
    start++;
  }
  while (end > start && whitespace.test(text[end - 1])) {
    end--;
  }
  return text.slice(start, end).normalize('NFC');
}

function filterTags(tags: readonly string[], query: string) {
  const filter = tagName(query).toLowerCase();
  return Array.from(new Set(tags)).filter((tag) => tag.toLowerCase().includes(filter));
}

function TagChoiceGroup({
  tags,
  selected,
  toggle,
}: {
  tags: readonly string[];
  selected: string[];
  toggle: (tag: string) => void;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  return (
    <View style={styles.wrap}>
      {tags.map((tag) => (
        <TagButton key={tag} name={tag} active={selected.includes(tag)} press={() => toggle(tag)} />
      ))}
      {!tags.length && <Text style={{ color: c.textSecondary }}>{t('history.noTags')}</Text>}
    </View>
  );
}

function TagChoices({
  tags,
  selected,
  toggle,
  suggestionsOnly = false,
}: {
  tags: readonly string[];
  selected: string[];
  toggle: (tag: string) => void;
  suggestionsOnly?: boolean;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const available = suggestionsOnly ? tags.filter((tag) => !selected.includes(tag)) : tags;
  const choices = filterTags(available, search);
  if (suggestionsOnly && !available.length) {
    return null;
  }
  return (
    <>
      {tags.length > 10 && (
        <TextInput
          style={[styles.input, { color: c.text, backgroundColor: c.background }]}
          placeholderTextColor={c.textTertiary}
          placeholder={t('history.tagSearch')}
          value={search}
          onChangeText={setSearch}
        />
      )}
      <TagChoiceGroup tags={choices} selected={selected} toggle={toggle} />
    </>
  );
}

// Fabric 支持命令名，RN 的 UIManager 类型只声明了旧架构的数字命令。
const textCommands = UIManager as typeof UIManager & {
  dispatchViewManagerCommand(
    target: number,
    command: 'setTextAndSelection',
    args: [number, string, number, number]
  ): void;
};
const tagSeparator = /[,，\s\u0085\u200B]+/u;
function splitTags(text: string, confirm: boolean) {
  const parts = text.split(tagSeparator);
  const rest = confirm ? '' : (parts.pop() ?? '');
  return { rest, completed: parts.filter(Boolean).map((tag) => tag.normalize('NFC')) };
}

/** 仅详情检查实际文件。独立接收附件变化，保留用户正在编辑的标题和标签。 */
function RecordInfo({
  item,
  handlers,
  disabled,
  run,
}: {
  item: HistoryItem;
  handlers?: HistoryContentHandlers;
  disabled: boolean;
  run: (action: HistoryActionId) => void;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  const [record, setRecord] = useState(item);
  const profileId = getProfileId(item.type, item.profileHash);
  const { config } = useSettingsStore();
  const enabled = isHistorySyncEnabled(config);
  const [task, setTask] = useState<TransferTask>();
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string>();
  // 首页也可以直接打开详情，此时历史列表可能尚未订阅队列。
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const queue = getHistoryTransferQueue();
    const changed = (next: TransferTask) => {
      if (!compareHash(next.profileId, profileId)) {
        return;
      }
      setTask(currentTransfer([next], profileId) ? { ...next } : undefined);
      setFailure(next.status === 'failed' ? next.errorMessage : undefined);
    };
    queue.onTaskStatusChanged(changed, () => setTask(undefined));
    const initial = queue.getProfileTask(profileId);
    if (initial) {
      changed(initial);
    } else {
      setTask(undefined);
      setFailure(undefined);
    }
    return () => queue.offTaskStatusChanged(changed);
  }, [enabled, profileId]);
  useEffect(() => {
    const update: HistoryChangeCallback = (items, action) => {
      if (action === 'clear') {
        setRecord((current) => ({ ...current, isDeleted: true }));
        return;
      }
      const latest = items.findLast((entry) => compareHash(entry.profileHash, item.profileHash));
      if (latest) {
        setRecord(action === 'delete' ? { ...latest, isDeleted: true } : latest);
      }
    };
    historyService.addChangeCallback(update);
    return () => historyService.removeChangeCallback(update);
  }, [item.profileHash]);
  const missing = React.useMemo(() => record.hasData && !getExistingFile(record.fileUri), [record]);
  const active = enabled ? task : undefined;
  const ProgressButton = active?.type === 'download' ? TransferProgressButton : TransferIndicator;
  const status = recordStatusLabel(t, enabled ? record.syncStatus : undefined, missing && !active);
  let info = '';
  if (record.type === 'Text') {
    info = t('history.characters', { count: historyTextLength(record) });
  } else if (record.hasData) {
    info = t('history.attachment');
    if (record.size != null && record.size >= 0) {
      info += ' · ' + formatFileSize(record.size);
    }
  }
  const showAction = enabled && (missing || record.syncStatus === HistorySyncStatus.LocalOnly);
  const start = async () => {
    if (starting || active || !showAction) {
      return;
    }
    setStarting(true);
    setFailure(undefined);
    try {
      const accepted = await getHistorySyncService().enqueueTransfer(
        missing ? 'download' : 'upload',
        record
      );
      if (!accepted) {
        setFailure(t('history.syncFailedTitle'));
      }
    } catch (error) {
      setFailure(error instanceof Error ? error.message : t('history.syncFailedTitle'));
    } finally {
      setStarting(false);
    }
  };
  // 下载完成后使用新记录，失效的本地路径不能用于复制、分享或保存。
  const available = missing ? { ...record, fileUri: undefined } : record;
  const actions = handlers
    ? historyContentActions(
        t,
        available,
        missing ? { ...handlers, onOpenLink: undefined } : handlers
      )
    : [];
  if (record.isDeleted) {
    return (
      <Text accessibilityRole="alert" style={{ color: c.error }}>
        {t('history.changed')}
      </Text>
    );
  }
  const statusRow = (
    <View>
      <View style={styles.recordInfo}>
        {!!info && <Text style={{ color: c.recordSecondary }}>{info}</Text>}
        <View style={styles.transferStatus}>
          {!!status && (
            <Text style={[styles.statusText, { color: c.recordSecondary }]}>{status}</Text>
          )}
          {active ? (
            <ProgressButton
              task={active}
              onCancel={() => getHistoryTransferQueue().cancelTask(profileId, active.type)}
            />
          ) : (
            showAction && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t(missing ? 'clipboard.download' : 'clipboard.upload')}
                disabled={starting}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.transferButton,
                  pressed && { backgroundColor: c.background },
                ]}
                onPress={start}
              >
                {starting ? (
                  <ActivityIndicator size="small" color={c.recordSecondary} />
                ) : (
                  <Ionicons
                    name={missing ? 'cloud-download-outline' : 'cloud-upload-outline'}
                    size={21}
                    color={c.recordSecondary}
                  />
                )}
              </Pressable>
            )
          )}
        </View>
      </View>
      {enabled && !!failure && (
        <Text accessibilityRole="alert" style={{ color: c.error }}>
          {failure}
        </Text>
      )}
    </View>
  );
  return (
    <>
      {(!!info || !!status) && statusRow}
      {actions.length > 0 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.actions}
        >
          {actions.map(({ id, icon, label }) => (
            <Pressable
              key={id}
              accessibilityRole="button"
              accessibilityLabel={label}
              disabled={disabled}
              onPress={() => run(id)}
              style={({ pressed }) => [
                styles.action,
                { backgroundColor: c.recordTagFill },
                (pressed || disabled) && styles.dimmed,
              ]}
            >
              <Ionicons name={icon} size={20} color={c.recordTag} />
              <Text style={[styles.actionLabel, { color: c.recordTag }]}>{label}</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
    </>
  );
}

/** 预览与历史共用编辑器。旧服务器未提供的字段在没有编辑时不写回。 */
export function MetadataEditor({
  records,
  handlers,
  tags,
  close,
  batch = false,
}: {
  records: HistoryItem[];
  handlers?: HistoryContentHandlers;
  /** 历史页直接传实时列表，首页没有列表时由标签抽屉按需加载。 */
  tags?: readonly string[];
  close: (saved: boolean) => void;
  batch?: boolean;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  const first = records[0];
  const title = useRef(first.title ?? '');
  const [adding, setAdding] = useState(true);
  const [selected, setSelected] = useState<string[]>(batch ? [] : [...(first.tags ?? [])]);
  const tagInput = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [pending, setPending] = useState('');
  const lastChange = useRef<{ target: number; eventCount: number } | null>(null);
  const [error, setError] = useState<{ message: string }>();
  const [busy, setBusy] = useState(false);
  const [completion, setCompletion] = useState<{ action?: HistoryActionId }>();
  const locked = useRef(false);
  const field = [styles.input, { color: c.text, backgroundColor: c.background }];
  // 只拆分新输入，保留服务器上已有的包含空格、逗号的标签。
  const finishTags = (text: string, confirm = false) => {
    const { completed, rest } = splitTags(text, confirm);
    if (completed.length) {
      setSelected((current) => Array.from(new Set([...current, ...completed])));
    }
    // Android 连续输入时不逐字回写。与原生输入事件匹配，过期的拆分请求会被原生端忽略。
    const change = lastChange.current;
    if (Platform.OS === 'android' && change && text !== rest) {
      textCommands.dispatchViewManagerCommand(change.target, 'setTextAndSelection', [
        change.eventCount,
        rest,
        rest.length,
        rest.length,
      ]);
    }
    setPending(rest);
  };

  // 输入法仍在连续送入字符时不替换原生缓冲区，确认和保存无需等待。
  useEffect(() => {
    if (Platform.OS !== 'android' || !tagSeparator.test(pending)) {
      return;
    }
    const source = lastChange.current;
    const timer = setTimeout(() => {
      if (lastChange.current === source) {
        finishTags(pending);
      }
    }, 140);
    return () => clearTimeout(timer);
  }, [pending]);

  const mode = adding ? t('history.append') : t('history.remove');
  const confirmTagChanges = (values: readonly string[]) => {
    const message = adding ? 'history.confirmAppendTags' : 'history.confirmRemoveTags';
    return new Promise<boolean>((resolve) => {
      Alert.alert(
        mode,
        t(message, { count: records.length, tags: values.join(' · ') }),
        [
          { text: t('common.cancel'), style: 'cancel', onPress: () => resolve(false) },
          { text: mode, onPress: () => resolve(true) },
        ],
        { onDismiss: () => resolve(false) }
      );
    });
  };

  // 保存和退场动画期间记录可能被清理或重新下载，只保留操作名，执行时再取附件。
  const runAction = async (id: HistoryActionId) => {
    if (!handlers) {
      return;
    }
    try {
      const latest = await historyService.getItem(first.profileHash);
      if (!latest || latest.isDeleted || latest.type !== first.type) {
        throw new Error(t('history.changed'));
      }
      if (latest.hasData && id !== 'wordPick' && !getExistingFile(latest.fileUri)) {
        throw new Error(t('history.syncStatusNotDownloaded'));
      }
      // 分词沿用卡片预览。链接可能在预览末尾截断，必须从原文提取。
      let source = latest;
      if (id === 'openLink' && latest.hasData && latest.fileUri) {
        source = { ...latest, text: await localClipboard.readTextFromFileUri(latest.fileUri) };
      }
      const action = historyContentActions(t, source, handlers).find((entry) => entry.id === id);
      if (!action) {
        throw new Error(t('history.changed'));
      }
      await action.onPress();
    } catch (e) {
      const message = e instanceof Error ? e.message : t('common.operationFailed');
      useMessageStore.getState().showMessage(message, 'error');
    }
  };

  const submit = async (action?: HistoryActionId) => {
    if (locked.current || completion) {
      return;
    }
    locked.current = true;
    setBusy(true);
    Keyboard.dismiss();
    try {
      // 移除项来自多条记录的标签并集，数量上限只适用于每条记录的最终标签。
      const values =
        batch && !adding
          ? selected
          : normalizeHistoryMetadata({
              tags: batch ? [...selected, ...splitTags(pending, true).completed] : selected,
            }).tags!;
      if (batch && !values.length) {
        return;
      }
      if (batch) {
        if (adding) {
          for (const record of records) {
            editTags(record.tags, values, []);
          }
        }
        if (records.length > 1 && !(await confirmTagChanges(values))) {
          return;
        }
        const updated = await historyService.editTags(
          records.map((record) => record.profileHash),
          adding ? values : [],
          adding ? [] : values
        );
        if (!updated) {
          throw new Error(t('history.changed'));
        }
        setCompletion({ action });
        return;
      }

      const change = {
        title: normalizeTitleEdit(title.current, first.title),
        tags: !sameTags(first.tags ?? [], values) ? values : undefined,
      };
      if (change.title === undefined && change.tags === undefined) {
        setCompletion({ action });
        return;
      }
      const latest = await historyService.getItem(first.profileHash);
      if (!latest || latest.isDeleted) {
        throw new Error(t('history.changed'));
      }
      const conflictTitle = change.title !== undefined && first.title !== latest.title;
      const conflictTags = change.tags !== undefined && !sameTags(first.tags, latest.tags);
      if (conflictTitle || conflictTags) {
        throw new Error(t('history.changed'));
      }
      const updated = await historyService.updateMetadata(first.profileHash, change);
      if (!updated) {
        const current = await historyService.getItem(first.profileHash);
        const sameTitle = change.title === undefined || change.title === current?.title;
        const sameLabels = change.tags === undefined || sameTags(change.tags, current?.tags);
        if (!current || current.isDeleted || !sameTitle || !sameLabels) {
          throw new Error(t('history.changed'));
        }
      }
      setCompletion({ action });
    } catch (e) {
      const reason =
        e instanceof InvalidHistoryMetadataError
          ? t('history.invalid')
          : e instanceof Error
            ? e.message
            : t('common.operationFailed');
      setError({ message: reason });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  const toggle = (name: string) => setSelected((prev) => toggleTag(prev, name));
  return (
    <HistorySheet
      allowNestedSheets={!batch}
      title={batch ? t('history.editTags') + ' · ' + records.length : t('history.details')}
      preview={batch ? undefined : displayContent(first)}
      busy={busy}
      saved={!!completion}
      close={() => {
        close(!!completion);
        if (completion?.action) {
          void runAction(completion.action);
        }
      }}
      error={error}
      saveOnClose={batch ? undefined : () => submit()}
      submit={batch ? () => submit() : undefined}
      button={batch ? mode : undefined}
    >
      {batch ? (
        <View style={styles.wrap}>
          {[true, false].map((value) => (
            <TagButton
              key={String(value)}
              active={adding === value}
              name={value ? t('history.append') : t('history.remove')}
              press={() => {
                if (value !== adding) {
                  setAdding(value);
                  setSelected([]);
                  setPending('');
                }
              }}
            />
          ))}
        </View>
      ) : (
        <>
          <RecordInfo
            key={first.profileHash}
            item={first}
            handlers={handlers}
            disabled={busy || !!completion}
            run={submit}
          />
          <Text style={[styles.strong, { color: c.text }]}>{t('history.title')}</Text>
          <TextInput
            style={field}
            placeholderTextColor={c.textTertiary}
            placeholder={t('history.title')}
            editable={!busy}
            defaultValue={first.title ?? ''}
            onChangeText={(text) => {
              title.current = text;
            }}
          />
        </>
      )}
      <Text style={[styles.strong, { color: c.text }]}>{t('history.tags')}</Text>
      {batch ? (
        <>
          {adding && (
            <Pressable
              accessible={false}
              style={[styles.tagField, { backgroundColor: c.background }]}
              onPress={() => tagInput.current?.focus()}
            >
              <SelectedTags selected={selected} remove={toggle} />
              <TextInput
                editable={!busy}
                ref={tagInput}
                style={[
                  styles.draft,
                  selected.length > 0 && !pending && styles.emptyDraft,
                  { color: c.text },
                ]}
                accessibilityLabel={t('history.tags')}
                value={Platform.OS === 'android' ? undefined : pending}
                onChange={({ nativeEvent }) => {
                  const target =
                    typeof nativeEvent.target === 'number'
                      ? nativeEvent.target
                      : findNodeHandle(tagInput.current);
                  if (typeof target === 'number' && typeof nativeEvent.eventCount === 'number') {
                    lastChange.current = { target, eventCount: nativeEvent.eventCount };
                  }
                }}
                autoCorrect={false}
                autoCapitalize="none"
                onChangeText={(text) => {
                  if (Platform.OS === 'android') {
                    setPending(text);
                  } else {
                    finishTags(text);
                  }
                }}
                placeholder={selected.length ? '' : t('history.newTag')}
                placeholderTextColor={c.textTertiary}
                returnKeyType="done"
                submitBehavior="submit"
                onSubmitEditing={(event) => finishTags(event?.nativeEvent?.text ?? pending, true)}
              />
            </Pressable>
          )}
          <TagChoices
            suggestionsOnly={adding}
            tags={adding ? (tags ?? []) : records.flatMap((item) => item.tags ?? [])}
            selected={selected}
            toggle={toggle}
          />
        </>
      ) : (
        <DetailTagEditor
          disabled={busy || !!completion}
          tags={tags}
          recordTags={first.tags}
          selected={selected}
          setSelected={setSelected}
        />
      )}
    </HistorySheet>
  );
}

function SelectedTags({ selected, remove }: { selected: string[]; remove: (tag: string) => void }) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  return selected.map((tag) => (
    <View key={tag} style={[styles.token, { backgroundColor: c.recordTagFill }]}>
      <Text style={[styles.tokenLabel, { color: c.recordTag }]}>{tag}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('history.removeTag', { tag })}
        hitSlop={5}
        onPress={() => remove(tag)}
      >
        <Text style={[styles.cross, { color: c.recordTag }]}>×</Text>
      </Pressable>
    </View>
  ));
}

// 首页没有实时历史列表，仅在标签抽屉打开期间订阅，忽略不涉及标签的通知。
function useHistoryTagChoices(enabled: boolean) {
  const [tags, setTags] = useState<string[] | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const controller = new AbortController();
    const byHash = new Map<string, readonly string[]>();
    let reading = false;
    const pending: { key: string; tags: readonly string[] }[] = [];
    let cleared = false;
    const needsRefresh = () =>
      cleared || pending.some((change) => !sameTags(byHash.get(change.key) ?? [], change.tags));
    // 单条通知可能晚于批量删除。只用通知判断是否刷新，始终以存储中的最新结果为准。
    const refresh = async () => {
      reading = true;
      try {
        do {
          pending.length = 0;
          cleared = false;
          const items = await historyStorage.getAllItems(controller.signal);
          if (controller.signal.aborted) {
            return;
          }
          byHash.clear();
          for (const item of items) {
            if (item.tags?.length) {
              byHash.set(hashKey(item.profileHash), item.tags);
            }
          }
          // 每次读取都先展示结果，再对照新快照检查期间收到的通知。
          setTags(Array.from(new Set(Array.from(byHash.values()).flat())).sort());
        } while (needsRefresh());
      } catch {
        if (!controller.signal.aborted) {
          historyService.removeChangeCallback(changed);
          setTags(null);
        }
      } finally {
        reading = false;
      }
    };
    const changed: HistoryChangeCallback = (items, action) => {
      cleared ||= action === 'clear';
      for (const item of items) {
        const removed = action === 'delete' || item.isDeleted;
        pending.push({ key: hashKey(item.profileHash), tags: removed ? [] : (item.tags ?? []) });
      }
      if (reading) {
        return;
      }
      if (needsRefresh()) {
        void refresh();
      } else {
        pending.length = 0;
      }
    };
    historyService.addChangeCallback(changed);
    void refresh();
    return () => {
      controller.abort();
      historyService.removeChangeCallback(changed);
    };
  }, [enabled, attempt]);
  const retry = () => {
    setTags(undefined);
    setAttempt((current) => current + 1);
  };
  return { tags, retry, reset: () => setTags(undefined) };
}

/** 搜索词仅在确认后成为标签。两个列表独立滚动，底部输入栏只随软键盘移动。 */
function DetailTagEditor({
  tags,
  recordTags,
  selected,
  setSelected,
  disabled,
}: {
  tags?: readonly string[];
  recordTags?: readonly string[];
  selected: string[];
  setSelected: React.Dispatch<React.SetStateAction<string[]>>;
  disabled: boolean;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  const [query, setQuery] = useState('');
  const selectedList = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const previousCount = useRef(selected.length);
  useEffect(() => {
    const added = selected.length > previousCount.current;
    previousCount.current = selected.length;
    if (!added) {
      return;
    }
    // 等新增标签排版完成再显示末尾，删除和键盘变化不重置用户的滚动位置。
    const frame = requestAnimationFrame(() =>
      selectedList.current?.scrollToEnd({ animated: false })
    );
    return () => cancelAnimationFrame(frame);
  }, [selected.length]);
  const { tags: loadedTags, retry, reset } = useHistoryTagChoices(visible && tags === undefined);
  const candidates = tags ?? loadedTags ?? recordTags;
  const loading = tags === undefined && loadedTags === undefined;
  // 按组虚拟化，组内保留标签自然换行。筛选始终覆盖全部候选。
  const groups = React.useMemo(() => {
    const choices = filterTags(candidates ?? [], query);
    const rows: string[][] = [];
    for (let start = 0; start < choices.length; start += 32) {
      rows.push(choices.slice(start, start + 32));
    }
    return rows;
  }, [candidates, query]);
  const addEnabled = !!tagName(query);
  const hasSelection = selected.length > 0;
  const append = (name: string) => {
    // 一个 Unicode 码点最多占两个 UTF-16 单元，超长粘贴内容无需进入保存校验。
    if (name.length > 128) {
      Alert.alert(t('history.editTags'), t('history.invalidTag'));
      return false;
    }
    try {
      // 只复用保存校验，不采用排序结果，以免移动已选标签。
      normalizeHistoryMetadata({ tags: [...selected, name] });
    } catch (error) {
      if (!(error instanceof InvalidHistoryMetadataError)) {
        throw error;
      }
      Alert.alert(t('history.editTags'), t('history.invalidTag'));
      return false;
    }
    setSelected((current) => (current.includes(name) ? current : [...current, name]));
    return true;
  };
  const toggle = (tag: string) => {
    if (selected.includes(tag)) {
      setSelected((current) => current.filter((name) => name !== tag));
    } else {
      append(tag);
    }
  };
  const add = (text: string) => {
    const name = tagName(text);
    if (name && append(name)) {
      setQuery('');
    }
  };
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('history.editTags')}
        accessibilityValue={{ text: selected.join(', ') }}
        disabled={disabled}
        style={[styles.tagSummary, { backgroundColor: c.background }]}
        onPress={() => setVisible(true)}
      >
        <Text
          numberOfLines={1}
          style={[styles.summaryText, { color: selected.length ? c.recordTag : c.textTertiary }]}
        >
          {selected.length ? selected.join(' · ') : t('history.append')}
        </Text>
        <Ionicons name="chevron-forward" size={18} color={c.textSecondary} />
      </Pressable>

      <BottomSheetOverlay
        expanded="90%"
        keyboardAware
        title={t('history.editTags')}
        headerActions={
          <Pressable
            accessibilityRole="button"
            disabled={!hasSelection}
            onPress={() => setSelected([])}
            style={styles.clearTags}
          >
            <Text style={{ color: hasSelection ? c.recordAction : c.textDisabled }}>
              {t('history.clearSelectedTags')}
            </Text>
          </Pressable>
        }
        visible={visible}
        onRequestClose={() => {
          Keyboard.dismiss();
          setVisible(false);
        }}
        onDismiss={() => {
          setQuery('');
          reset();
        }}
      >
        <BottomSheetScrollView
          ref={selectedList}
          keyboardShouldPersistTaps="handled"
          style={styles.selectedScroll}
          contentContainerStyle={hasSelection ? styles.selectedTags : styles.emptySelection}
        >
          {hasSelection ? (
            <SelectedTags selected={selected} remove={toggle} />
          ) : (
            <Text style={{ color: c.textSecondary }}>{t('history.noTagsSelected')}</Text>
          )}
        </BottomSheetScrollView>
        <BottomSheetFlatList
          key={query}
          keyboardShouldPersistTaps="handled"
          style={[styles.choiceScroll, { borderTopColor: c.divider }]}
          contentContainerStyle={styles.body}
          data={groups}
          initialNumToRender={1}
          maxToRenderPerBatch={2}
          windowSize={5}
          keyExtractor={(group) => group[0]}
          renderItem={({ item }) => (
            <TagChoiceGroup tags={item} selected={selected} toggle={toggle} />
          )}
          ListHeaderComponent={
            loadedTags === null ? (
              <View style={styles.failure}>
                <Text accessibilityRole="alert" style={[styles.reason, { color: c.error }]}>
                  {t('history.loadFailed')}
                </Text>
                <Pressable accessibilityRole="button" onPress={retry} hitSlop={8}>
                  <Text style={{ color: c.recordAction }}>{t('common.retry')}</Text>
                </Pressable>
              </View>
            ) : undefined
          }
          ListEmptyComponent={
            loading ? (
              <ActivityIndicator color={c.recordAction} />
            ) : (
              <Text style={{ color: c.textSecondary }}>{t('history.noTags')}</Text>
            )
          }
        />
        <View style={[styles.entryBar, { borderTopColor: c.divider }]}>
          <View style={[styles.entryField, { backgroundColor: c.background }]}>
            <Ionicons name="search-outline" size={20} color={c.textSecondary} />
            <TextInput
              style={[styles.tagEntry, { color: c.text }]}
              placeholder={t('history.searchOrAddTag')}
              placeholderTextColor={c.textTertiary}
              accessibilityLabel={t('history.searchOrAddTag')}
              value={query}
              onChangeText={setQuery}
              onSubmitEditing={(event) => add(event.nativeEvent.text)}
              submitBehavior="submit"
              returnKeyType="done"
              autoCorrect={false}
              autoCapitalize="none"
            />
            {!!query && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('common.clearSearch')}
                onPress={() => setQuery('')}
                hitSlop={8}
              >
                <Ionicons name="close-circle" size={20} color={c.textSecondary} />
              </Pressable>
            )}
          </View>
          <Pressable
            accessibilityRole="button"
            disabled={!addEnabled}
            onPress={() => add(query)}
            style={[
              styles.addButton,
              { backgroundColor: addEnabled ? c.localActionFill : c.background },
            ]}
          >
            <Text
              style={[styles.strong, { color: addEnabled ? c.localActionText : c.textDisabled }]}
            >
              {t('common.add')}
            </Text>
          </Pressable>
        </View>
      </BottomSheetOverlay>
    </>
  );
}

const tagFieldPadding = 9;
const tagGap = 6;
const styles = StyleSheet.create({
  failure: {
    flexDirection: 'row',
    gap: 12,
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  reason: { flex: 1 },
  option: { minHeight: 45, justifyContent: 'center' },
  optionText: { fontSize: 16 },
  strong: { fontSize: 16, fontWeight: '600' },
  actions: { flexGrow: 1, gap: 8 },
  action: {
    flexGrow: 1,
    minWidth: 60,
    paddingHorizontal: 8,
    paddingVertical: 9,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  actionLabel: { fontSize: 13, fontWeight: '500' },
  dimmed: { opacity: 0.55 },
  recordInfo: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  transferStatus: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%' },
  statusText: { flexShrink: 1 },
  transferButton: {
    width: 32,
    height: 30,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewScroll: { flexGrow: 0, maxHeight: 161, marginHorizontal: 20, marginTop: 12 },
  preview: { fontSize: 16, lineHeight: 23, paddingEnd: 6 },
  body: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 22, gap: 14 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: 38,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: Platform.OS === 'android' ? 8 : 20,
    maxWidth: '100%',
  },
  clearTags: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  tagSummary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 13,
    minHeight: 46,
    borderRadius: 12,
  },
  summaryText: { flex: 1, fontSize: 16 },
  // 两个列表按 4:6 分配标题和输入栏之间的空间，不随标签行数变化。
  selectedScroll: { flexBasis: 0, flexGrow: 2 },
  emptySelection: { flexGrow: 1, justifyContent: 'center', alignItems: 'center' },
  selectedTags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    paddingHorizontal: 20,
    paddingBottom: 10,
  },
  choiceScroll: { flexBasis: 0, flexGrow: 3, borderTopWidth: StyleSheet.hairlineWidth },
  entryBar: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  entryField: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    paddingHorizontal: 12,
    gap: 8,
  },
  tagEntry: { flex: 1, minHeight: 46, fontSize: 16 },
  addButton: { justifyContent: 'center', paddingHorizontal: 16, borderRadius: 12 },
  tagField: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tagGap,
    minHeight: 46,
    borderRadius: 12,
    paddingVertical: 6,
    paddingHorizontal: tagFieldPadding,
  },
  token: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: Platform.OS === 'android' ? 7 : 12,
    paddingHorizontal: 9,
    paddingVertical: 5,
    minHeight: 34,
    maxWidth: '100%',
  },
  tokenLabel: { fontSize: 15, fontWeight: '500', flexShrink: 1 },
  cross: { fontSize: 18 },
  draft: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 72,
    minHeight: 34,
    paddingVertical: 2,
    paddingHorizontal: 4,
    fontSize: 16,
  },
  // 最后一个标签占满整行时，空输入框用行尾内边距容纳间距和光标。
  emptyDraft: {
    minWidth: 0,
    flexBasis: tagFieldPadding - tagGap,
    marginEnd: -tagFieldPadding,
    paddingHorizontal: 0,
  },
  input: { paddingHorizontal: 13, minHeight: 45, borderRadius: 12, fontSize: 16 },
  save: {
    marginHorizontal: 20,
    height: 46,
    borderRadius: Platform.OS === 'android' ? 10 : 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 9,
  },
});

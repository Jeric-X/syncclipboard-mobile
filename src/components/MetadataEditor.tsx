import React, { useState, useRef, useEffect } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { BottomSheetOverlay, BottomSheetScrollView } from './BottomSheetOverlay';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import { historyService } from '@/services/history/HistoryService';
import {
  normalizeHistoryMetadata,
  sameTags,
  InvalidHistoryMetadataError,
} from '@/services/history/historyMetadata';
import type { HistoryItem } from '@/types/clipboard';
import { displayContent, editTags } from './historyBrowse';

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
  children,
  close,
  submit,
  button,
  busy = false,
  saved = false,
}: {
  title: string;
  children: React.ReactNode;
  close: () => void;
  submit?: () => void;
  button?: string;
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
      title={title}
      visible={!closing && !saved}
      dismissDisabled={busy}
      onRequestClose={() => dismiss()}
      onDismiss={() => {
        close();
        nextAction.current?.();
      }}
    >
      <CloseContext.Provider value={dismiss}>
        <BottomSheetScrollView
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.body}
        >
          {children}
        </BottomSheetScrollView>
        {(submit || button) && (
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            style={[styles.save, { backgroundColor: busy ? c.textDisabled : c.localActionFill }]}
            onPress={submit ?? (() => dismiss())}
          >
            <Text style={[styles.strong, { color: c.white }]}>{button ?? t('common.save')}</Text>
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
      <Text style={{ color: active ? c.white : c.text }}>{name}</Text>
    </Pressable>
  );
}

export function toggleTag(tags: string[], tag: string) {
  return tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag];
}
export function TagChoices({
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
  const available = suggestionsOnly
    ? tags.filter((tag) => !selected.includes(tag))
    : [...selected, ...tags];
  const choices = Array.from(new Set(available)).filter((tag) =>
    tag.toLowerCase().includes(search.trim().toLowerCase())
  );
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
      <View style={styles.wrap}>
        {choices.map((tag) => (
          <TagButton
            key={tag}
            name={tag}
            active={selected.includes(tag)}
            press={() => toggle(tag)}
          />
        ))}
        {!choices.length && <Text style={{ color: c.textSecondary }}>{t('history.noTags')}</Text>}
      </View>
    </>
  );
}

const tagSeparator = /[,，\s\u0085\u200B]+/u;
function splitTags(text: string, confirm: boolean) {
  const parts = text.split(tagSeparator);
  const rest = confirm ? '' : (parts.pop() ?? '');
  return { rest, completed: parts.filter(Boolean).map((tag) => tag.normalize('NFC')) };
}

/** 预览与历史共用编辑器。旧服务器未提供的字段在没有编辑时不写回。 */
export function MetadataEditor({
  records,
  tags,
  close,
  batch = false,
  actions,
}: {
  records: HistoryItem[];
  tags: readonly string[];
  close: (saved: boolean) => void;
  batch?: boolean;
  actions?: React.ReactNode;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  const first = records[0];
  const [title, setTitle] = useState(first.title ?? '');
  const [adding, setAdding] = useState(true);
  const [selected, setSelected] = useState<string[]>(batch ? [] : [...(first.tags ?? [])]);
  const tagInput = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [draft, setDraft] = useState({ text: '', base: '', typing: false });
  const pending = draft.text;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const locked = useRef(false);
  const field = [styles.input, { color: c.text, backgroundColor: c.background }];
  // 只拆分新输入，保留服务器上已有的包含空格、逗号的标签。
  const finishTags = (text: string, confirm = false) => {
    const { completed, rest } = splitTags(text, confirm);
    if (completed.length) {
      setSelected((current) => Array.from(new Set([...current, ...completed])));
    }
    setDraft({ text: rest, base: rest, typing: false });
  };
  // Android 连输时由原生输入框持有文本，避免重绘覆盖在途按键。出现分隔符后等输入间隙再回写。
  useEffect(() => {
    if (Platform.OS !== 'android' || !tagSeparator.test(pending)) {
      return;
    }
    const timeout = setTimeout(() => finishTags(pending), 90);
    return () => clearTimeout(timeout);
  }, [pending]);

  const submit = async () => {
    if (locked.current) {
      return;
    }
    locked.current = true;
    setBusy(true);
    setError('');
    let count = 0;
    try {
      const values = normalizeHistoryMetadata({
        tags: [...selected, ...splitTags(pending, true).completed],
      }).tags!;
      if (batch && !values.length) {
        return;
      }
      const tagChanged = !sameTags(first.tags ?? [], values);
      const change = normalizeHistoryMetadata({
        title: !batch && title !== (first.title ?? '') ? title : undefined,
        tags: !batch && tagChanged ? values : undefined,
      });
      if (batch && adding) {
        for (const record of records) {
          editTags(record.tags, values, []);
        }
      }
      for (const record of records) {
        const latest = await historyService.getItem(record.profileHash);
        if (!latest || latest.isDeleted) {
          throw new Error(t('history.changed'));
        }
        if (!batch) {
          const conflictTitle = change.title !== undefined && first.title !== latest.title;
          const conflictTags = change.tags !== undefined && !sameTags(first.tags, latest.tags);
          if (conflictTitle || conflictTags) {
            throw new Error(t('history.changed'));
          }
        }
        const edits = batch
          ? { tags: editTags(latest.tags, adding ? values : [], adding ? [] : values) }
          : change;
        const changedTags = edits.tags !== undefined && !sameTags(latest.tags ?? [], edits.tags);
        if (edits.title !== undefined || changedTags) {
          await historyService.updateMetadata(record.profileHash, edits);
        }
        count++;
      }
      setSaved(true);
    } catch (e) {
      const reason =
        e instanceof InvalidHistoryMetadataError
          ? t('history.invalid')
          : e instanceof Error
            ? e.message
            : t('common.operationFailed');
      setError((count ? t('history.partial', { count }) + ' ' : '') + reason);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  const mode = adding ? t('history.append') : t('history.remove');
  return (
    <HistorySheet
      title={batch ? t('history.editTags') + ' · ' + records.length : t('history.details')}
      busy={busy}
      saved={saved}
      close={() => close(saved)}
      submit={submit}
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
                  setDraft({ text: '', base: '', typing: false });
                }
              }}
            />
          ))}
        </View>
      ) : (
        <>
          <Text selectable style={[styles.preview, { color: c.textSecondary }]}>
            {displayContent(first)}
          </Text>
          {actions}
          <Text style={[styles.strong, { color: c.text }]}>{t('history.title')}</Text>
          <TextInput
            style={field}
            placeholderTextColor={c.textTertiary}
            placeholder={t('history.title')}
            value={title}
            onChangeText={setTitle}
          />
        </>
      )}
      <Text style={[styles.strong, { color: c.text }]}>{t('history.tags')}</Text>
      {adding && (
        <Pressable
          accessible={false}
          style={[styles.tagField, { backgroundColor: c.background }]}
          onPress={() => tagInput.current?.focus()}
        >
          {selected.map((tag) => (
            <Pressable
              key={tag}
              accessibilityRole="button"
              accessibilityLabel={t('history.removeTag', { tag })}
              style={[styles.token, { backgroundColor: c.recordTagFill }]}
              onPress={() => setSelected((current) => current.filter((value) => value !== tag))}
            >
              <Text style={[styles.tokenLabel, { color: c.recordTag }]}>{tag}</Text>
              <Text style={[styles.cross, { color: c.recordTag }]}>×</Text>
            </Pressable>
          ))}
          <TextInput
            ref={tagInput}
            style={[styles.draft, { color: c.text }]}
            accessibilityLabel={t('history.tags')}
            // 切回原生输入时保持上次下发的文本属性，避免 Android 将值重置为空串。
            defaultValue={draft.typing ? draft.base : undefined}
            value={draft.typing ? undefined : pending}
            autoCorrect={false}
            autoCapitalize="none"
            onChangeText={(text) => {
              if (Platform.OS === 'android') {
                setDraft((current) => ({ ...current, text, typing: true }));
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
        tags={adding ? tags : records.flatMap((item) => item.tags ?? [])}
        selected={selected}
        toggle={(name) => setSelected((prev) => toggleTag(prev, name))}
      />
      {!!error && (
        <Text accessibilityRole="alert" style={{ color: c.error }}>
          {error}
        </Text>
      )}
    </HistorySheet>
  );
}
const styles = StyleSheet.create({
  option: { minHeight: 45, justifyContent: 'center' },
  optionText: { fontSize: 16 },
  strong: { fontSize: 16, fontWeight: '600' },
  preview: { fontSize: 16, lineHeight: 23 },
  body: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 22, gap: 14 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: 38,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: Platform.OS === 'android' ? 8 : 20,
    maxWidth: '100%',
  },
  tagField: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
    minHeight: 46,
    borderRadius: 12,
    paddingVertical: 6,
    paddingHorizontal: 9,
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

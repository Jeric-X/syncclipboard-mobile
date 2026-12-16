import React, { useState, useRef } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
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

export function HistorySheet({
  title,
  children,
  close,
  submit,
  button,
  busy = false,
}: {
  title: string;
  children: React.ReactNode;
  close: () => void;
  submit?: () => void;
  button?: string;
  busy?: boolean;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  const dismiss = () => {
    if (!busy) {
      close();
    }
  };
  return (
    <Modal transparent animationType="slide" onRequestClose={dismiss}>
      <KeyboardAvoidingView
        style={[styles.backdrop, { backgroundColor: c.backdrop }]}
        behavior="padding"
      >
        <Pressable accessibilityLabel={t('common.close')} style={styles.flex} onPress={dismiss} />
        <SafeAreaView
          edges={['bottom', 'left', 'right']}
          style={[styles.sheet, { backgroundColor: c.surface }]}
        >
          <View style={[styles.grip, { backgroundColor: c.border }]} />
          <View style={styles.line}>
            <Text style={[styles.heading, styles.flex, { color: c.text }]}>{title}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
              style={[styles.close, { backgroundColor: c.background }]}
              hitSlop={8}
              onPress={dismiss}
            >
              <Text style={[styles.cross, { color: c.textSecondary }]}>×</Text>
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
            {children}
          </ScrollView>
          {submit && (
            <Pressable
              disabled={busy}
              style={[styles.save, { backgroundColor: busy ? c.textDisabled : c.primary }]}
              onPress={submit}
            >
              <Text style={[styles.strong, { color: c.white }]}>{button ?? t('common.save')}</Text>
            </Pressable>
          )}
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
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
      style={[styles.chip, { backgroundColor: active ? c.primary : c.background }]}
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
}: {
  tags: readonly string[];
  selected: string[];
  toggle: (tag: string) => void;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const choices = Array.from(new Set([...selected, ...tags])).filter((tag) =>
    tag.toLowerCase().includes(search.trim().toLowerCase())
  );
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
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const field = [styles.input, { color: c.text, backgroundColor: c.background }];
  const inputTags = () =>
    pending.trim() ? Array.from(new Set([...selected, pending.trim()])) : selected;
  const submit = async () => {
    if (locked.current) {
      return;
    }
    locked.current = true;
    setBusy(true);
    setError('');
    let count = 0;
    try {
      const values = normalizeHistoryMetadata({ tags: inputTags() }).tags!;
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
      close(true);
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
      close={() => close(false)}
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
                  setPending('');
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
        <TextInput
          style={field}
          value={pending}
          onChangeText={setPending}
          placeholder={t('history.newTag')}
          placeholderTextColor={c.textTertiary}
          submitBehavior="submit"
          onSubmitEditing={() => {
            setSelected(inputTags());
            setPending('');
          }}
        />
      )}
      <TagChoices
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
  flex: { flex: 1 },
  backdrop: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    maxHeight: '86%',
    paddingHorizontal: 20,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
  },
  grip: { height: 4, width: 36, borderRadius: 3, marginVertical: 10, alignSelf: 'center' },
  line: { flexDirection: 'row', alignItems: 'center', minHeight: 42 },
  close: {
    width: 32,
    height: 32,
    borderRadius: Platform.OS === 'android' ? 8 : 16,
    justifyContent: 'center',
    alignItems: 'center',
  },
  cross: { fontSize: 22 },
  heading: { fontSize: 19, fontWeight: '600' },
  strong: { fontSize: 16, fontWeight: '600' },
  preview: { fontSize: 16, lineHeight: 23 },
  body: { paddingTop: 12, paddingBottom: 22, gap: 14 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: 38,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: Platform.OS === 'android' ? 8 : 20,
    maxWidth: '100%',
  },
  input: { paddingHorizontal: 13, minHeight: 45, borderRadius: 12, fontSize: 16 },
  save: {
    height: 46,
    borderRadius: Platform.OS === 'android' ? 10 : 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 9,
  },
});

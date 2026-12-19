import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import { historyStorage } from '@/storage';
import {
  InvalidHistoryMetadataError,
  normalizeHistoryMetadata,
} from '@/services/history/historyMetadata';
import {
  BottomSheetFlatList,
  BottomSheetOverlay,
  BottomSheetScrollView,
} from './BottomSheetOverlay';

/** 候选标签和历史筛选操作共用的按钮。 */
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

/** 批量编辑时按操作类型筛选候选标签。 */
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

/** 按选择顺序显示可逐项移除的标签。 */
export function SelectedTags({
  selected,
  remove,
}: {
  selected: string[];
  remove: (tag: string) => void;
}) {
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

/** 搜索词仅在确认后成为标签。两个列表独立滚动，底部输入栏只随软键盘移动。 */
export function TagEditor({
  tags,
  recordTags,
  selected,
  setSelected,
  visible,
  onClose,
  filter = false,
}: {
  tags?: readonly string[];
  recordTags?: readonly string[];
  selected: string[];
  setSelected: React.Dispatch<React.SetStateAction<string[]>>;
  visible: boolean;
  onClose: () => void;
  /** 分类筛选可引用超过单条记录数量上限的标签。 */
  filter?: boolean;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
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
  // 历史页直接使用已有列表，首页每次打开抽屉时只读一次。
  const [loadedTags, setLoadedTags] = useState<string[] | null>();
  useEffect(() => {
    if (!visible || tags !== undefined) {
      return;
    }
    const controller = new AbortController();
    void historyStorage.getAllItems(controller.signal).then(
      (items) => {
        if (!controller.signal.aborted) {
          setLoadedTags(Array.from(new Set(items.flatMap((item) => item.tags ?? []))).sort());
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setLoadedTags(null);
        }
      }
    );
    return () => controller.abort();
  }, [visible, tags]);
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
  const invalidTag = t(filter ? 'history.invalidCategoryTag' : 'history.invalidTag');
  const addEnabled = !!tagName(query);
  const hasSelection = selected.length > 0;
  const append = (name: string) => {
    // 一个 Unicode 码点最多占两个 UTF-16 单元，超长粘贴内容无需进入保存校验。
    if (name.length > 128) {
      Alert.alert(t('history.editTags'), invalidTag);
      return false;
    }
    try {
      // 只复用保存校验，不采用排序结果，以免移动已选标签。
      normalizeHistoryMetadata({ tags: filter ? [name] : [...selected, name] });
    } catch (error) {
      if (!(error instanceof InvalidHistoryMetadataError)) {
        throw error;
      }
      Alert.alert(t('history.editTags'), invalidTag);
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
      onReplaced={onClose}
      onRequestClose={() => {
        Keyboard.dismiss();
        onClose();
      }}
      onDismiss={() => {
        setQuery('');
        setLoadedTags(undefined);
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
            <Text accessibilityRole="alert" style={{ color: c.error }}>
              {t('history.loadFailed')}
            </Text>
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
          <Text style={[styles.strong, { color: addEnabled ? c.localActionText : c.textDisabled }]}>
            {t('common.add')}
          </Text>
        </Pressable>
      </View>
    </BottomSheetOverlay>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 22, gap: 14 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  strong: { fontSize: 16, fontWeight: '600' },
  input: { paddingHorizontal: 13, minHeight: 45, borderRadius: 12, fontSize: 16 },
  chip: {
    minHeight: 38,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: Platform.OS === 'android' ? 8 : 20,
    maxWidth: '100%',
  },
  clearTags: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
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
});

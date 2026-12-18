import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { CheckSquare, Plus, Square, Trash2 } from 'react-native-feather';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useTranslation } from 'react-i18next';
import { randomUUID } from 'expo-crypto';
import { useTheme } from '@/hooks/useTheme';
import { HistorySheet, TagButton } from './MetadataEditor';
import { browseHistory, type BrowseFilter } from './historyBrowse';
import type { HistoryItem } from '@/types/clipboard';

const storageKey = '@syncclipboard:history:categories';
const builtins = ['all', 'Text', 'Link', 'Image', 'File'] as const;
type Base = (typeof builtins)[number];
type Category = { id: string; base: Base; tag?: string; name?: string; hidden?: boolean };
const defaults: Category[] = builtins.map((base) => ({ id: base, base }));

function newCategoryId(base: Base) {
  return base + ':' + randomUUID();
}

/** 图片组合分类与内置图片分类共用预览和布局。 */
export function isImageCategory(key: string) {
  return key === 'Image' || key.startsWith('Image:');
}

function readCategories(raw: string): Category[] {
  const stored = JSON.parse(raw);
  if (!Array.isArray(stored)) {
    throw new Error('Invalid history categories');
  }
  const categories = new Map(defaults.map((item) => [item.id, item]));
  for (const item of stored) {
    if (!builtins.includes(item?.base)) {
      continue;
    }
    const { base, tag, hidden } = item;
    const validTag = typeof tag === 'string' && tag.trim().length > 0;
    if (tag !== undefined && !validTag) {
      continue;
    }
    const name = tag && typeof item.name === 'string' ? item.name.trim() : undefined;
    let id = base;
    if (tag) {
      const validId = typeof item.id === 'string' && item.id.startsWith(base + ':');
      id = validId ? item.id : newCategoryId(base);
    }
    categories.set(id, { id, base, tag, name, hidden: hidden === true });
  }
  return Array.from(categories.values());
}

const labelKeys = {
  all: 'history.tabAll',
  Text: 'history.tabText',
  Link: 'history.tabLink',
  Image: 'history.tabImage',
  File: 'history.tabFile',
} as const;

function categoryDescription(name: string | undefined, condition: string) {
  const custom = name?.trim();
  return custom ? custom + ' · ' + condition : condition;
}

function useCategoryTitles() {
  const { t } = useTranslation();
  return useCallback(
    ({ base, tag, name }: Omit<Category, 'id'>) => {
      if (name?.trim()) {
        return name.trim();
      }
      const label = t(labelKeys[base]);
      if (!tag) {
        return label;
      }
      return base === 'all' ? '#' + tag : '#' + tag + ' · ' + label;
    },
    [t]
  );
}

/** 在搜索、收藏和标签筛选后分组。内置分类即使被隐藏，仍可作为组合条件。 */
function groupCategories(items: HistoryItem[], filter: BrowseFilter, routes: Category[]) {
  const pages = browseHistory(items, filter);
  const byBase = new Map<Base, Map<string, HistoryItem[]>>();
  for (const route of routes) {
    if (!route.tag) {
      continue;
    }
    let group = byBase.get(route.base);
    if (!group) {
      group = new Map();
      byBase.set(route.base, group);
    }
    const matches = group.get(route.tag) ?? [];
    group.set(route.tag, matches);
    pages[route.id] = matches;
  }
  for (const [base, group] of byBase) {
    for (const item of pages[base]) {
      for (const tag of item.tags ?? []) {
        group.get(tag)?.push(item);
      }
    }
  }
  return pages;
}

/** 用稳定的分类标识保留选中页，避免隐藏前面的分类后跳到另一页。 */
export function useHistoryCategories(items: HistoryItem[], filter: BrowseFilter) {
  const title = useCategoryTitles();
  const [categories, setCategories] = useState(defaults);
  const [selected, setSelected] = useState('all');
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>('loading');
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const raw = await AsyncStorage.getItem(storageKey);
        if (!active) {
          return;
        }
        if (raw !== null && raw !== undefined) {
          setCategories(readCategories(raw));
        }
        setLoadState('ready');
      } catch (error) {
        if (active) {
          console.error('Failed to load history categories', error);
          setLoadState('failed');
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, []);
  const routes = useMemo(() => {
    const visible = categories.filter((item) => !item.hidden);
    if (!visible.length) {
      visible.push(defaults[0]);
    }
    return visible.map((item) => {
      const label = title(item);
      const condition = title({ base: item.base, tag: item.tag });
      return {
        ...item,
        key: item.id,
        title: label,
        menuTitle: categoryDescription(item.name, condition),
      };
    });
  }, [categories, title]);
  const index = Math.max(
    0,
    routes.findIndex((item) => item.key === selected)
  );
  const select = useCallback((next: number) => setSelected(routes[next].key), [routes]);
  const pages = useMemo(() => groupCategories(items, filter, routes), [items, filter, routes]);
  const save = async (next: Category[]) => {
    await AsyncStorage.setItem(storageKey, JSON.stringify(next));
    // 隐藏或删除当前页时沿原顺序向右找相邻页，末尾则回到左侧。
    const enabled = next.filter((item) => !item.hidden).map((item) => item.id);
    const remaining = new Set(enabled);
    const neighbor =
      routes.slice(index).find((route) => remaining.has(route.key)) ??
      routes
        .slice(0, index)
        .reverse()
        .find((route) => remaining.has(route.key));
    setSelected(neighbor?.key ?? enabled[0] ?? 'all');
    setCategories(next);
  };
  return { categories, loadState, routes, index, select, pages, save };
}

/** 分类草稿只在保存成功后替换历史页正在使用的配置。 */
export function HistoryCategories({
  categories,
  tags,
  save,
  close,
}: {
  categories: Category[];
  tags: string[];
  save: (next: Category[]) => Promise<void>;
  close: () => void;
}) {
  const { t } = useTranslation();
  const title = useCategoryTitles();
  const {
    theme: { colors: c },
  } = useTheme();
  const [draft, setDraft] = useState(categories);
  const [base, setBase] = useState<Base>();
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<{ message: string }>();
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await save(draft.map((item) => ({ ...item, name: item.name?.trim() || undefined })));
      setSaved(true);
    } catch (reason) {
      console.error('Failed to save history categories', reason);
      setError({ message: t('history.saveFailed') });
      setBusy(false);
    }
  };
  const row = (item: Category) => {
    const Icon = item.hidden ? Square : CheckSquare;
    const key = item.id;
    const condition = title({ base: item.base, tag: item.tag });
    const description = categoryDescription(item.name, condition);
    const update = (change: Pick<Category, 'name' | 'hidden'>) => {
      setError(undefined);
      setDraft((current) =>
        current.map((entry) => (entry.id === key ? { ...entry, ...change } : entry))
      );
    };
    return (
      <View key={key}>
        <View style={styles.row}>
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel={description}
            accessibilityState={{ checked: !item.hidden }}
            disabled={busy}
            style={styles.option}
            onPress={() => update({ hidden: !item.hidden })}
          >
            <Icon stroke={item.hidden ? c.textSecondary : c.recordAction} width={20} height={20} />
            <Text style={[styles.label, { color: c.text }]}>{condition}</Text>
          </Pressable>
          {!!item.tag && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('history.deleteCategory', { name: description })}
              disabled={busy}
              style={styles.delete}
              onPress={() => {
                setError(undefined);
                setDraft(draft.filter((entry) => entry.id !== key));
              }}
            >
              <Trash2 stroke={c.error} width={18} height={18} />
            </Pressable>
          )}
        </View>
        {!!item.tag && (
          <TextInput
            accessibilityLabel={t('history.categoryName', { condition })}
            placeholder={t('history.optionalCategoryName')}
            placeholderTextColor={c.textSecondary}
            editable={!busy}
            value={item.name ?? ''}
            onChangeText={(name) => update({ name })}
            style={[styles.input, { color: c.text, backgroundColor: c.background }]}
          />
        )}
      </View>
    );
  };

  if (base) {
    const needle = search.trim().toLowerCase();
    const existing = new Set(draft.filter((item) => item.base === base).map((item) => item.tag));
    const choices = tags.filter((tag) => tag.toLowerCase().includes(needle) && !existing.has(tag));
    return (
      <HistorySheet
        key="add"
        title={t('history.addCategory')}
        close={() => setBase(undefined)}
        button={t('common.cancel')}
      >
        <Text style={{ color: c.textSecondary }}>{t('history.categoryHint')}</Text>
        <View style={styles.chips}>
          {builtins.map((type) => (
            <TagButton
              key={type}
              name={type === 'all' ? t('history.tagOnly') : title({ base: type })}
              active={base === type}
              press={() => setBase(type)}
            />
          ))}
        </View>
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder={t('history.tagSearch')}
          placeholderTextColor={c.textSecondary}
          style={[styles.input, { color: c.text, backgroundColor: c.background }]}
        />
        <View style={styles.chips}>
          {choices.map((tag) => (
            <TagButton
              key={tag}
              name={tag}
              press={() => {
                setDraft([...draft, { id: newCategoryId(base), base, tag }]);
                setBase(undefined);
              }}
            />
          ))}
          {!choices.length && (
            <Text style={{ color: c.textSecondary }}>{t('history.noAvailableTags')}</Text>
          )}
        </View>
      </HistorySheet>
    );
  }

  return (
    <HistorySheet
      key="edit"
      title={t('history.customCategories')}
      close={close}
      submit={submit}
      busy={busy}
      saved={saved}
      error={error}
    >
      <Text style={[styles.heading, { color: c.textSecondary }]}>
        {t('history.builtInCategories')}
      </Text>
      {draft.filter((item) => !item.tag).map(row)}
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        style={styles.option}
        onPress={() => {
          setSearch('');
          setBase('all');
        }}
      >
        <Plus width={20} height={20} stroke={c.recordAction} />
        <Text style={{ color: c.recordAction }}>{t('history.addCategory')}</Text>
      </Pressable>
      {draft.filter((item) => item.tag).map(row)}
      {draft.every((item) => item.hidden) && (
        <Text style={{ color: c.textSecondary }}>{t('history.categoryFallback')}</Text>
      )}
    </HistorySheet>
  );
}

const styles = StyleSheet.create({
  heading: { fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center' },
  option: {
    flexGrow: 1,
    flexShrink: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  label: { fontSize: 16, flexShrink: 1 },
  delete: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: { minHeight: 44, borderRadius: 12, paddingHorizontal: 12, fontSize: 16 },
});

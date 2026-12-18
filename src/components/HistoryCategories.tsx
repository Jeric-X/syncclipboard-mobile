import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Alert,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { CheckSquare, Edit2, Menu, Plus, Square, Trash2 } from 'react-native-feather';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import { usePreventRemove, type NavigationAction } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useTranslation } from 'react-i18next';
import { randomUUID } from 'expo-crypto';
import { useTheme } from '@/hooks/useTheme';
import { confirmUnsavedChanges } from '@/screens/settings/confirmUnsavedChanges';
import { useHistoryStore } from '@/stores/historyStore';
import { TagButton, toggleTag } from './MetadataEditor';
import { browseHistory, type BrowseFilter } from './historyBrowse';
import type { HistoryItem } from '@/types/clipboard';

export type HistoryStackParams = {
  HistoryMain: undefined;
  HistoryCategories: undefined;
  CategoryEditor: { id: string } | undefined;
};
const storageKey = '@syncclipboard:history:categories';
const types = ['Text', 'Link', 'Image', 'File'] as const;
type Kind = (typeof types)[number];
type Base = 'all' | Kind;
type Rules = { types: Kind[]; tags: string[]; anyTag: boolean; either: boolean };
type Category = { id: string; hidden?: boolean } & (
  | { base: Base; rules?: never; name?: never }
  | { base?: never; rules: Rules; name?: string }
);
const defaults: Category[] = ['all' as const, ...types].map((base) => ({ id: base, base }));
const emptyRules: Rules = { types: [], tags: [], anyTag: false, either: false };

function readCategories(raw: string): Category[] {
  const stored = JSON.parse(raw);
  const invalid = new Error('Invalid history categories');
  if (!Array.isArray(stored)) {
    throw invalid;
  }
  const categories = new Map<string, Category>();
  for (const item of stored) {
    const hidden = item?.hidden === true;
    const base = defaults.find((entry) => entry.id === item?.base)?.base;
    let rules: Rules;
    if (item?.rules) {
      const { types: kinds, tags, anyTag, either } = item.rules;
      const validTypes = Array.isArray(kinds) && kinds.every((kind) => types.includes(kind));
      const validTags =
        Array.isArray(tags) && tags.every((tag) => typeof tag === 'string' && tag.trim());
      if (!validTypes || !validTags) {
        throw invalid;
      }
      if (!kinds.length && !tags.length) {
        throw invalid;
      }
      rules = { types: kinds, tags, anyTag: anyTag === true, either: either === true };
    } else if (!base) {
      continue;
    } else if (item.tag === undefined) {
      categories.set(base, { id: base, base, hidden });
      continue;
    } else {
      // 旧配置为单个内置类型和一个标签，保留原 ID 和手填名称。
      if (typeof item.tag !== 'string' || !item.tag.trim()) {
        continue;
      }
      rules = { ...emptyRules, types: base === 'all' ? [] : [base], tags: [item.tag] };
    }
    const validId =
      typeof item.id === 'string' && item.id.includes(':') && !categories.has(item.id);
    const id = validId ? item.id : 'custom:' + randomUUID();
    const name = typeof item.name === 'string' ? item.name.trim() || undefined : undefined;
    categories.set(id, { id, rules, name, hidden });
  }
  if (stored.length && !categories.size) {
    throw invalid;
  }
  // 旧版本可只存自定义项。已有内置项的位置不变。
  return [...defaults.filter((item) => !categories.has(item.id)), ...categories.values()];
}

const labelKeys = {
  all: 'history.tabAll',
  Text: 'history.tabText',
  Link: 'history.tabLink',
  Image: 'history.tabImage',
  File: 'history.tabFile',
} as const;

function useCategoryTitle() {
  const { t } = useTranslation();
  return useCallback(
    (item: Category) => {
      if (!item.rules) {
        return t(labelKeys[item.base]);
      }
      const labels = item.rules.types.map((type) => t(labelKeys[type]));
      return item.name || [...labels, ...item.rules.tags].join('·');
    },
    [t]
  );
}

function imageOnly(item: Category) {
  if (!item.rules) {
    return item.base === 'Image';
  }
  const { types, tags, either } = item.rules;
  return types.length === 1 && types[0] === 'Image' && !(either && tags.length);
}

/** 复用内置分组，组合时沿用全量页的顺序，命中多个条件的记录也只出现一次。 */
function groupCategories(items: HistoryItem[], filter: BrowseFilter, routes: Category[]) {
  const pages = browseHistory(items, filter);
  const byTag = new Map<Base, Map<string, HistoryItem[]>>();
  const sets = new Map<Kind, Set<HistoryItem>>();
  const members = (kind: Kind) => {
    let set = sets.get(kind);
    if (!set) {
      set = new Set(pages[kind]);
      sets.set(kind, set);
    }
    return set;
  };
  for (const { id, rules } of routes) {
    if (!rules) {
      continue;
    }
    const { types, tags, anyTag, either } = rules;
    const oneType = types.length === 1 && !(either && tags.length);
    if (oneType && !tags.length) {
      pages[id] = pages[types[0]];
      continue;
    }
    // 标签分类和旧版的单类型加标签组合共用一次扫描。
    if (tags.length === 1 && (!types.length || oneType)) {
      const base = types[0] ?? 'all';
      let index = byTag.get(base);
      if (!index) {
        index = new Map();
        byTag.set(base, index);
      }
      const matches = index.get(tags[0]) ?? [];
      index.set(tags[0], matches);
      pages[id] = matches;
      continue;
    }
    const source = oneType ? pages[types[0]] : pages.all;
    const groups = oneType ? [] : types.map(members);
    pages[id] = source.filter((item) => {
      if (groups.length) {
        const matches = groups.some((group) => group.has(item));
        if (!tags.length) {
          return matches;
        }
        // 或者命中、并且落空时，标签不再影响结果。
        if (either && matches) {
          return true;
        }
        if (!either && !matches) {
          return false;
        }
      }
      const has = (tag: string) => item.tags?.includes(tag);
      return anyTag && tags.length ? tags.some(has) : tags.every(has);
    });
  }
  for (const [base, index] of byTag) {
    for (const item of pages[base]) {
      for (const tag of item.tags ?? []) {
        const matches = index.get(tag);
        if (matches && matches.at(-1) !== item) {
          matches.push(item);
        }
      }
    }
  }
  return pages;
}

function useCategoryState() {
  const title = useCategoryTitle();
  const [categories, setCategories] = useState(defaults);
  const [selected, setSelected] = useState<string>();
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const raw = await AsyncStorage.getItem(storageKey);
        if (!active) {
          return;
        }
        if (raw != null) {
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
    return visible.map((item) => ({
      ...item,
      key: item.id,
      title: title(item),
      imageOnly: imageOnly(item),
      custom: !!item.rules,
    }));
  }, [categories, title]);
  const index = Math.max(
    0,
    routes.findIndex((item) => item.key === selected)
  );
  const select = useCallback(
    (next: number) => {
      if (routes[next]) {
        setSelected(routes[next].key);
      }
    },
    [routes]
  );
  const save = useCallback(
    async (next: Category[]) => {
      if (saving.current || loadState !== 'ready') {
        return false;
      }
      saving.current = true;
      setBusy(true);
      try {
        await AsyncStorage.setItem(storageKey, JSON.stringify(next));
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
        return true;
      } catch (reason) {
        console.error('Failed to save history categories', reason);
        return false;
      } finally {
        saving.current = false;
        setBusy(false);
      }
    },
    [index, loadState, routes]
  );
  return { categories, loadState, routes, index, select, save, busy };
}

const CategoriesContext = createContext<ReturnType<typeof useCategoryState> | null>(null);

/** 导航栈各页共享已保存的分类，编辑中的条件只留在编辑页。 */
export function CategoryProvider({ children }: React.PropsWithChildren) {
  const state = useCategoryState();
  return <CategoriesContext.Provider value={state}>{children}</CategoriesContext.Provider>;
}

function useCategories() {
  const state = useContext(CategoriesContext);
  if (!state) {
    throw new Error('Missing category provider');
  }
  return state;
}

/** 搜索、收藏和标签筛选均先于分类规则。 */
export function useHistoryCategories(items: HistoryItem[], filter: BrowseFilter) {
  const { loadState, routes, index, select } = useCategories();
  const pages = useMemo(() => groupCategories(items, filter, routes), [items, filter, routes]);
  return { loadState, routes, index, select, pages };
}

type Drag = { from: number; dy: number; initial: number };
function DragHandle({
  name,
  disabled,
  move,
  drag,
}: {
  name: string;
  disabled: boolean;
  move: (delta: number) => void;
  drag: (dy: number, stage: 'start' | 'move' | 'drop' | 'cancel') => void;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  const pan = usePanGesture({
    runOnJS: true,
    enabled: !disabled,
    maxPointers: 1,
    minDistance: 3,
    shouldCancelWhenOutside: false,
    onActivate: (e) => drag(e.translationY, 'start'),
    onUpdate: (e) => drag(e.translationY, 'move'),
    onDeactivate: (e) => drag(e.translationY, e.canceled ? 'cancel' : 'drop'),
  });
  return (
    <GestureDetector gesture={pan}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={t('history.moveCategory', { name })}
        accessibilityActions={[
          { name: 'increment', label: t('history.moveTagLater') },
          { name: 'decrement', label: t('history.moveTagEarlier') },
        ]}
        onAccessibilityAction={({ nativeEvent }) =>
          move(nativeEvent.actionName === 'increment' ? 1 : -1)
        }
        style={styles.icon}
      >
        <Menu width={18} height={18} stroke={c.textSecondary} />
      </View>
    </GestureDetector>
  );
}

/** 拖动时仅平移行，松手后一次保存顺序，避免重挂载手势目标。 */
export function HistoryCategories({
  navigation,
}: NativeStackScreenProps<HistoryStackParams, 'HistoryCategories'>) {
  const { categories, save, busy } = useCategories();
  const title = useCategoryTitle();
  const { t } = useTranslation();
  const {
    theme: { colors: c },
  } = useTheme();
  const { fontScale } = useWindowDimensions();
  const height = Math.max(56, Math.ceil(24 * fontScale) + 20);
  const list = useRef<ScrollViewInstance>(null);
  const scroll = useRef({ top: 0, height: 0 });
  const [drag, setDrag] = useState<Drag>();
  const gesture = useRef<Drag | undefined>(undefined);
  const updateDrag = (value?: Drag) => {
    gesture.current = value;
    setDrag(value);
  };
  const [pending, setPending] = useState<Category[]>();
  const [failed, setFailed] = useState(false);
  const rows = pending ?? categories;
  const commit = async (next: Category[], action?: NavigationAction) => {
    if (busy) {
      return;
    }
    setPending(next);
    setFailed(false);
    if (await save(next)) {
      setPending(undefined);
      if (action) {
        navigation.dispatch(action);
      }
    } else {
      setFailed(true);
    }
  };
  usePreventRemove(!!pending, ({ data }) => {
    if (pending && failed) {
      confirmUnsavedChanges(
        t,
        t('history.leaveCategoryList'),
        () => navigation.dispatch(data.action),
        () => void commit(pending, data.action)
      );
    }
  });
  const move = (from: number, to: number) => {
    if (busy || from === to || to < 0 || to >= rows.length) {
      return;
    }
    const next = [...rows];
    next.splice(to, 0, ...next.splice(from, 1));
    void commit(next);
  };
  const target = (from: number, dy: number) =>
    Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / height)));
  const to = drag ? target(drag.from, drag.dy) : -1;
  const dragging = !!drag;
  useEffect(() => {
    if (!dragging) {
      return;
    }
    // 手指停在边缘也能继续拖到屏幕外的分类。
    const timer = setInterval(() => {
      const current = gesture.current;
      if (!current) {
        return;
      }
      const viewport = scroll.current;
      const y = (current.from + 0.5) * height + current.dy - viewport.top;
      const speed = y < 36 ? -10 : y > viewport.height - 36 ? 10 : 0;
      const limit = rows.length * height - viewport.height;
      const top = Math.max(0, Math.min(limit, viewport.top + speed));
      const delta = top - viewport.top;
      if (!delta) {
        return;
      }
      viewport.top = top;
      list.current?.scrollTo({ y: top, animated: false });
      updateDrag({ ...current, dy: current.dy + delta });
    }, 24);
    return () => clearInterval(timer);
  }, [dragging, height, rows.length]);

  const remove = (item: Category) => {
    Alert.alert(
      t('history.deleteCategory', { name: title(item) }),
      t('history.deleteCategoryHint'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: () => void commit(rows.filter((entry) => entry.id !== item.id)),
        },
      ]
    );
  };
  return (
    <View style={styles.fill}>
      <Pressable
        disabled={busy || failed}
        accessibilityRole="button"
        style={styles.add}
        onPress={() => navigation.navigate('CategoryEditor')}
      >
        <Plus stroke={c.recordAction} width={20} height={20} />
        <Text style={[styles.label, { color: c.recordAction }]}>{t('history.addCategory')}</Text>
      </Pressable>
      {failed && (
        <View style={styles.warning}>
          <Text style={[styles.label, { color: c.error }]}>{t('history.saveFailed')}</Text>
          <Pressable accessibilityRole="button" onPress={() => pending && void commit(pending)}>
            <Text style={{ color: c.recordAction }}>{t('common.retry')}</Text>
          </Pressable>
        </View>
      )}
      <ScrollView
        ref={list}
        scrollEnabled={!dragging}
        bounces={false}
        onLayout={(e) => {
          scroll.current.height = e.nativeEvent.layout.height;
        }}
        scrollEventThrottle={16}
        onScroll={(e) => {
          if (!dragging) {
            scroll.current.top = e.nativeEvent.contentOffset.y;
          }
        }}
      >
        <View style={[styles.card, { backgroundColor: c.surface }]}>
          {rows.map((item, index) => {
            const label = title(item);
            const Icon = item.hidden ? Square : CheckSquare;
            const active = drag?.from === index;
            let shift = 0;
            if (active) {
              shift = drag.dy;
            } else if (drag && index > drag.from && index <= to) {
              shift = -height;
            } else if (drag && index < drag.from && index >= to) {
              shift = height;
            }
            return (
              <View
                key={item.id}
                style={[
                  styles.row,
                  {
                    height,
                    transform: [{ translateY: shift }],
                    borderColor: c.border,
                    backgroundColor: active ? c.localActionFill : c.surface,
                  },
                  active && styles.raised,
                ]}
              >
                <DragHandle
                  name={label}
                  disabled={busy}
                  move={(delta) => move(index, index + delta)}
                  drag={(distance, stage) => {
                    if (stage === 'start') {
                      updateDrag({ from: index, dy: distance, initial: scroll.current.top });
                      return;
                    }
                    if (stage === 'cancel') {
                      updateDrag();
                      return;
                    }
                    const current = gesture.current;
                    if (!current) {
                      return;
                    }
                    const dy = distance + scroll.current.top - current.initial;
                    if (stage === 'drop') {
                      updateDrag();
                      move(index, target(index, dy));
                    } else {
                      updateDrag({ ...current, dy });
                    }
                  }}
                />
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityLabel={label}
                  accessibilityState={{ checked: !item.hidden }}
                  disabled={busy}
                  style={styles.option}
                  onPress={() =>
                    void commit(
                      rows.map((entry) =>
                        entry === item ? { ...entry, hidden: !item.hidden } : entry
                      )
                    )
                  }
                >
                  <Icon
                    stroke={item.hidden ? c.textSecondary : c.recordAction}
                    width={20}
                    height={20}
                  />
                  <Text
                    numberOfLines={1}
                    style={[styles.label, { color: item.hidden ? c.textSecondary : c.text }]}
                  >
                    {label}
                  </Text>
                </Pressable>
                {item.rules && (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('history.editCategoryNamed', { name: label })}
                      disabled={busy || failed}
                      onPress={() => navigation.navigate('CategoryEditor', { id: item.id })}
                      style={styles.icon}
                    >
                      <Edit2 width={18} height={18} stroke={c.recordAction} />
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('history.deleteCategory', { name: label })}
                      disabled={busy}
                      onPress={() => remove(item)}
                      style={styles.icon}
                    >
                      <Trash2 width={18} height={18} stroke={c.error} />
                    </Pressable>
                  </>
                )}
              </View>
            );
          })}
        </View>
        {rows.every((item) => item.hidden) && (
          <Text style={[styles.hint, { color: c.textSecondary }]}>
            {t('history.categoryFallback')}
          </Text>
        )}
      </ScrollView>
    </View>
  );
}

/** 组内先求值，再将类型、标签两组按所选关系组合。 */
export function CategoryEditor({
  navigation,
  route,
}: NativeStackScreenProps<HistoryStackParams, 'CategoryEditor'>) {
  const { categories, save, busy } = useCategories();
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  const title = useCategoryTitle();
  const { items } = useHistoryStore();
  const [original] = useState(() => categories.find((item) => item.id === route.params?.id));
  const [name, setName] = useState(original?.name ?? '');
  const [rules, setRules] = useState(original?.rules ?? emptyRules);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [exit, setExit] = useState<NavigationAction | 'back'>();
  const saved = !!exit;
  const tags = useMemo(
    () => Array.from(new Set(items.flatMap((item) => item.tags ?? []))).sort(),
    [items]
  );
  const needle = search.trim().toLowerCase();
  const available = tags.filter(
    (tag) => !rules.tags.includes(tag) && tag.toLowerCase().includes(needle)
  );
  const hasTypes = rules.types.length > 0;
  const hasTags = rules.tags.length > 0;
  const autoName = title({ id: '', rules });
  const changed =
    name.trim() !== (original?.name ?? '') ||
    JSON.stringify(rules) !== JSON.stringify(original?.rules ?? emptyRules);
  const submit = useCallback(
    async (destination: NavigationAction | 'back' = 'back') => {
      if (busy || saved) {
        return;
      }
      if (!hasTypes && !hasTags) {
        setError(t('history.categoryRuleRequired'));
        return;
      }
      const edited: Category = {
        id: original?.id ?? 'custom:' + randomUUID(),
        hidden: original?.hidden,
        name: name.trim() || undefined,
        rules,
      };
      const next = original
        ? categories.map((item) => (item.id === original.id ? edited : item))
        : [...categories, edited];
      if (await save(next)) {
        setExit(destination);
      } else {
        setError(t('history.saveFailed'));
      }
    },
    [busy, saved, hasTypes, hasTags, t, original, name, rules, categories, save]
  );
  usePreventRemove(!saved && (changed || busy), ({ data }) => {
    if (!busy) {
      confirmUnsavedChanges(
        t,
        t('history.leaveCategory'),
        () => navigation.dispatch(data.action),
        () => void submit(data.action)
      );
    }
  });
  useEffect(() => {
    if (exit === 'back') {
      navigation.goBack();
    } else if (exit) {
      navigation.dispatch(exit);
    }
  }, [navigation, exit]);
  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <Pressable
          accessibilityRole="button"
          disabled={busy || saved}
          style={styles.save}
          onPress={() => void submit()}
        >
          <Text style={[styles.saveText, { color: c.recordAction }]}>{t('common.save')}</Text>
        </Pressable>
      ),
    });
  }, [navigation, busy, saved, submit, c.recordAction, t]);
  const update = (change: Partial<Rules>) => {
    setError('');
    const next = { ...rules, ...change };
    if (next.tags.length < 2) {
      next.anyTag = false;
    }
    if (!next.types.length || !next.tags.length) {
      next.either = false;
    }
    setRules(next);
  };
  const toggleType = (type: Kind) => {
    const selected = rules.types.includes(type);
    update({
      types: selected ? rules.types.filter((value) => value !== type) : [...rules.types, type],
    });
  };
  const or = t('history.ruleOr');
  const and = t('history.ruleAnd');
  const typeSummary = rules.types.map((type) => t(labelKeys[type])).join(' ' + or + ' ');
  const tagSummary = rules.tags.join(' ' + (rules.anyTag ? or : and) + ' ');
  return (
    <>
      {!!error && (
        <Text
          accessibilityRole="alert"
          style={[styles.hint, { color: c.error, backgroundColor: c.surface }]}
        >
          {error}
        </Text>
      )}
      <ScrollView
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={styles.content}
      >
        <View pointerEvents={busy ? 'none' : 'auto'} style={styles.sections}>
          <View style={[styles.section, { backgroundColor: c.surface }]}>
            <Text style={[styles.heading, { color: c.text }]}>{t('history.categoryName')}</Text>
            <TextInput
              accessibilityLabel={t('history.categoryName')}
              value={name}
              placeholder={autoName || t('history.optionalCategoryName')}
              placeholderTextColor={c.textSecondary}
              editable={!busy}
              clearButtonMode="while-editing"
              onChangeText={setName}
              style={[styles.input, { color: c.text, backgroundColor: c.background }]}
            />
            <Text style={{ color: c.textSecondary }}>{t('history.autoCategoryName')}</Text>
          </View>
          <View style={[styles.section, { backgroundColor: c.surface }]}>
            <Text style={[styles.heading, { color: c.text }]}>{t('history.categoryTypes')}</Text>
            <View style={styles.chips}>
              {types.map((type) => (
                <TagButton
                  key={type}
                  name={t(labelKeys[type])}
                  active={rules.types.includes(type)}
                  press={() => toggleType(type)}
                />
              ))}
            </View>
            {rules.types.length > 1 && (
              <Text style={{ color: c.textSecondary }}>{typeSummary}</Text>
            )}
          </View>
          {hasTypes && hasTags && (
            <View style={[styles.relation, { backgroundColor: c.surface }]}>
              <TagButton
                name={and}
                active={!rules.either}
                press={() => update({ either: false })}
              />
              <TagButton name={or} active={rules.either} press={() => update({ either: true })} />
            </View>
          )}
          <View style={[styles.section, { backgroundColor: c.surface }]}>
            <Text style={[styles.heading, { color: c.text }]}>{t('history.tags')}</Text>
            {rules.tags.length > 1 && (
              <View style={styles.chips}>
                <TagButton
                  name={t('history.allCategoryTags')}
                  active={!rules.anyTag}
                  press={() => update({ anyTag: false })}
                />
                <TagButton
                  name={t('history.anyCategoryTag')}
                  active={rules.anyTag}
                  press={() => update({ anyTag: true })}
                />
              </View>
            )}
            {hasTags && (
              <>
                <View style={styles.chips}>
                  {rules.tags.map((tag) => (
                    <TagButton
                      key={tag}
                      name={tag}
                      active
                      press={() => update({ tags: toggleTag(rules.tags, tag) })}
                    />
                  ))}
                </View>
                {rules.tags.length > 1 && (
                  <Text style={{ color: c.textSecondary }}>{tagSummary}</Text>
                )}
              </>
            )}
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder={t('history.tagSearch')}
              editable={!busy}
              placeholderTextColor={c.textSecondary}
              style={[styles.input, { color: c.text, backgroundColor: c.background }]}
            />
            <View style={styles.chips}>
              {available.map((tag) => (
                <TagButton
                  key={tag}
                  name={tag}
                  press={() => update({ tags: toggleTag(rules.tags, tag) })}
                />
              ))}
              {!available.length && (
                <Text style={{ color: c.textSecondary }}>{t('history.noAvailableTags')}</Text>
              )}
            </View>
          </View>
        </View>
      </ScrollView>
    </>
  );
}
const styles = StyleSheet.create({
  fill: { flex: 1, paddingHorizontal: 16 },
  content: { padding: 16, paddingBottom: 40 },
  sections: { gap: 14 },
  section: { gap: 12, padding: 16, borderRadius: 18 },
  heading: { fontSize: 16, fontWeight: '600' },
  save: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 6 },
  saveText: { fontSize: 16, fontWeight: '600' },
  add: {
    minHeight: 54,
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    paddingHorizontal: 12,
  },
  warning: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  card: { borderRadius: 16, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  raised: { zIndex: 1 },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  option: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 },
  label: { fontSize: 16, flexShrink: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  relation: { alignSelf: 'center', flexDirection: 'row', gap: 6, padding: 6, borderRadius: 18 },
  input: { minHeight: 44, borderRadius: 12, paddingHorizontal: 12, fontSize: 16 },
  hint: { padding: 12 },
});

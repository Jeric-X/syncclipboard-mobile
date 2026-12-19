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
import { CheckSquare, Menu, Plus, Square, Trash2 } from 'react-native-feather';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  type SharedValue,
  scrollTo,
  useAnimatedRef,
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useScrollOffset,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { usePreventRemove, type NavigationAction } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useTranslation } from 'react-i18next';
import { randomUUID } from 'expo-crypto';
import { useTheme } from '@/hooks/useTheme';
import { confirmUnsavedChanges } from '@/screens/settings/confirmUnsavedChanges';
import { useHistoryStore } from '@/stores/historyStore';
import { ClipboardTypeBadge } from './ClipboardBadge';
import { EditIcon } from './EditIcon';
import { TagEditor } from './TagEditor';
import Ionicons from '@expo/vector-icons/Ionicons';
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
const categoryTypes = ['all', ...types] as const;
const defaults: Category[] = categoryTypes.map((base) => ({ id: base, base }));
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

type DragStage = 'start' | 'move' | 'drop' | 'cancel';

/** 只在目标位置改变时让相邻行让位。拖起的行始终保留原有文字和图标配色。 */
function CategoryRow({
  index,
  from,
  last,
  height,
  offset,
  target,
  lifted,
  children,
}: React.PropsWithChildren<{
  index: number;
  from: number;
  last: number;
  height: number;
  offset: SharedValue<number>;
  target: SharedValue<number>;
  lifted: SharedValue<boolean>;
}>) {
  const {
    theme: { colors: c, isDark },
  } = useTheme();
  const active = from === index;
  const motion = useAnimatedStyle(() => {
    if (from < 0) {
      return { transform: [{ translateY: 0 }, { scale: 1 }] };
    }
    if (active) {
      return {
        transform: [
          { translateY: offset.value },
          { scale: withTiming(lifted.value ? 1.022 : 1, { duration: 140 }) },
        ],
      };
    }
    let shift = 0;
    if (index > from && index <= target.value) {
      shift = -height;
    } else if (index < from && index >= target.value) {
      shift = height;
    }
    return { transform: [{ translateY: withTiming(shift, { duration: 140 }) }, { scale: 1 }] };
  });
  return (
    <Animated.View
      style={[
        styles.row,
        { height, backgroundColor: c.surface, borderColor: c.recordLine },
        index === 0 && styles.firstRow,
        index === last && styles.lastRow,
        active && {
          ...styles.raised,
          boxShadow: [
            {
              offsetX: 0,
              offsetY: 5,
              blurRadius: 15,
              spreadDistance: -2,
              color: isDark ? c.backdrop : c.borderSubtle,
            },
            { offsetX: 0, offsetY: 1, blurRadius: 3, color: c.borderSubtle },
          ],
        },
        motion,
      ]}
    >
      {children}
    </Animated.View>
  );
}

function DragHandle({
  name,
  index,
  active,
  disabled,
  move,
  drag,
}: {
  name: string;
  index: number;
  active: boolean;
  disabled: boolean;
  move: (delta: number) => void;
  drag: (index: number, dy: number, stage: DragStage) => void;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  const pan = usePanGesture({
    enabled: !disabled,
    maxPointers: 1,
    minDistance: 3,
    shouldCancelWhenOutside: false,
    onActivate: (e) => drag(index, e.translationY, 'start'),
    onUpdate: (e) => drag(index, e.translationY, 'move'),
    onDeactivate: (e) => drag(index, e.translationY, e.canceled ? 'cancel' : 'drop'),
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
        <Menu width={18} height={18} stroke={active ? c.recordAction : c.textSecondary} />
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
  const list = useAnimatedRef<ScrollViewInstance>();
  const scroll = useScrollOffset(list);
  const viewport = useSharedValue(0);
  const offset = useSharedValue(0);
  const initial = useSharedValue(0);
  const travel = useSharedValue(0);
  const anchor = useSharedValue(0);
  const direction = useSharedValue(0);
  const top = useSharedValue(0);
  const lifted = useSharedValue(false);
  const [from, setFrom] = useState(-1);
  const dragging = from >= 0;
  const target = useDerivedValue(() => from + Math.round(offset.value / height));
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
  usePreventRemove(dragging || !!pending, ({ data }) => {
    if (!dragging && pending && failed) {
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
  const last = rows.length - 1;
  const displacement = (index: number) => {
    'worklet';
    const dy = travel.value + top.value - initial.value;
    // 只限制继续拖出视口的位移。起始行可能只露出一部分，不能强行推回视口触发换位。
    const rowY = index * height - top.value;
    const minY = Math.min(0, -rowY);
    const maxY = Math.max(0, viewport.value - rowY - height);
    const visible = viewport.value > height ? Math.max(minY, Math.min(maxY, dy)) : dy;
    return Math.max(-index * height, Math.min((last - index) * height, visible));
  };
  // 手指靠近边缘时逐渐加速，列表与拖动行在同一帧移动相同距离。
  const autoScroll = useFrameCallback(({ timeSincePreviousFrame }) => {
    if (!lifted.value || from < 0 || !viewport.value) {
      return;
    }
    if (!direction.value) {
      return;
    }
    // 用手势位置判断边缘，避免可视范围不足一行半时，受限的行中心永远到不了边缘。
    const y = (from + 0.5) * height + travel.value - initial.value;
    const edge = Math.min(64, viewport.value / 3);
    // 从边缘往列表内部拖动时，不向反方向滚动。
    const speed =
      direction.value < 0 ? Math.min(0, y - edge) : Math.max(0, y - viewport.value + edge);
    if (speed === 0) {
      return;
    }
    const step =
      Math.max(-1, Math.min(1, speed / edge)) * Math.min(32, timeSincePreviousFrame ?? 16) * 0.5;
    // 全部隐藏时，用户可能已滚到末行下方的提示。保留该偏移，但不自动滚过最后一行。
    const limit = Math.max(top.value, (last + 1) * height - viewport.value);
    const next = Math.max(0, Math.min(limit, top.value + step));
    if (next !== top.value) {
      top.value = next;
      offset.value = displacement(from);
      scrollTo(list, 0, next, false);
    }
  }, false);
  useEffect(() => {
    autoScroll.setActive(dragging);
  }, [autoScroll, dragging]);
  const finish = ({ index, to }: { index: number; to: number }) => {
    setFrom(-1);
    move(index, to);
  };
  const drag = (index: number, distance: number, stage: DragStage) => {
    'worklet';
    if (stage === 'start') {
      if (dragging || lifted.value) {
        return;
      }
      anchor.value = 0;
      direction.value = 0;
      initial.value = scroll.value;
      top.value = scroll.value;
      lifted.value = true;
      scheduleOnRN(setFrom, index);
    }
    if (!lifted.value) {
      return;
    }
    // 记录最近一次明确的移动方向，允许在同一次拖动中反向滚动，忽略指尖抖动。
    const delta = distance - anchor.value;
    if (Math.abs(delta) >= 10) {
      direction.value = Math.sign(delta);
    }
    if (delta * direction.value > 0) {
      anchor.value = distance;
    }
    travel.value = distance;
    const clamped = displacement(index);
    if (stage === 'start' || stage === 'move') {
      offset.value = clamped;
      return;
    }
    lifted.value = false;
    const to = stage === 'cancel' ? index : index + Math.round(clamped / height);
    offset.value = withTiming((to - index) * height, { duration: 165 }, (done) => {
      if (done) {
        scheduleOnRN(finish, { index, to });
      }
    });
  };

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
        disabled={busy || dragging || failed}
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
          <Pressable
            accessibilityRole="button"
            disabled={busy || dragging}
            onPress={() => pending && void commit(pending)}
          >
            <Text style={{ color: c.recordAction }}>{t('common.retry')}</Text>
          </Pressable>
        </View>
      )}
      <Animated.ScrollView
        ref={list}
        scrollEnabled={!dragging}
        bounces={false}
        onLayout={(e) => {
          viewport.value = e.nativeEvent.layout.height;
        }}
        contentContainerStyle={styles.listContent}
        scrollEventThrottle={16}
      >
        <View style={[styles.list, { backgroundColor: c.recordLens }]}>
          {rows.map((item, index) => {
            const label = title(item);
            const Icon = item.hidden ? Square : CheckSquare;
            const active = from === index;
            return (
              <CategoryRow
                key={item.id}
                index={index}
                from={from}
                last={last}
                height={height}
                offset={offset}
                target={target}
                lifted={lifted}
              >
                <DragHandle
                  name={label}
                  index={index}
                  active={active}
                  disabled={busy || (dragging && !active)}
                  move={(delta) => move(index, index + delta)}
                  drag={drag}
                />
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityLabel={label}
                  accessibilityState={{ checked: !item.hidden }}
                  disabled={busy || dragging}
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
                      disabled={busy || dragging || failed}
                      onPress={() => navigation.navigate('CategoryEditor', { id: item.id })}
                      style={styles.icon}
                    >
                      <EditIcon width={18} height={18} stroke={c.recordAction} />
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('history.deleteCategory', { name: label })}
                      disabled={busy || dragging}
                      onPress={() => remove(item)}
                      style={styles.icon}
                    >
                      <Trash2 width={18} height={18} stroke={c.error} />
                    </Pressable>
                  </>
                )}
              </CategoryRow>
            );
          })}
        </View>
        {rows.every((item) => item.hidden) && (
          <Text style={[styles.hint, { color: c.textSecondary }]}>
            {t('history.categoryFallback')}
          </Text>
        )}
      </Animated.ScrollView>
    </View>
  );
}

/** 关系选择与内容选项分开呈现，避免把“并且”当作另一条条件。 */
function MatchMode({
  label,
  choices,
  second,
  change,
}: {
  label: string;
  choices: [string, string];
  second: boolean;
  change: (value: boolean) => void;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  return (
    <View style={styles.modeRow}>
      <Text style={[styles.fieldText, { color: c.text }]}>{label}</Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        style={[styles.segment, { backgroundColor: c.recordLens }]}
      >
        {choices.map((text, i) => {
          const checked = second === (i === 1);
          return (
            <Pressable
              key={text}
              accessibilityRole="radio"
              accessibilityState={{ checked }}
              onPress={() => change(i === 1)}
              hitSlop={{ top: 5, bottom: 5 }}
              style={[styles.mode, checked && { backgroundColor: c.surface }]}
            >
              <Text
                style={[
                  styles.modeLabel,
                  { color: checked ? c.text : c.textSecondary },
                  checked && styles.emphasis,
                ]}
              >
                {text}
              </Text>
            </Pressable>
          );
        })}
      </View>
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
  const [editingTags, setEditingTags] = useState(false);
  const [error, setError] = useState('');
  const [exit, setExit] = useState<NavigationAction | 'back'>();
  const saved = !!exit;
  const tags = useMemo(
    () => Array.from(new Set(items.flatMap((item) => item.tags ?? []))).sort(),
    [items]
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
  const update = (change: Partial<Rules> | ((current: Rules) => Partial<Rules>)) => {
    setError('');
    setRules((current) => {
      const patch = typeof change === 'function' ? change(current) : change;
      const next = { ...current, ...patch };
      if (next.tags.length < 2) {
        next.anyTag = false;
      }
      if (!next.types.length || !next.tags.length) {
        next.either = false;
      }
      return next;
    });
  };
  const setTags = (action: React.SetStateAction<string[]>) => {
    update((current) => ({ tags: typeof action === 'function' ? action(current.tags) : action }));
  };
  const toggleType = (type: Base) => {
    if (type === 'all') {
      update({ types: [] });
      return;
    }
    update(({ types }) => ({
      types: types.includes(type) ? types.filter((value) => value !== type) : [...types, type],
    }));
  };
  const typeColors = {
    Text: c.recordText,
    Link: c.recordLink,
    Image: c.recordImage,
    File: c.recordFile,
  };
  const header = (label: string, hint?: string) => (
    <View style={styles.sectionTitle}>
      <Text accessibilityRole="header" style={[styles.heading, { color: c.textSecondary }]}>
        {label}
      </Text>
      {!!hint && <Text style={[styles.caption, { color: c.recordSecondary }]}>{hint}</Text>}
    </View>
  );
  const group = [styles.card, { backgroundColor: c.surface }];
  const selectedTags = rules.tags.join(' · ');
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
          <View>
            {header(t('history.categoryName'), t('history.autoCategoryName'))}
            <TextInput
              accessibilityLabel={t('history.categoryName')}
              value={name}
              placeholder={autoName || t('history.optionalCategoryName')}
              placeholderTextColor={autoName ? c.recordSecondary : c.textTertiary}
              editable={!busy}
              clearButtonMode="while-editing"
              onChangeText={setName}
              style={[styles.nameInput, { color: c.text, backgroundColor: c.surface }]}
            />
          </View>
          <View>
            {header(
              t('history.categoryTypes'),
              hasTypes ? t('history.categoryTypeHint') : undefined
            )}
            <View style={group}>
              {categoryTypes.map((type, index) => {
                const selected = type === 'all' ? !hasTypes : rules.types.includes(type);
                const label = type === 'all' ? t('history.categoryAnyType') : t(labelKeys[type]);
                return (
                  <Pressable
                    key={type}
                    accessibilityRole="checkbox"
                    accessibilityLabel={label}
                    accessibilityState={{ checked: selected }}
                    onPress={() => toggleType(type)}
                    style={({ pressed }) => [
                      styles.typeRow,
                      pressed && { backgroundColor: c.recordLens },
                    ]}
                  >
                    {type === 'all' ? (
                      <View style={[styles.allTypes, { backgroundColor: c.recordLens }]}>
                        <Ionicons name="grid-outline" color={c.recordInk} size={19} />
                      </View>
                    ) : (
                      <ClipboardTypeBadge type={type} compact tint={typeColors[type]} />
                    )}
                    <View
                      style={[
                        styles.typeLabel,
                        index > 0 && [styles.hairline, { borderColor: c.recordLine }],
                      ]}
                    >
                      <Text style={[styles.fieldText, { color: c.text }]}>{label}</Text>
                      <Ionicons
                        name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                        size={24}
                        color={selected ? c.recordAction : c.border}
                      />
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
          <View>
            {header(t('history.tags'))}
            <View style={group}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('history.editTags')}
                accessibilityValue={{ text: selectedTags }}
                disabled={busy}
                onPress={() => setEditingTags(true)}
                style={({ pressed }) => [
                  styles.tagRow,
                  pressed && { backgroundColor: c.recordLens },
                ]}
              >
                <Ionicons name="pricetags-outline" color={c.recordAction} size={22} />
                <Text
                  numberOfLines={2}
                  style={[styles.tagText, { color: hasTags ? c.text : c.recordAction }]}
                >
                  {selectedTags || t('history.selectCategoryTags')}
                </Text>
                <Ionicons name="chevron-forward" size={17} color={c.textTertiary} />
              </Pressable>
              {rules.tags.length > 1 && (
                <View style={[styles.hairline, { borderColor: c.recordLine }]}>
                  <MatchMode
                    label={t('history.categoryTagMode')}
                    choices={[t('history.allCategoryTags'), t('history.anyCategoryTag')]}
                    second={rules.anyTag}
                    change={(anyTag) => update({ anyTag })}
                  />
                </View>
              )}
            </View>
          </View>
          {hasTypes && hasTags && (
            <View>
              <View style={group}>
                <MatchMode
                  label={t('history.categoryJoin')}
                  choices={[t('history.ruleAnd'), t('history.ruleOr')]}
                  second={rules.either}
                  change={(either) => update({ either })}
                />
              </View>
              <Text style={[styles.explanation, { color: c.recordSecondary }]}>
                {t(rules.either ? 'history.matchEitherGroup' : 'history.matchBothGroups')}
              </Text>
            </View>
          )}
        </View>
      </ScrollView>
      <TagEditor
        visible={editingTags}
        onClose={() => setEditingTags(false)}
        tags={tags}
        selected={rules.tags}
        setSelected={setTags}
        filter
      />
    </>
  );
}
const styles = StyleSheet.create({
  fill: { flex: 1 },
  listContent: { paddingHorizontal: 16 },
  list: { borderRadius: 16 },
  content: { paddingHorizontal: 18, paddingTop: 22, paddingBottom: 40 },
  sections: { gap: 22 },
  sectionTitle: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 8,
    rowGap: 4,
    marginBottom: 8,
    paddingHorizontal: 8,
  },
  heading: { fontSize: 15, fontWeight: '600' },
  caption: { fontSize: 13, flexShrink: 1 },
  nameInput: { paddingHorizontal: 16, minHeight: 52, borderRadius: 16, fontSize: 17 },
  allTypes: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  typeRow: { flexDirection: 'row', alignItems: 'center', paddingStart: 15, gap: 13 },
  typeLabel: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 52,
    gap: 12,
    paddingEnd: 16,
    paddingVertical: 9,
  },
  hairline: { borderTopWidth: StyleSheet.hairlineWidth },
  fieldText: { fontSize: 17, flexShrink: 1 },
  tagRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    minHeight: 54,
    paddingVertical: 12,
  },
  tagText: { fontSize: 17, flex: 1 },
  modeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
    minHeight: 56,
  },
  segment: { flexDirection: 'row', borderRadius: 10, padding: 3, minWidth: 148, maxWidth: '100%' },
  mode: {
    flexGrow: 1,
    flexShrink: 1,
    minHeight: 32,
    paddingHorizontal: 14,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeLabel: { fontSize: 14, textAlign: 'center' },
  emphasis: { fontWeight: '600' },
  explanation: { fontSize: 13, lineHeight: 19, paddingHorizontal: 10, marginTop: 8 },
  save: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 6 },
  saveText: { fontSize: 16, fontWeight: '600' },
  add: {
    minHeight: 54,
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    paddingHorizontal: 28,
  },
  warning: {
    paddingHorizontal: 16,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  card: { borderRadius: 16, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  firstRow: { borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  lastRow: { borderBottomLeftRadius: 16, borderBottomRightRadius: 16, borderBottomWidth: 0 },
  raised: { zIndex: 1, borderRadius: 13, borderBottomWidth: 0 },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  option: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 },
  label: { fontSize: 16, flexShrink: 1 },
  hint: { padding: 12 },
});

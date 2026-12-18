import { useEffect, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  Platform,
  type LayoutRectangle,
  type ViewInstance,
} from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import { groupFilterTags, placePinnedTag } from './historyBrowse';
import { TagButton } from './MetadataEditor';

const storageKey = '@syncclipboard:history:pinned_tags';
type Point = { x: number; y: number };
type Drag = Point & { name: string; before?: string | null; unpin: boolean };
type Zone = 'pinned' | 'rest';
type Move = (name: string, before: string | null | undefined) => void;

function FilterChip({
  name,
  selected,
  active,
  marker,
  index,
  pinned,
  measure,
  toggle,
  move,
  drag,
  stop,
}: {
  name: string;
  selected: boolean;
  active: boolean;
  marker: boolean;
  index: number;
  pinned: string[];
  measure: () => void;
  toggle: () => void;
  move: Move;
  drag: (point: Point, done: boolean) => void;
  stop: () => void;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  const pan = usePanGesture({
    runOnJS: true,
    onBegin: measure,
    activateAfterLongPress: 350,
    maxPointers: 1,
    shouldCancelWhenOutside: false,
    onActivate: (event) => drag({ x: event.absoluteX, y: event.absoluteY }, false),
    onUpdate: (event) => drag({ x: event.absoluteX, y: event.absoluteY }, false),
    onDeactivate: (event) => {
      if (event.canceled) {
        stop();
      } else {
        drag({ x: event.absoluteX, y: event.absoluteY }, true);
      }
    },
  });
  const fixed = index >= 0;
  const actions = [{ name: 'pin', label: t(fixed ? 'history.unpinTag' : 'history.pinTag') }];
  if (index > 0) {
    actions.push({ name: 'earlier', label: t('history.moveTagEarlier') });
  }
  if (fixed && index < pinned.length - 1) {
    actions.push({ name: 'later', label: t('history.moveTagLater') });
  }
  return (
    <GestureDetector gesture={pan}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityActions={actions}
        onAccessibilityAction={({ nativeEvent: { actionName } }) => {
          if (actionName === 'pin') {
            move(name, fixed ? undefined : null);
          } else if (actionName === 'earlier') {
            move(name, pinned[index - 1]);
          } else if (actionName === 'later') {
            move(name, pinned[index + 2] ?? null);
          }
        }}
        onPress={toggle}
        style={[
          styles.chip,
          { backgroundColor: selected ? c.localActionFill : c.background },
          active && styles.faded,
        ]}
      >
        {marker && <View style={[styles.marker, { backgroundColor: c.recordAction }]} />}
        <Text style={{ color: selected ? c.localActionText : c.text }} numberOfLines={1}>
          {name}
        </Text>
      </Pressable>
    </GestureDetector>
  );
}

/** 固定区和普通区各自滚动，拖动浮标在共同父容器中绘制，不受滚动区裁剪。 */
export function TagFilter({
  tags,
  selected,
  toggle,
  untagged,
  toggleUntagged,
  clear,
}: {
  tags: readonly string[];
  selected: string[];
  toggle: (name: string) => void;
  untagged: boolean;
  toggleUntagged: () => void;
  clear: () => void;
}) {
  const { t } = useTranslation();
  const {
    theme: { colors: c },
  } = useTheme();
  const [search, setSearch] = useState('');
  const [order, setOrder] = useState<readonly string[]>([]);
  const [drag, setDrag] = useState<Drag>();
  const changed = useRef(false);
  const body = useRef<ViewInstance>(null);
  const origin = useRef<Point>({ x: 0, y: 0 });
  const measure = () =>
    body.current?.measureInWindow((x, y) => {
      origin.current = { x, y };
    });
  const rects = useRef(new Map<string, LayoutRectangle>());
  const zones = useRef<Partial<Record<Zone, LayoutRectangle>>>({});
  const offsets = useRef({ pinned: 0, rest: 0 });
  const { pinned, rest } = groupFilterTags(tags, selected, order, search);

  useEffect(() => {
    let mounted = true;
    void AsyncStorage.getItem(storageKey)
      .then((raw) => {
        if (!mounted || !raw || changed.current) {
          return;
        }
        const value: unknown = JSON.parse(raw);
        if (Array.isArray(value)) {
          setOrder([...new Set(value.filter((v): v is string => typeof v === 'string'))]);
        }
      })
      .catch((error) => console.warn('Read pinned tags', error));
    return () => {
      mounted = false;
    };
  }, []);

  const move: Move = (name, before) => {
    const next = placePinnedTag(order, name, before);
    changed.current = true;
    setOrder(next);
    void AsyncStorage.setItem(storageKey, JSON.stringify(next)).catch((error) =>
      console.warn('Save pinned tags', error)
    );
  };

  function track(name: string, zone: Zone, point: Point, done: boolean) {
    const target = zones.current.pinned,
      other = zones.current.rest;
    if (!target || !other) {
      setDrag(undefined);
      return;
    }
    const x = point.x - origin.current.x;
    const y = point.y - origin.current.y;
    const inWidth = x >= target.x && x <= target.x + target.width;
    const pin = inWidth && y >= target.y - 30 && y <= target.y + target.height;
    const unpin =
      inWidth && zone === 'pinned' && y > target.y + target.height && y <= other.y + other.height;
    let before: string | null | undefined;
    if (pin) {
      const line = y - target.y + offsets.current.pinned;
      before =
        pinned.find((tag) => {
          const box = rects.current.get(tag);
          if (!box) {
            return false;
          }
          if (line < box.y - 4) {
            return true;
          }
          return line <= box.y + box.height + 4 && x - target.x < box.x + box.width / 2;
        }) ?? null;
    }
    if (done) {
      setDrag(undefined);
      if (pin || unpin) {
        move(name, before);
      }
    } else {
      setDrag({ name, x, y, before, unpin });
    }
  }

  const list = (zone: Zone, names: string[]) => {
    const fixed = zone === 'pinned';
    const drop = fixed ? drag?.before !== undefined : drag?.unpin;
    return (
      <ScrollView
        style={[
          fixed ? styles.pinned : styles.list,
          { borderColor: drop ? c.recordAction : fixed ? c.divider : c.transparent },
        ]}
        contentContainerStyle={styles.wrap}
        keyboardShouldPersistTaps="handled"
        scrollEnabled={!drag}
        scrollEventThrottle={16}
        onScroll={(event) => {
          offsets.current[zone] = event.nativeEvent.contentOffset.y;
        }}
        onLayout={(event) => {
          zones.current[zone] = event.nativeEvent.layout;
        }}
      >
        {names.map((name) => (
          <View
            key={name}
            style={styles.cell}
            onLayout={(e) => rects.current.set(name, e.nativeEvent.layout)}
          >
            <FilterChip
              measure={measure}
              name={name}
              index={fixed ? pinned.indexOf(name) : -1}
              pinned={pinned}
              selected={selected.includes(name)}
              active={drag?.name === name}
              marker={drag?.before === name}
              toggle={() => toggle(name)}
              move={move}
              drag={(point, done) => track(name, zone, point, done)}
              stop={() => setDrag(undefined)}
            />
          </View>
        ))}
        {fixed && drag?.before === null && names.length > 0 && (
          <View style={[styles.end, { backgroundColor: c.recordAction }]} />
        )}
        {!names.length && (
          <Text style={[styles.hint, { color: drop ? c.recordAction : c.textSecondary }]}>
            {t(fixed ? 'history.pinTagHint' : 'history.noTags')}
          </Text>
        )}
      </ScrollView>
    );
  };
  return (
    <View style={styles.body} collapsable={false} ref={body}>
      {tags.length > 10 && (
        <TextInput
          style={[styles.input, { backgroundColor: c.background, color: c.text }]}
          value={search}
          onChangeText={setSearch}
          placeholderTextColor={c.textTertiary}
          placeholder={t('history.tagSearch')}
        />
      )}
      <View style={styles.row}>
        <Text style={[styles.title, { color: c.text }]}>{t('history.pinnedTags')}</Text>
        <Pressable accessibilityRole="button" onPress={clear} hitSlop={8}>
          <Text style={{ color: c.recordAction }}>{t('common.clearSearch')}</Text>
        </Pressable>
      </View>
      {list('pinned', pinned)}
      <View style={styles.row}>
        <Text style={[styles.title, { color: c.text }]}>{t('history.allTags')}</Text>
        <TagButton name={t('history.untagged')} active={untagged} press={toggleUntagged} />
      </View>
      {list('rest', rest)}
      {drag && (
        <View
          pointerEvents="none"
          style={[
            styles.chip,
            styles.ghost,
            {
              backgroundColor: c.localActionFill,
              top: drag.y - 50,
              left: Math.max(10, Math.min(drag.x - 34, (zones.current.rest?.width ?? 0) - 65)),
            },
          ]}
        >
          <Text numberOfLines={1} style={{ color: c.localActionText }}>
            {drag.name}
          </Text>
        </View>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  body: { flexShrink: 1, gap: 10, paddingHorizontal: 20, paddingTop: 6, paddingBottom: 8 },
  input: { height: 42, borderRadius: 12, paddingHorizontal: 12, fontSize: 16 },
  title: { fontSize: 15, fontWeight: '600' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 30,
  },
  pinned: { maxHeight: 156, minHeight: 56, flexGrow: 0, borderWidth: 1, borderRadius: 14 },
  list: { flexGrow: 0, borderWidth: 1, borderRadius: 14 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 9 },
  cell: { maxWidth: '100%' },
  chip: {
    maxWidth: '100%',
    minHeight: 38,
    paddingHorizontal: 14,
    borderRadius: Platform.OS === 'android' ? 9 : 20,
    justifyContent: 'center',
  },
  faded: { opacity: 0.35 },
  ghost: { position: 'absolute', maxWidth: '60%', elevation: 4 },
  hint: { alignSelf: 'center', flexGrow: 1, textAlign: 'center', paddingVertical: 9, fontSize: 14 },
  marker: { position: 'absolute', left: -6, width: 3, height: 28, borderRadius: 2 },
  end: { height: 32, width: 3, alignSelf: 'center', borderRadius: 2 },
});

import { useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  Platform,
  Pressable,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { MenuView } from '@react-native-menu/menu';
import { HugeiconsIcon } from '@hugeicons/react-native';
import PinIcon from '@hugeicons/core-free-icons/PinIcon';
import { Search, Slash, X } from 'react-native-feather';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import { groupFilterTags, placePinnedTag } from './historyBrowse';
import { BottomSheetOverlay, BottomSheetScrollView } from './BottomSheetOverlay';

const storageKey = '@syncclipboard:history:pinned_tags';
type Move = (name: string, action: 'pin' | 'unpin' | 'swap', neighbor?: string) => void;

function FilterChip({
  name,
  selected,
  toggle,
  pin,
  move,
  index = -1,
  pinned = [],
}: {
  name: string;
  selected: boolean;
  toggle: () => void;
  pin?: boolean;
  move?: Move;
  index?: number;
  pinned?: string[];
}) {
  const { theme } = useTheme();
  const c = theme.colors;
  const { t } = useTranslation();
  const color = selected ? c.localActionText : c.text;
  const menuOpened = useRef(false);
  const fixed = index >= 0;
  const actions = [
    { id: fixed ? 'unpin' : 'pin', title: t(fixed ? 'history.unpinTag' : 'history.pinTag') },
  ];
  if (index > 0) {
    actions.push({ id: 'earlier', title: t('history.moveTagEarlier') });
  }
  if (fixed && index < pinned.length - 1) {
    actions.push({ id: 'later', title: t('history.moveTagLater') });
  }
  const perform = (action: string) => {
    if (action === 'pin') {
      move?.(name, 'pin');
    } else if (action === 'unpin') {
      move?.(name, 'unpin');
    } else if (action === 'earlier') {
      move?.(name, 'swap', pinned[index - 1]);
    } else if (action === 'later') {
      move?.(name, 'swap', pinned[index + 1]);
    }
  };
  const chip = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityState={{ selected }}
      accessibilityHint={move ? t('history.tagHint') : undefined}
      accessibilityActions={move && actions.map(({ id, title }) => ({ name: id, label: title }))}
      onAccessibilityAction={({ nativeEvent }) => perform(nativeEvent.actionName)}
      onPress={() => {
        if (!menuOpened.current) {
          toggle();
        }
      }}
      style={[styles.chip, { backgroundColor: selected ? c.localActionFill : c.background }]}
    >
      {!move && <Slash width={15} height={15} color={color} />}
      {pin && <HugeiconsIcon icon={PinIcon} size={15} color={color} />}
      <Text style={[styles.label, { color }]} numberOfLines={1}>
        {name}
      </Text>
    </Pressable>
  );
  if (!move) {
    return chip;
  }
  return (
    <MenuView
      style={styles.cell}
      shouldOpenOnLongPress
      preferredMenuElementOrder="fixed"
      themeVariant={theme.isDark ? 'dark' : 'light'}
      actions={actions}
      onOpenMenu={() => {
        menuOpened.current = true;
      }}
      onCloseMenu={() => {
        menuOpened.current = false;
      }}
      onPressAction={({ nativeEvent }) => perform(nativeEvent.event)}
    >
      {chip}
    </MenuView>
  );
}

/** 标签筛选即时生效。搜索时保持输入框位置，只有上方的标签列表滚动。 */
export function TagFilter({
  tags,
  selected,
  toggle,
  untagged,
  toggleUntagged,
  clear,
  count,
  close,
}: {
  tags: readonly string[];
  selected: string[];
  toggle: (name: string) => void;
  untagged: boolean;
  toggleUntagged: () => void;
  clear: () => void;
  count: number;
  close: () => void;
}) {
  const { t } = useTranslation();
  const {
    theme: { colors: c },
  } = useTheme();
  const [search, setSearch] = useState('');
  const list = useRef<ScrollViewInstance>(null);
  const updateSearch = (value: string) => {
    setSearch(value);
    list.current?.scrollTo({ y: 0, animated: false });
  };
  const [order, setOrder] = useState<readonly string[]>([]);
  const [visible, setVisible] = useState(true);
  const [keyboard, setKeyboard] = useState(false);
  const changed = useRef(false);
  const { pinned, rest } = groupFilterTags(tags, selected, order, search);
  const searching = !!search.trim();
  const grouped = !searching && pinned.length > 0;
  const hasSelection = untagged || selected.length > 0;
  const matches = t('history.matches', { count });

  useEffect(() => {
    const show = () => setKeyboard(true);
    const willShow = Keyboard.addListener('keyboardWillShow', show);
    const didShow = Keyboard.addListener('keyboardDidShow', show);
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboard(false));
    return () => {
      willShow.remove();
      didShow.remove();
      hide.remove();
    };
  }, []);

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

  const move: Move = (name, action, neighbor) => {
    let next: readonly string[];
    if (action === 'swap') {
      // 只交换相邻匹配项，搜索隐藏的标签和暂时没有记录的标签保留原位。
      if (neighbor === undefined) {
        return;
      }
      next = order.map((tag) => {
        if (tag === name) {
          return neighbor;
        }
        return tag === neighbor ? name : tag;
      });
    } else {
      next = placePinnedTag(order, name, action === 'pin' ? null : undefined);
    }
    changed.current = true;
    setOrder(next);
    void AsyncStorage.setItem(storageKey, JSON.stringify(next)).catch((error) =>
      console.warn('Save pinned tags', error)
    );
  };

  const chip = (name: string, index: number) => (
    <FilterChip
      key={name}
      name={name}
      index={index}
      pinned={pinned}
      pin={searching && index >= 0}
      selected={selected.includes(name)}
      toggle={() => toggle(name)}
      move={move}
    />
  );
  const clearButton = (
    <Pressable
      accessibilityRole="button"
      disabled={!hasSelection}
      onPress={clear}
      style={styles.clear}
    >
      <Text style={{ color: hasSelection ? c.recordAction : c.textDisabled }}>
        {t('history.clearFilters')}
      </Text>
    </Pressable>
  );
  const dismiss = () => {
    Keyboard.dismiss();
    setVisible(false);
  };
  const showSearch = tags.length > 10 || !!search || keyboard;
  const noResults = searching && !pinned.length && !rest.length;
  return (
    <BottomSheetOverlay
      keyboardAware
      bottomPadding={keyboard ? 10 : undefined}
      visible={visible}
      onRequestClose={dismiss}
      onDismiss={close}
      onReplaced={close}
      title={keyboard ? matches : t('history.tagFilter')}
      headerActions={keyboard ? clearButton : undefined}
    >
      <BottomSheetScrollView
        ref={list}
        keyboardShouldPersistTaps="handled"
        alwaysBounceVertical={false}
        style={styles.list}
        contentContainerStyle={styles.content}
      >
        {grouped && (
          <>
            <View style={styles.heading}>
              <HugeiconsIcon icon={PinIcon} size={15} color={c.recordSecondary} />
              <Text style={[styles.title, { color: c.recordSecondary }]}>
                {t('history.pinnedTags')}
              </Text>
            </View>
            <View style={styles.wrap}>{pinned.map(chip)}</View>
            <Text style={[styles.title, styles.other, { color: c.recordSecondary }]}>
              {t('history.otherTags')}
            </Text>
          </>
        )}
        <View style={styles.wrap}>
          {!searching && (
            <FilterChip name={t('history.untagged')} selected={untagged} toggle={toggleUntagged} />
          )}
          {searching && pinned.map(chip)}
          {rest.map((name) => chip(name, -1))}
          {noResults && (
            <Text style={[styles.hint, { color: c.recordSecondary }]}>
              {t('history.noMatchingTags')}
            </Text>
          )}
        </View>
      </BottomSheetScrollView>
      {showSearch && (
        <View style={[styles.search, { backgroundColor: c.background }]}>
          <Search width={18} height={18} color={c.recordSecondary} />
          <TextInput
            style={[styles.input, { color: c.text }]}
            value={search}
            onChangeText={updateSearch}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            accessibilityLabel={t('history.tagSearch')}
            placeholderTextColor={c.textTertiary}
            placeholder={t('history.tagSearch')}
          />
          {!!search && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('common.clearSearch')}
              onPress={() => updateSearch('')}
              hitSlop={8}
            >
              <X width={18} height={18} color={c.recordSecondary} />
            </Pressable>
          )}
        </View>
      )}
      {!keyboard && (
        <>
          <View style={styles.summary}>
            <Text
              accessibilityLiveRegion="polite"
              style={[styles.count, { color: c.recordSecondary }]}
            >
              {matches}
            </Text>
            {clearButton}
          </View>
          <Pressable
            accessibilityRole="button"
            style={[styles.apply, { backgroundColor: c.localActionFill }]}
            onPress={dismiss}
          >
            <Text style={[styles.button, { color: c.localActionText }]}>{t('history.filter')}</Text>
          </Pressable>
        </>
      )}
    </BottomSheetOverlay>
  );
}

const styles = StyleSheet.create({
  list: { flexGrow: 0 },
  content: { paddingHorizontal: 20, paddingTop: 6, paddingBottom: 16, gap: 10 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  title: { fontSize: 13, fontWeight: '600' },
  other: { marginTop: 6 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },
  cell: { maxWidth: '100%' },
  chip: {
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: Platform.OS === 'android' ? 9 : 20,
  },
  label: { fontSize: 15, flexShrink: 1 },
  hint: { flexGrow: 1, textAlign: 'center', paddingVertical: 12 },
  search: {
    marginHorizontal: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 13,
    paddingHorizontal: 12,
  },
  input: { flex: 1, minHeight: 42, fontSize: 16, paddingHorizontal: 0 },
  summary: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginHorizontal: 20,
    minHeight: 48,
  },
  count: { flexShrink: 1, fontVariant: ['tabular-nums'] },
  clear: { minHeight: 44, justifyContent: 'center' },
  apply: {
    marginHorizontal: 20,
    minHeight: 46,
    borderRadius: Platform.OS === 'android' ? 10 : 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 9,
  },
  button: { fontSize: 16, fontWeight: '600' },
});

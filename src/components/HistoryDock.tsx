import React, { useMemo, useRef } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  type TextInputInstance,
  View,
  StyleSheet,
  type ViewInstance,
} from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { MenuView } from '@react-native-menu/menu';
import { GlassPanel, type GlassTarget } from './GlassChrome';
import {
  Star,
  Search,
  Tag,
  Trash2,
  CheckSquare,
  X,
  Square,
  List,
  Grid,
} from 'react-native-feather';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import type { Route } from 'react-native-tab-view';
import { TopRightMenu, type MenuItemConfig } from './TopRightMenu';
import { isImageCategory } from './HistoryCategories';
import { scopes, type BrowseFilter } from './historyBrowse';

interface Props {
  target?: GlassTarget;
  routes: (Route & { menuTitle?: string })[];
  index: number;
  counts: number[];
  select: (i: number) => void;
  filter: BrowseFilter;
  patch: (next: Partial<BrowseFilter>) => void;
  search: boolean;
  toggleSearch: (value: boolean) => void;
  closeSearch: () => void;
  menu: MenuItemConfig[];
  menuRef: React.RefObject<ViewInstance | null>;
  popup: (open: boolean) => void;
  tags: () => void;
  more: () => void;
  enterSelection: () => void;
  imageLayout: { grid: boolean; toggle: () => void };
  batch?: {
    count: number;
    hidden: number;
    all: boolean;
    starred: boolean;
    selectAll: () => void;
    unselectHidden: () => void;
    star: () => void;
    tags: () => void;
    remove: () => void;
    exit: () => void;
  };
}
const toolFadeIn = FadeIn.duration(160);

export function HistoryDock({
  target,
  routes,
  index,
  counts,
  select,
  filter,
  patch,
  search,
  toggleSearch,
  closeSearch,
  menu,
  menuRef,
  popup,
  tags,
  more,
  enterSelection,
  imageLayout,
  batch,
}: Props) {
  const {
    theme: { colors: c, isDark },
  } = useTheme();
  const { t } = useTranslation();
  const input = useRef<TextInputInstance>(null);
  const isImage = isImageCategory(routes[index].key);
  const dockMenu = useMemo(() => [...menu].reverse(), [menu]);
  const native = {
    themeVariant: isDark ? ('dark' as const) : ('light' as const),
    isAnchoredToRight: false,
    preferredMenuElementOrder: 'fixed' as const,
    onOpenMenu: () => popup(true),
    onCloseMenu: () => popup(false),
  };
  const tool = (
    label: string,
    Icon: typeof Star,
    press: () => void,
    active = false,
    disabled = false,
    hold?: () => void
  ) => {
    const activeColor = Icon === Star ? c.recordFavorite : c.recordAction;
    const color = disabled
      ? c.textDisabled
      : Icon === Trash2
        ? c.error
        : active
          ? activeColor
          : c.recordInk;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={hold ? t('history.tagHint') : undefined}
        accessibilityState={{ selected: active, disabled }}
        disabled={disabled}
        style={({ pressed }) => [styles.tool, pressed && styles.pressed]}
        onPress={press}
        onLongPress={hold}
      >
        <Icon
          width={21}
          height={21}
          stroke={color}
          fill={active && Icon === Star ? color : 'none'}
        />
      </Pressable>
    );
  };
  const summary = filter.tags.map((tag) => ({
    key: 'tag:' + tag,
    label: tag,
    remove: () => patch({ tags: filter.tags.filter((name) => name !== tag) }),
  }));
  if (filter.untagged) {
    summary.push({
      key: 'untagged',
      label: t('history.untagged'),
      remove: () => patch({ untagged: false }),
    });
  }
  return (
    <View style={styles.dock} pointerEvents="box-none">
      {summary.length > 0 && (
        <View style={[styles.filters, { backgroundColor: c.background }]}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="always"
            style={styles.flex}
            contentContainerStyle={styles.tokens}
          >
            {summary.map(({ key, label, remove }, i) => (
              <React.Fragment key={key}>
                {i > 0 && <Text style={{ color: c.recordSecondary }}>·</Text>}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('history.removeFilter', { label })}
                  onPress={remove}
                  style={styles.condition}
                >
                  <Text numberOfLines={1} style={{ color: c.recordAction }}>
                    {label}
                  </Text>
                </Pressable>
              </React.Fragment>
            ))}
          </ScrollView>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('history.clearFilters')}
            style={styles.clear}
            onPress={() => patch({ tags: [], untagged: false })}
          >
            <X stroke={c.recordAction} width={17} height={17} />
          </Pressable>
        </View>
      )}
      {batch && batch.hidden > 0 && (
        <Pressable
          onPress={batch.unselectHidden}
          style={[styles.note, { backgroundColor: c.background }]}
        >
          <Text style={[styles.flex, { color: c.text }]}>
            {t('history.hidden', { count: batch.hidden })}
          </Text>
          <X stroke={c.recordAction} width={17} />
        </Pressable>
      )}
      {batch && (
        <GlassPanel target={target}>
          <Text style={[styles.badge, { color: c.recordAction }]}>{batch.count}</Text>
          {tool(
            t('common.selectAll'),
            batch.all ? CheckSquare : Square,
            batch.selectAll,
            batch.all,
            !counts[index]
          )}
          {tool(t('history.editTags'), Tag, batch.tags, false, !batch.count)}
          {tool(t('history.starAction'), Star, batch.star, batch.starred, !batch.count)}
          {tool(t('common.delete'), Trash2, batch.remove, false, !batch.count)}
          {tool(t('common.cancel'), X, batch.exit)}
        </GlassPanel>
      )}
      <GlassPanel target={target}>
        <MenuView
          {...native}
          style={styles.tool}
          actions={routes.map((route, i) => ({
            id: route.key,
            title: (route.menuTitle ?? route.title) + '  ·  ' + counts[i],
            state: index === i ? 'on' : 'off',
          }))}
          onPressAction={({ nativeEvent }) => {
            const next = routes.findIndex((route) => route.key === nativeEvent.event);
            if (next >= 0 && next !== index) {
              select(next);
            }
          }}
          {...({
            accessible: true,
            accessibilityRole: 'button',
            accessibilityLabel: routes[index].menuTitle ?? routes[index].title,
          } as const)}
        >
          <View pointerEvents="none" style={[styles.category, { backgroundColor: c.recordLens }]}>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
              style={[styles.label, styles.categoryLabel, { color: c.recordCategoryText }]}
            >
              {routes[index].title}
            </Text>
          </View>
        </MenuView>
        {tool(
          t('history.tabStarred'),
          Star,
          () => patch({ starred: !filter.starred }),
          filter.starred
        )}
        {tool(t('history.tags'), Tag, tags, filter.tags.length > 0 || filter.untagged, false, more)}
        {tool(
          t('history.searchPlaceholder'),
          Search,
          () => {
            if (search) {
              input.current?.focus();
            } else {
              toggleSearch(true);
            }
          },
          search
        )}
        <Animated.View
          key={isImage ? 'layout' : 'selection'}
          entering={toolFadeIn}
          style={styles.layoutSlot}
        >
          {isImage
            ? tool(
                t(imageLayout.grid ? 'history.list' : 'history.grid'),
                imageLayout.grid ? List : Grid,
                imageLayout.toggle
              )
            : tool(t('history.select'), CheckSquare, batch?.exit ?? enterSelection, !!batch)}
        </Animated.View>
        <View ref={menuRef} collapsable={false} style={styles.tool}>
          <TopRightMenu
            items={dockMenu}
            keepIconMounted={Platform.OS === 'android'}
            horizontalHitSlop={0}
            onVisibilityChange={popup}
          />
        </View>
      </GlassPanel>
      {search && (
        <GlassPanel target={target}>
          <MenuView
            {...native}
            style={styles.scope}
            actions={scopes.map((scope) => ({
              id: scope,
              title: t(`history.${scope}`),
              state: scope === filter.scope ? 'on' : 'off',
            }))}
            onPressAction={({ nativeEvent }) => {
              const scope = scopes.find((value) => value === nativeEvent.event);
              if (scope) {
                patch({ scope });
              }
            }}
            {...({
              accessible: true,
              accessibilityRole: 'button',
              accessibilityLabel: t(`history.${filter.scope}`),
            } as const)}
          >
            <Text pointerEvents="none" style={[styles.label, { color: c.recordAction }]}>
              {t(`history.${filter.scope}`)}
            </Text>
          </MenuView>
          <View style={[styles.divider, { backgroundColor: c.border }]} />
          <TextInput
            ref={input}
            autoFocus
            style={[styles.field, { color: c.text }]}
            placeholderTextColor={c.textTertiary}
            placeholder={t('history.searchPlaceholder')}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            value={filter.query}
            onChangeText={(query) => patch({ query })}
          />
          <Pressable
            accessibilityLabel={t('common.close')}
            accessibilityRole="button"
            style={styles.scope}
            onPress={closeSearch}
          >
            <X stroke={c.textSecondary} width={20} />
          </Pressable>
        </GlassPanel>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  dock: {
    paddingHorizontal: 16,
    paddingVertical: 7,
    gap: 7,
    width: '100%',
    maxWidth: 660,
    alignSelf: 'center',
  },
  layoutSlot: { flex: 1, height: 48 },
  tool: { flex: 1, height: 48, alignItems: 'center', justifyContent: 'center' },
  categoryLabel: { flexShrink: 1, maxWidth: '100%' },
  category: {
    flexDirection: 'row',
    gap: 3,
    height: Platform.OS === 'android' ? 32 : 36,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    paddingHorizontal: 5,
  },
  scope: {
    minWidth: 49,
    paddingHorizontal: 9,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  field: { flex: 1, fontSize: 16, paddingHorizontal: 10, height: 46 },
  divider: { width: StyleSheet.hairlineWidth, height: 20 },
  label: { fontSize: 14, fontWeight: '600' },
  pressed: { opacity: 0.55 },
  badge: { minWidth: 36, textAlign: 'center', fontWeight: '600' },
  flex: { flex: 1 },
  filters: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 20,
    paddingLeft: 10,
    overflow: 'hidden',
  },
  tokens: { alignItems: 'center', gap: 3 },
  condition: { minHeight: 38, paddingHorizontal: 5, justifyContent: 'center' },
  clear: { width: 44, height: 38, alignItems: 'center', justifyContent: 'center' },
  note: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 36,
    paddingHorizontal: 15,
    borderRadius: 20,
  },
});

import React, { useRef } from 'react';
import {
  ActivityIndicator,
  Pressable,
  Text,
  TextInput,
  type TextInputInstance,
  View,
  StyleSheet,
  type ViewInstance,
} from 'react-native';
import { MenuView } from '@react-native-menu/menu';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { Star, Search, Tag, Trash2, CheckSquare, X, Square } from 'react-native-feather';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import type { Route } from 'react-native-tab-view';
import { TopRightMenu, type MenuItemConfig } from './TopRightMenu';
import { scopes, type BrowseFilter } from './historyBrowse';

interface Props {
  syncing: boolean;
  routes: Route[];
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
export function HistoryDock({
  syncing,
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
  batch,
}: Props) {
  const {
    theme: { colors: c, isDark },
  } = useTheme();
  const { t } = useTranslation();
  const input = useRef<TextInputInstance>(null);
  const native = {
    themeVariant: isDark ? ('dark' as const) : ('light' as const),
    isAnchoredToRight: false,
    preferredMenuElementOrder: 'fixed' as const,
    onOpenMenu: () => popup(true),
    onCloseMenu: () => popup(false),
  };
  const glass = [
    styles.bar,
    !isLiquidGlassAvailable() && {
      backgroundColor: c.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
  ];
  const tool = (
    label: string,
    Icon: typeof Star,
    press: () => void,
    active = false,
    disabled = false,
    hold?: () => void
  ) => {
    const color = disabled
      ? c.textDisabled
      : Icon === Trash2
        ? c.error
        : active
          ? c.primary
          : c.textSecondary;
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
  const summary = [
    ...filter.tags,
    filter.untagged ? t('history.untagged') : '',
    filter.days ? t('history.days', { count: filter.days }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <View style={styles.dock} pointerEvents="box-none">
      {!!summary && (
        <Pressable
          onPress={() => patch({ tags: [], untagged: false, days: 0 })}
          style={[styles.note, { backgroundColor: c.background }]}
        >
          <Text style={[styles.flex, { color: c.primary }]} numberOfLines={1}>
            {summary}
          </Text>
          <X stroke={c.primary} width={17} />
        </Pressable>
      )}
      {batch && batch.hidden > 0 && (
        <Pressable
          onPress={batch.unselectHidden}
          style={[styles.note, { backgroundColor: c.background }]}
        >
          <Text style={[styles.flex, { color: c.text }]}>
            {t('history.hidden', { count: batch.hidden })}
          </Text>
          <X stroke={c.primary} width={17} />
        </Pressable>
      )}
      {batch && (
        <GlassView glassEffectStyle="regular" style={glass}>
          <Text style={[styles.badge, { color: c.primary }]}>{batch.count}</Text>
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
        </GlassView>
      )}
      <GlassView glassEffectStyle="regular" style={glass}>
        <MenuView
          {...native}
          style={styles.tool}
          actions={routes.map((route, i) => ({
            id: route.key,
            title: route.title + '  ·  ' + counts[i],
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
            accessibilityLabel: routes[index].title,
          } as const)}
        >
          <View
            pointerEvents="none"
            style={[styles.category, { backgroundColor: c.primary + '18' }]}
          >
            {syncing && <ActivityIndicator color={c.primary} size="small" />}
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={[styles.label, { color: c.primary }]}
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
        <View ref={menuRef} collapsable={false} style={styles.tool}>
          <TopRightMenu items={menu} horizontalHitSlop={0} onVisibilityChange={popup} />
        </View>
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
      </GlassView>
      {search && (
        <GlassView glassEffectStyle="regular" style={glass}>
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
            <Text pointerEvents="none" style={[styles.label, { color: c.primary }]}>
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
        </GlassView>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  dock: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    gap: 7,
    width: '100%',
    maxWidth: 660,
    alignSelf: 'center',
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 28,
    paddingHorizontal: 5,
    minHeight: 54,
    overflow: 'hidden',
  },
  tool: { flex: 1, height: 48, alignItems: 'center', justifyContent: 'center' },
  category: {
    flexDirection: 'row',
    gap: 3,
    height: 41,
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
  label: { fontSize: 15, fontWeight: '600' },
  pressed: { opacity: 0.55 },
  badge: { minWidth: 36, textAlign: 'center', fontWeight: '600' },
  flex: { flex: 1 },
  note: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 36,
    paddingHorizontal: 15,
    borderRadius: 20,
  },
});

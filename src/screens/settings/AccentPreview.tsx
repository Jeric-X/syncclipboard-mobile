import { useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Clock, ChevronRight } from 'react-native-feather';
import { EditIcon } from '@/components/EditIcon';
import { useTranslation } from 'react-i18next';
import { ClipboardTypeBadge } from '@/components/ClipboardBadge';
import { StarIcon } from '@/components/StarIcon';
import { useTheme } from '@/hooks/useTheme';
import { createTheme } from '@/theme';
import { outlineButtonStyle } from '@/theme/colors';
import type { Accent, AccentRole, AccentMode, AccentOverrides } from '@/theme/accent';

export type AccentTarget = { mode: AccentMode; role: AccentRole; label: string; value: string };

/** 明暗模式仅切换样例，色值由应用的主题生成函数提供。 */
export function AccentPreview({
  accent,
  overrides,
  onEdit,
}: {
  accent: Accent;
  overrides: AccentOverrides;
  onEdit: (target: AccentTarget) => void;
}) {
  const { t } = useTranslation();
  const { theme } = useTheme();
  const [mode, setMode] = useState<AccentMode>(theme.isDark ? 'dark' : 'light');
  const c = createTheme('auto', mode, accent, overrides).colors;
  const ui = theme.colors;

  const open = (role: AccentRole, label: string) => onEdit({ mode, role, label, value: c[role] });
  const code = (role: AccentRole, label?: string) => {
    const customized = !!overrides[mode]?.[role];
    const Trail = customized ? EditIcon : ChevronRight;
    return (
      <View style={styles.value}>
        {label && <Text style={[styles.caption, { color: c.recordSecondary }]}>{label}</Text>}
        <View style={[styles.dot, { backgroundColor: c[role], borderColor: c.border }]} />
        <Text style={[styles.hex, { color: c.recordInk }]}>{c[role].toUpperCase()}</Text>
        <Trail width={15} height={15} color={c.recordSecondary} />
      </View>
    );
  };
  const row = (label: string, role: AccentRole, icon: ReactNode) => (
    <Pressable
      key={role}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityValue={{ text: c[role] }}
      onPress={() => open(role, label)}
      style={[styles.row, { borderBottomColor: c.divider }]}
    >
      <View style={styles.icon}>{icon}</View>
      <Text style={[styles.name, { color: c.recordInk }]}>{label}</Text>
      {code(role)}
    </Pressable>
  );
  const pair = (label: string, fill: AccentRole, ink: AccentRole, compact = false) => {
    const buttonStyle =
      fill === 'outlineActionFill' ? outlineButtonStyle(c) : { backgroundColor: c[fill] };
    const background = t('settings.accentPreview.background');
    const text = t('settings.accentPreview.label');
    const part = (role: AccentRole, name: string) => {
      const title = label + ' · ' + name;
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityValue={{ text: c[role] }}
          style={styles.part}
          onPress={() => open(role, title)}
        >
          {code(role, name)}
        </Pressable>
      );
    };
    return (
      <View style={[styles.row, styles.pair, { borderBottomColor: c.divider }]}>
        <Pressable
          accessible={false}
          onPress={() => open(fill, label + ' · ' + background)}
          style={styles.example}
        >
          <View style={[styles.button, compact && styles.tag, buttonStyle]}>
            <Text style={[styles.sampleLabel, { color: c[ink] }]}>{label}</Text>
          </View>
        </Pressable>
        <View>
          {part(fill, background)}
          {part(ink, text)}
        </View>
      </View>
    );
  };
  const themeColors = [
    [t('settings.accentPreview.themeColor1'), t('settings.accentPreview.base'), c.primary],
    [
      t('settings.accentPreview.themeColor2'),
      t('settings.accentPreview.clipboard'),
      c.primaryMuted,
    ],
  ] as const;
  const types = [
    ['Text', t('common.typeText'), 'recordText'],
    ['Link', t('history.tabLink'), 'recordLink'],
    ['Image', t('common.typeImage'), 'recordImage'],
    ['File', t('common.typeFile'), 'recordFile'],
  ] as const;
  return (
    <>
      <View style={styles.heading}>
        <Text style={[styles.title, { color: ui.text }]}>
          {t('settings.accentPreview.preview')}
        </Text>
        <View
          style={[styles.modes, { backgroundColor: ui.divider }]}
          accessibilityRole="radiogroup"
        >
          {(['light', 'dark'] as const).map((option) => {
            const selected = option === mode;
            return (
              <Pressable
                key={option}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                hitSlop={{ top: 6, bottom: 6 }}
                onPress={() => setMode(option)}
                style={[styles.mode, selected && { backgroundColor: ui.surface }]}
              >
                <Text style={[styles.modeLabel, { color: selected ? ui.text : ui.textSecondary }]}>
                  {t(`settings.accentPreview.${option}`)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      <View style={[styles.card, { backgroundColor: c.surface }]}>
        {themeColors.map(([name, usage, value]) => (
          <View key={name} style={[styles.row, styles.readOnly, { borderBottomColor: c.divider }]}>
            <View style={[styles.swatch, { backgroundColor: value, borderColor: c.border }]} />
            <View style={styles.description}>
              <Text style={[styles.themeName, { color: c.recordInk }]}>{name}</Text>
              <Text style={[styles.caption, { color: c.recordSecondary }]}>{usage}</Text>
            </View>
            <Text style={[styles.hex, { color: c.recordInk }]}>{value.toUpperCase()}</Text>
          </View>
        ))}
      </View>
      <View style={[styles.card, styles.buttons, { backgroundColor: c.surface }]}>
        {pair(t('settings.accentPreview.buttonStyle1'), 'localActionFill', 'localActionText')}
        {pair(t('settings.accentPreview.buttonStyle2'), 'remoteActionFill', 'remoteActionText')}
        {pair(t('settings.accentPreview.buttonStyle3'), 'outlineActionFill', 'outlineActionText')}
        {row(
          t('settings.accentPreview.tab'),
          'tabBarActive',
          <Clock width={21} height={21} color={c.tabBarActive} />
        )}
        {row(
          t('history.tabStarred'),
          'recordFavorite',
          <StarIcon size={20} color={c.recordFavorite} />
        )}
        {row(
          t('settings.accentPreview.primary'),
          'controlAccent',
          <View style={[styles.switch, { backgroundColor: c.controlAccent }]}>
            <View style={[styles.thumb, { backgroundColor: c.surface }]} />
          </View>
        )}
        {pair(t('history.tags'), 'recordTagFill', 'recordTag', true)}
        {pair(t('settings.accentPreview.category'), 'recordLens', 'recordCategoryText', true)}
      </View>
      <Text style={[styles.subheading, { color: ui.textSecondary }]}>
        {t('settings.accentPreview.icons')}
      </Text>
      <View style={[styles.card, { backgroundColor: c.surface }]}>
        {types.map(([type, label, role]) =>
          row(label, role, <ClipboardTypeBadge type={type} compact tint={c[role]} />)
        )}
      </View>
    </>
  );
}
const styles = StyleSheet.create({
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 22,
    marginBottom: 10,
  },
  title: { fontSize: 17, fontWeight: '600' },
  modes: { flexDirection: 'row', borderRadius: 10, padding: 3 },
  mode: {
    borderRadius: 8,
    minWidth: 57,
    minHeight: 30,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 10,
  },
  modeLabel: { fontWeight: '500', fontSize: 14 },
  card: { borderRadius: 16, overflow: 'hidden', paddingHorizontal: 16 },
  subheading: { fontSize: 14, fontWeight: '500', marginTop: 22, marginBottom: 9, marginLeft: 4 },
  row: {
    minHeight: 54,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  readOnly: { minHeight: 44, paddingVertical: 8 },
  swatch: { width: 20, height: 20, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth },
  description: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: 8,
  },
  buttons: { marginTop: 16 },
  pair: { paddingVertical: 2 },
  part: { minHeight: 40, alignItems: 'flex-end', justifyContent: 'center' },
  example: { flex: 1, alignItems: 'flex-start' },
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 10,
  },
  tag: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 7 },
  sampleLabel: { fontSize: 14, fontWeight: '600' },
  value: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  caption: { fontSize: 12 },
  dot: { width: 14, height: 14, borderRadius: 4, borderWidth: StyleSheet.hairlineWidth },
  hex: { fontSize: 13, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  icon: { width: 32, alignItems: 'center' },
  name: { flex: 1, fontSize: 15 },
  themeName: { fontSize: 15, flexShrink: 1 },
  switch: {
    width: 32,
    height: 19,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'flex-end',
    paddingRight: 2,
  },
  thumb: { width: 15, height: 15, borderRadius: 8 },
});

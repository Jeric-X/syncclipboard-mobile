import { useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Clock } from 'react-native-feather';
import { useTranslation } from 'react-i18next';
import { ClipboardTypeBadge } from '@/components/ClipboardBadge';
import { StarIcon } from '@/components/StarIcon';
import { useTheme } from '@/hooks/useTheme';
import { createTheme } from '@/theme';
import type { CustomAccent } from '@/theme/accent';

/** 明暗模式仅切换样例，色值由应用的主题生成函数提供。 */
export function AccentPreview({ accent }: { accent: CustomAccent }) {
  const { t } = useTranslation();
  const { theme, autoOptimizeAccent } = useTheme();
  const [mode, setMode] = useState<'light' | 'dark'>(theme.isDark ? 'dark' : 'light');
  const c = createTheme('auto', mode, accent, autoOptimizeAccent).colors;
  const ui = theme.colors;

  const code = (value: string, label?: string) => (
    <View style={styles.value}>
      {label && <Text style={[styles.caption, { color: c.recordSecondary }]}>{label}</Text>}
      <View style={[styles.dot, { backgroundColor: value, borderColor: c.border }]} />
      <Text selectable style={[styles.hex, { color: c.recordInk }]}>
        {value.toUpperCase()}
      </Text>
    </View>
  );
  const row = (label: string, value: string, icon: ReactNode) => (
    <View style={[styles.row, { borderBottomColor: c.divider }]}>
      <View style={styles.icon}>{icon}</View>
      <Text style={[styles.name, { color: c.recordInk }]}>{label}</Text>
      {code(value)}
    </View>
  );
  const pair = (label: string, fill: string, ink: string, compact = false) => (
    <View style={[styles.row, styles.pair, { borderBottomColor: c.divider }]}>
      <View style={styles.example}>
        <View style={[styles.button, compact && styles.tag, { backgroundColor: fill }]}>
          <Text style={[styles.sampleLabel, { color: ink }]}>{label}</Text>
        </View>
      </View>
      <View style={styles.values}>
        {code(fill, t('settings.accentPreview.background'))}
        {code(ink, t('settings.accentPreview.label'))}
      </View>
    </View>
  );
  const types = [
    ['Text', t('common.typeText'), c.recordText],
    ['Link', t('history.tabLink'), c.recordLink],
    ['Image', t('common.typeImage'), c.recordImage],
    ['File', t('common.typeFile'), c.recordFile],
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
        {pair(t('settings.accentPreview.local'), c.localActionFill, c.localActionText)}
        {pair(t('settings.accentPreview.remote'), c.remoteActionFill, c.remoteActionText)}
        {row(
          t('settings.accentPreview.tab'),
          c.tabBarActive,
          <Clock width={21} height={21} color={c.tabBarActive} />
        )}
        {row(
          t('history.tabStarred'),
          c.recordAction,
          <StarIcon size={20} color={c.recordAction} />
        )}
        {row(
          t('settings.accentPreview.primary'),
          c.primary,
          <View style={[styles.switch, { backgroundColor: c.primary }]}>
            <View style={[styles.thumb, { backgroundColor: c.surface }]} />
          </View>
        )}
        {pair(t('history.tags'), c.recordTagFill, c.recordTag, true)}
        {pair(t('settings.accentPreview.category'), c.recordLens, c.recordAction, true)}
      </View>
      <Text style={[styles.subheading, { color: ui.textSecondary }]}>
        {t('settings.accentPreview.icons')}
      </Text>
      <View style={[styles.card, { backgroundColor: c.surface }]}>
        {types.map(([type, label, tint]) => (
          <View key={type}>
            {row(label, tint, <ClipboardTypeBadge type={type} compact tint={tint} />)}
          </View>
        ))}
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
  pair: { minHeight: 70 },
  example: { flex: 1, alignItems: 'flex-start' },
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    paddingHorizontal: 15,
    borderRadius: 10,
  },
  tag: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 7 },
  sampleLabel: { fontSize: 14, fontWeight: '600' },
  values: { gap: 5, alignItems: 'flex-end' },
  value: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  caption: { fontSize: 12 },
  dot: { width: 14, height: 14, borderRadius: 4, borderWidth: StyleSheet.hairlineWidth },
  hex: { fontSize: 13, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  icon: { width: 32, alignItems: 'center' },
  name: { flex: 1, fontSize: 15 },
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

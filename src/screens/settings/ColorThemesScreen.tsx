import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Check, Copy, Plus } from 'react-native-feather';
import { EditIcon } from '@/components/EditIcon';
import { useTranslation } from 'react-i18next';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { SettingsStackParamList } from '@/navigation/types';
import { useTheme } from '@/hooks/useTheme';
import { createTheme } from '@/theme';
import { builtins, templateName, type ColorTemplate } from '@/theme/colorTemplates';

type Props = NativeStackScreenProps<SettingsStackParamList, 'ColorThemes'>;

/** 选择直接应用；复制和编辑都在独立草稿中完成。 */
export function ColorThemesScreen({ navigation }: Props) {
  const { t } = useTranslation();
  const { theme, library, changeTemplate } = useTheme();
  const c = theme.colors;
  const select = async (id: string) => {
    if (!(await changeTemplate({ type: 'select', id }))) {
      Alert.alert(t('settings.templates.failed'));
    }
  };
  const group = (title: string, items: ColorTemplate[], editable: boolean) => (
    <>
      <Text style={[styles.heading, { color: c.textSecondary }]}>{title}</Text>
      <View style={[styles.card, { backgroundColor: c.surface }]}>
        {items.map((item, index) => {
          const selected = library.selected === item.id;
          const name = templateName(item, t);
          const colors = createTheme(
            'auto',
            theme.isDark ? 'dark' : 'light',
            item.base,
            item.overrides
          ).colors;
          const samples = [
            colors.localActionFill,
            colors.tabBarActive,
            colors.recordImage,
            colors.remoteActionFill,
          ];
          return (
            <View
              key={item.id}
              style={[styles.row, index > 0 && styles.divider, { borderColor: c.divider }]}
            >
              <Pressable
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                accessibilityLabel={name}
                onPress={() => void select(item.id)}
                style={styles.choice}
              >
                <View style={styles.preview}>
                  {samples.map((fill, i) => (
                    <View key={i} style={[styles.stripe, { backgroundColor: fill }]} />
                  ))}
                </View>
                <Text
                  numberOfLines={2}
                  style={[styles.name, { color: c.text }, selected && styles.selected]}
                >
                  {name}
                </Text>
                {selected && <Check color={c.text} width={19} height={19} strokeWidth={2.5} />}
              </Pressable>
              {editable && (
                <Pressable
                  style={styles.action}
                  accessibilityRole="button"
                  accessibilityLabel={t('settings.templates.editName', { name })}
                  onPress={() => navigation.navigate('CustomAccent', { kind: 'edit', id: item.id })}
                >
                  <EditIcon width={18} height={18} color={c.textSecondary} />
                </Pressable>
              )}
              <Pressable
                style={styles.action}
                accessibilityRole="button"
                accessibilityLabel={t('settings.templates.copy', { name })}
                onPress={() => navigation.navigate('CustomAccent', { kind: 'copy', id: item.id })}
              >
                <Copy width={18} height={18} color={c.textSecondary} />
              </Pressable>
            </View>
          );
        })}
      </View>
    </>
  );
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
      <Pressable
        accessibilityRole="button"
        style={[styles.add, { backgroundColor: c.surface }]}
        onPress={() => navigation.navigate('CustomAccent', { kind: 'new' })}
      >
        <Plus width={21} height={21} color={c.text} />
        <Text style={[styles.selected, styles.newLabel, { color: c.text }]}>
          {t('settings.templates.fromColor')}
        </Text>
      </Pressable>
      <Text style={[styles.hint, { color: c.textSecondary }]}>{t('settings.templates.hint')}</Text>
      {library.custom.length > 0 && group(t('settings.templates.mine'), library.custom, true)}
      {group(t('settings.templates.preset'), builtins, false)}
    </ScrollView>
  );
}
const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 32, maxWidth: 680, width: '100%', alignSelf: 'center' },
  add: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 15,
    paddingHorizontal: 16,
  },
  hint: { fontSize: 13, lineHeight: 19, marginHorizontal: 6, marginTop: 9 },
  newLabel: { fontSize: 16 },
  heading: { marginTop: 22, marginBottom: 8, marginHorizontal: 5, fontSize: 14, fontWeight: '600' },
  card: { borderRadius: 16, paddingLeft: 14, paddingRight: 4 },
  row: { flexDirection: 'row', alignItems: 'center' },
  divider: { borderTopWidth: StyleSheet.hairlineWidth },
  choice: {
    minHeight: 60,
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 9,
    paddingRight: 5,
  },
  preview: { width: 56, height: 30, borderRadius: 8, overflow: 'hidden', flexDirection: 'row' },
  stripe: { flex: 1 },
  name: { flex: 1, fontSize: 16 },
  selected: { fontWeight: '600' },
  action: { minWidth: 44, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
});

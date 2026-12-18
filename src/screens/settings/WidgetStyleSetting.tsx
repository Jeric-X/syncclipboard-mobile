import { SettingItem } from '@/components/settings';
import { useTheme } from '@/hooks/useTheme';
import { getWidgetAppearance, setWidgetStyle, type WidgetAppearance } from 'native-util';
import { Image, useImage } from 'expo-image';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, FlatList, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { CheckCircle, ChevronRight } from 'react-native-feather';
import { create } from 'zustand';

const styles = [
  'classic',
  'midnight',
  'mist',
  'blue',
  'keys',
  'lake',
  'orbit',
  'cats',
  'vinyl',
  'pixel',
  'porcelain',
  'airmail',
  'koi',
  'solar',
  'pocket',
  'jelly',
  'poster',
  'clouds',
] as const;

type WidgetStyle = (typeof styles)[number];

function getStyle(appearance: WidgetAppearance): WidgetStyle {
  return styles.find((id) => id === appearance.style) ?? 'classic';
}

interface PreviewProps {
  appearance: WidgetAppearance;
  id: WidgetStyle;
  singles?: boolean;
}

/** 与桌面共用图稿。前四行为常规尺寸，后四行为 Android 紧凑版，每种语言各两行。 */
function Preview({ appearance, id, singles = false }: PreviewProps) {
  const sizeOffset = Platform.OS === 'android' ? 4 : 0;
  const languageOffset = appearance.simplifiedChinese ? 0 : 2;
  const row = sizeOffset + languageOffset + Number(singles);
  const uri = `${appearance.artworkRoot}${id}.jpg`;
  // 选择器只解码缩略图，两个单按钮复用同一个原生图片对象。
  const preview = useImage(
    uri,
    singles ? { maxWidth: 490, maxHeight: 1837 } : { maxWidth: 280, maxHeight: 1050 }
  );
  const image = (right: boolean) => (
    <Image
      accessible={false}
      source={preview}
      contentFit="fill"
      style={[
        layout.image,
        singles && layout.singleImage,
        right ? layout.right : layout.left,
        { top: `${-row * 100}%` },
      ]}
    />
  );
  if (singles) {
    return (
      <View style={layout.singles}>
        <View style={layout.single}>{image(false)}</View>
        <View style={layout.single}>{image(true)}</View>
      </View>
    );
  }
  return <View style={layout.dual}>{image(false)}</View>;
}

// 两个页面共享写入状态，保存完成前返回或重新进入也能看到同一次选择。
const useSelection = create<{
  saved: WidgetStyle | null;
  pending: WidgetStyle | null;
}>(() => ({
  saved: null,
  pending: null,
}));

/** 外观设置中的小组件入口只展示已保存的样式。 */
export function WidgetStyleSetting({
  onPress,
  showBorder,
}: {
  onPress: () => void;
  showBorder?: boolean;
}) {
  const {
    theme: { colors },
  } = useTheme();
  const { t } = useTranslation();
  const [initial] = useState(() => getStyle(getWidgetAppearance()));
  const current = useSelection((state) => state.saved) ?? initial;

  return (
    <SettingItem
      label={t('settings.widgetStyle')}
      pressFeedback="highlight"
      onPress={onPress}
      showBorder={showBorder}
    >
      <Text numberOfLines={1} style={[layout.value, { color: colors.textSecondary }]}>
        {t(`settings.widgetStyles.${current}`)}
      </Text>
      <ChevronRight color={colors.textSecondary} width={18} height={18} />
    </SettingItem>
  );
}

/** 点选即更新预览并保存，出错时以原生端实际保存的样式为准。 */
export function WidgetStyleScreen() {
  const {
    theme: { colors },
  } = useTheme();
  const { t } = useTranslation();
  const [appearance] = useState(getWidgetAppearance);
  const { saved, pending } = useSelection();
  const current = pending ?? saved ?? getStyle(appearance);
  const name = (id: WidgetStyle) => t(`settings.widgetStyles.${id}`);

  const select = async (style: WidgetStyle) => {
    // 允许再次点选当前样式，重试之前未能完成的桌面刷新。
    if (useSelection.getState().pending) {
      return;
    }
    useSelection.setState({ pending: style });
    try {
      await setWidgetStyle(style);
      useSelection.setState({ saved: style, pending: null });
    } catch (error) {
      // 原生端可能已写入样式，随后通知桌面刷新时才出错。
      try {
        useSelection.setState({
          saved: getStyle(getWidgetAppearance()),
          pending: null,
        });
      } catch {
        useSelection.setState({ pending: null });
      }
      Alert.alert(t('common.setFailed'), error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <FlatList
      style={layout.list}
      contentInsetAdjustmentBehavior="automatic"
      data={styles}
      numColumns={2}
      initialNumToRender={4}
      windowSize={3}
      keyExtractor={(item) => item}
      extraData={current}
      contentContainerStyle={layout.content}
      columnWrapperStyle={layout.row}
      ListHeaderComponent={
        <View style={layout.header}>
          <Preview key={current} id={current} appearance={appearance} singles />
          <Text style={[layout.hint, { color: colors.textSecondary }]}>
            {t('settings.widgetStyleHint')}
          </Text>
        </View>
      }
      renderItem={({ item }) => {
        const selected = item === current;
        return (
          <Pressable
            disabled={pending !== null}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            accessibilityLabel={name(item)}
            onPress={() => void select(item)}
            style={[
              layout.card,
              {
                backgroundColor: colors.surface,
                borderColor: selected ? colors.primary : colors.divider,
              },
            ]}
          >
            <Preview id={item} appearance={appearance} />
            <View style={layout.caption}>
              <Text
                numberOfLines={1}
                style={[layout.title, { color: selected ? colors.primary : colors.text }]}
              >
                {name(item)}
              </Text>
              {selected && <CheckCircle width={16} height={16} color={colors.primary} />}
            </View>
          </Pressable>
        );
      }}
    />
  );
}

const layout = StyleSheet.create({
  value: { marginRight: 6, fontSize: 16, maxWidth: '48%' },
  list: { width: '100%', maxWidth: 620, alignSelf: 'center' },
  header: { alignItems: 'center', gap: 12 },
  hint: { fontSize: 13, textAlign: 'center', marginBottom: 6 },
  content: { padding: 16, paddingBottom: 20, gap: 12 },
  row: { gap: 12 },
  card: { flex: 1, borderWidth: 2, padding: 6, borderRadius: 18 },
  caption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingTop: 9,
    paddingBottom: 4,
  },
  title: { fontSize: 14, fontWeight: '500', flexShrink: 1 },
  dual: { width: '100%', aspectRatio: 350 / 164, borderRadius: 11, overflow: 'hidden' },
  singles: { width: 230, flexDirection: 'row', justifyContent: 'space-between' },
  single: { width: 108, height: 108, borderRadius: 20, overflow: 'hidden' },
  image: { position: 'absolute', width: '100%', height: '800%' },
  left: { left: 0 },
  right: { right: 0 },
  singleImage: { width: `${(350 / 164) * 100}%` },
});

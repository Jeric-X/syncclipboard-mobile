import { View, StyleSheet } from 'react-native';
import { Link2, Type } from 'react-native-feather';
import { useTheme } from '@/hooks/useTheme';
import type { ClipboardContent } from '@/types/clipboard';
import { isLink } from './historyBrowse';
import { ClipboardTypeIcon } from './ClipboardTypeIcon';

interface Props {
  item: Pick<ClipboardContent, 'type' | 'text'>;
  fileName?: string;
  compact?: boolean;
}

/** 首页与历史列表共用类型色和图标，文件继续按扩展名区分。 */
export function ClipboardBadge({ item, fileName, compact }: Props) {
  const { type } = item;
  const link = isLink(item);
  const {
    theme: { colors: c },
  } = useTheme();
  const file = type === 'File' || type === 'Group';
  const tint = link ? c.success : file ? c.secondaryDark : c.primary;
  const size = compact ? 18 : 20;
  const TextIcon = link ? Link2 : Type;
  return (
    <View style={[styles.tile, compact && styles.small, { backgroundColor: tint + '17' }]}>
      {type === 'Text' ? (
        <TextIcon stroke={tint} width={size} height={size} />
      ) : (
        <ClipboardTypeIcon type={type} fileName={fileName} size={size} color={tint} />
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  tile: { alignItems: 'center', justifyContent: 'center', width: 37, height: 37, borderRadius: 11 },
  small: { width: 32, height: 32, borderRadius: 10 },
});

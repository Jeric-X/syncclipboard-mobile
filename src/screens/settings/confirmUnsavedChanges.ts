import type { TFunction } from 'i18next';
import { Alert } from 'react-native';

/** 设置页退出编辑时统一提供放弃、保存和取消三个选项。 */
export function confirmUnsavedChanges(
  t: TFunction,
  message: string,
  discard: () => void,
  save: () => void
) {
  Alert.alert(t('common.unsavedChanges'), message, [
    { text: t('history.discardChanges'), style: 'destructive', onPress: discard },
    { text: t('common.save'), onPress: save },
    { text: t('common.cancel'), style: 'cancel' },
  ]);
}

import { Image, StatusBar, StyleSheet, useColorScheme, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { lightColors, darkColors } from '@/theme/colors';

const icon = require('../../assets/splash-icon.png');

/** 系统启动画面结束后，前台恢复沿用相同的图标和背景。 */
export function RuntimeRecoverySplash({ overlay = false }: { overlay?: boolean }) {
  const { t } = useTranslation();
  const dark = useColorScheme() === 'dark';
  const background = dark ? styles.dark : styles.light;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={t('common.loading')}
      accessibilityViewIsModal
      onStartShouldSetResponder={() => true}
      style={[StyleSheet.absoluteFill, styles.container, overlay ? styles.overlay : background]}
    >
      {!overlay && (
        <StatusBar
          barStyle={dark ? 'light-content' : 'dark-content'}
          backgroundColor={background.backgroundColor}
        />
      )}
      <Image source={icon} style={styles.icon} resizeMode="contain" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  overlay: { backgroundColor: lightColors.overlay },
  dark: { backgroundColor: darkColors.background },
  light: { backgroundColor: lightColors.white },
  icon: { width: 192, height: 192 },
});

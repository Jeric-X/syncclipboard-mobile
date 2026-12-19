import type { ComponentRef, PropsWithChildren, RefObject } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { BlurView } from 'expo-blur';
import { useTheme } from '@/hooks/useTheme';
export type GlassTarget = RefObject<ComponentRef<typeof View> | null>;
type PanelProps = PropsWithChildren<{ target?: GlassTarget; circular?: boolean }>;

/** Android 12 以上只采样内容层，所有控制栏共享同一个背景。 */
export function GlassPanel({ children, target, circular = false }: PanelProps) {
  const {
    theme: { colors: c, isDark },
  } = useTheme();
  if (Platform.OS !== 'android') {
    return (
      <GlassView
        glassEffectStyle="regular"
        style={[
          styles.row,
          circular ? styles.circle : styles.ios,
          {
            boxShadow: [
              {
                offsetX: 0,
                offsetY: 3,
                blurRadius: 16,
                spreadDistance: -3,
                color: isDark ? c.backdrop : c.borderSubtle,
              },
            ],
          },
          !isLiquidGlassAvailable() && {
            backgroundColor: c.recordGlass,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: c.border,
          },
        ]}
      >
        {children}
      </GlassView>
    );
  }
  const live = target && Number(Platform.Version) >= 31;
  const tint = isDark ? '#23252B66' : '#FFFFFFB3';
  const fallback = isDark ? '#23252BED' : '#FFFFFFED';
  const rim = isDark ? '#FFFFFF30' : '#FFFFFFE0';
  const shadow = isDark ? '#00000055' : '#0E1D361F';
  return (
    <View
      style={[
        styles.shadow,
        circular && styles.circleShadow,
        {
          boxShadow: [
            { offsetX: 0, offsetY: 4, blurRadius: 17, spreadDistance: -2, color: shadow },
            { offsetX: 0, offsetY: 1, blurRadius: 3, color: isDark ? '#0000003D' : '#1723450B' },
          ],
        },
      ]}
    >
      <View
        style={[
          styles.row,
          styles.glass,
          circular && styles.circle,
          {
            borderColor: rim,
            backgroundColor: live ? c.transparent : fallback,
          },
        ]}
      >
        {live && (
          <>
            <BlurView
              blurTarget={target}
              tint={isDark ? 'dark' : 'default'}
              intensity={65}
              blurReductionFactor={4}
              blurMethod="dimezisBlurViewSdk31Plus"
              pointerEvents="none"
              style={styles.blur}
            />
            <View
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, { backgroundColor: tint }]}
            />
          </>
        )}
        {children}
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  shadow: { borderRadius: 40, alignSelf: 'stretch' },
  circleShadow: { alignSelf: 'center', borderRadius: 20 },
  circle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    paddingHorizontal: 0,
    justifyContent: 'center',
  },
  ios: { minHeight: 52, borderRadius: 28 },
  glass: { height: 48, borderWidth: StyleSheet.hairlineWidth, borderRadius: 40 },
  row: {
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 7,
  },
  blur: { ...StyleSheet.absoluteFill, borderRadius: 40 },
});

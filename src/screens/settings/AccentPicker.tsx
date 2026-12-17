import { useRef, useState } from 'react';
import {
  Keyboard,
  ScrollView,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
  type ViewStyle,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useNavigation } from '@react-navigation/native';
import { AccentPreview } from './AccentPreview';
import { useTheme } from '@/hooks/useTheme';
import { createTheme } from '@/theme';
import { accentSeeds, isCustomAccent } from '@/theme/accent';
import { hexToHsv, hsvToHex, type Hsv } from '@/theme/colorPicker';

const hueStops = Array.from({ length: 7 }, (_, i) => hsvToHex({ h: i / 6, s: 1, v: 1 }));
const black = '#000000';
const clamp = (value: number) => Math.max(0, Math.min(value, 1));

type PlaneProps = {
  hueOnly?: boolean;
  color: Hsv;
  onPick: (value: Hsv) => void;
  onDragging: (active: boolean) => void;
};

function ColorPlane({ hueOnly, color, onPick, onDragging }: PlaneProps) {
  const {
    theme: { colors: c },
  } = useTheme();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const hue = hsvToHex({ h: color.h, s: 1, v: 1 });
  // Android 越界后 locationX/Y 可能相对其他视图，整次拖动都沿用按下时的原点。
  const origin = useRef({ x: 0, y: 0 });
  const pick = (event: GestureResponderEvent) => {
    if (!size.width || !size.height) {
      return;
    }
    const { pageX, pageY } = event.nativeEvent;
    const locationX = pageX - origin.current.x;
    const locationY = pageY - origin.current.y;
    const x = clamp(locationX / size.width);
    onPick(
      hueOnly ? { ...color, h: x } : { ...color, s: x, v: 1 - clamp(locationY / size.height) }
    );
  };
  const x = hueOnly ? color.h : color.s;
  const y = hueOnly ? 0.5 : 1 - color.v;
  const marker: ViewStyle = {
    left: Math.max(0, Math.min(size.width - 24, x * size.width - 12)),
    top: Math.max(0, Math.min(size.height - 24, y * size.height - 12)),
    backgroundColor: hueOnly ? hue : hsvToHex(color),
    borderColor: c.white,
    boxShadow: [{ offsetX: 0, offsetY: 1, blurRadius: 4, color: black + '80' }],
  };
  return (
    <View
      onLayout={({
        nativeEvent: {
          layout: { width, height },
        },
      }) => setSize({ width, height })}
      style={hueOnly ? styles.track : styles.plane}
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(event) => {
        onDragging(true);
        const { pageX, pageY, locationX, locationY } = event.nativeEvent;
        origin.current = { x: pageX - locationX, y: pageY - locationY };
        pick(event);
      }}
      onResponderMove={pick}
      onResponderRelease={() => onDragging(false)}
      onResponderTerminate={() => onDragging(false)}
    >
      <View pointerEvents="none" style={hueOnly ? styles.rainbow : styles.gradient}>
        <Svg width="100%" height="100%">
          {hueOnly ? (
            <>
              <Defs>
                <LinearGradient id="hue" x1="0%" y1="0%" x2="100%" y2="0%">
                  {hueStops.map((fill, i) => (
                    <Stop key={i} offset={i / 6} stopColor={fill} />
                  ))}
                </LinearGradient>
              </Defs>
              <Rect width="100%" height="100%" fill="url(#hue)" />
            </>
          ) : (
            <>
              <Defs>
                <LinearGradient id="saturation" x1="0%" y1="0%" x2="100%" y2="0%">
                  <Stop offset="0" stopColor={c.white} />
                  <Stop offset="1" stopColor={hue} />
                </LinearGradient>
                <LinearGradient id="brightness" x1="0%" y1="0%" x2="0%" y2="100%">
                  <Stop offset="0" stopColor={black} stopOpacity={0} />
                  <Stop offset="1" stopColor={black} />
                </LinearGradient>
              </Defs>
              <Rect width="100%" height="100%" fill="url(#saturation)" />
              <Rect width="100%" height="100%" fill="url(#brightness)" />
            </>
          )}
        </Svg>
      </View>
      <View pointerEvents="none" style={[styles.marker, marker]} />
    </View>
  );
}

/** 调色仅更新页面草稿，保存后再将原始色值应用到全局。 */
export function AccentPickerScreen() {
  const navigation = useNavigation();
  const [dragging, setDragging] = useState(false);
  const { t } = useTranslation();
  const { theme, accent, setAccent, autoOptimizeAccent } = useTheme();
  const c = theme.colors;
  const initial = isCustomAccent(accent) ? accent : accentSeeds[accent];
  const [digits, setDigits] = useState(initial.slice(1).toUpperCase());
  const [color, setColor] = useState(() => hexToHsv(initial));
  const value = '#' + digits;
  const valid = isCustomAccent(value);
  const preview = createTheme(
    theme.isDark ? 'dark' : 'light',
    'light',
    hsvToHex(color),
    autoOptimizeAccent
  ).colors;
  const updateText = (text: string) => {
    const next = text.trim().replace(/^#/, '').toUpperCase();
    if (!/^[0-9A-F]{0,6}$/.test(next)) {
      return;
    }
    setDigits(next);
    const hex = '#' + next;
    if (isCustomAccent(hex)) {
      setColor(hexToHsv(hex, color.h));
    }
  };
  const pick = (next: Hsv) => {
    setColor(next);
    setDigits(hsvToHex(next).slice(1));
  };
  const save = () => {
    if (valid) {
      void setAccent(value);
      Keyboard.dismiss();
      navigation.goBack();
    }
  };
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      scrollEnabled={!dragging}
      contentContainerStyle={styles.body}
    >
      <ColorPlane color={color} onPick={pick} onDragging={setDragging} />
      <ColorPlane hueOnly color={color} onPick={pick} onDragging={setDragging} />
      <View style={styles.actions}>
        <View
          style={[
            styles.field,
            { backgroundColor: c.surface, borderColor: valid ? c.border : c.error },
          ]}
        >
          <View
            style={[styles.swatch, { backgroundColor: hsvToHex(color), borderColor: c.border }]}
          />
          <Text style={[styles.code, { color: c.textSecondary }]}>#</Text>
          <TextInput
            accessibilityLabel="HEX"
            value={digits}
            autoCapitalize="characters"
            autoCorrect={false}
            spellCheck={false}
            onChangeText={updateText}
            selectTextOnFocus
            returnKeyType="done"
            style={[styles.input, styles.code, { color: c.text }]}
          />
        </View>
        <Pressable
          onPress={save}
          accessibilityRole="button"
          disabled={!valid}
          accessibilityState={{ disabled: !valid }}
          style={({ pressed }) => [
            styles.save,
            {
              backgroundColor: preview.localActionFill,
              opacity: !valid ? 0.4 : pressed ? 0.75 : 1,
            },
          ]}
        >
          <Text style={[styles.saveLabel, { color: preview.localActionText }]}>
            {t('common.save')}
          </Text>
        </Pressable>
      </View>
      <AccentPreview accent={hsvToHex(color)} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 24,
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
  },
  plane: { height: 176 },
  gradient: { ...StyleSheet.absoluteFill, borderRadius: 14, overflow: 'hidden' },
  track: { height: 50, justifyContent: 'center' },
  rainbow: { height: 18, borderRadius: 9, overflow: 'hidden' },
  marker: { position: 'absolute', borderRadius: 12, width: 24, height: 24, borderWidth: 3 },
  actions: { flexDirection: 'row', gap: 12 },
  field: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    gap: 4,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  swatch: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: StyleSheet.hairlineWidth,
    marginRight: 6,
  },
  code: { fontSize: 17, letterSpacing: 1, fontVariant: ['tabular-nums'] },
  input: { height: 48, flex: 1, padding: 0 },
  save: {
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    minWidth: 90,
  },
  saveLabel: { fontSize: 16, fontWeight: '600' },
});

import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  type AlertButton,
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
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import {
  useNavigation,
  usePreventRemove,
  useRoute,
  type RouteProp,
  type NavigationAction,
} from '@react-navigation/native';
import { randomUUID } from 'expo-crypto';
import type { SettingsStackParamList } from '@/navigation/types';
import {
  builtins,
  findTemplate,
  isBuiltin,
  templateName,
  type TemplateAction,
} from '@/theme/colorTemplates';
import { BottomSheetOverlay } from '@/components/BottomSheetOverlay';
import { AccentPreview, type AccentTarget } from './AccentPreview';
import { useTheme } from '@/hooks/useTheme';
import { createTheme } from '@/theme';
import {
  accentSeeds,
  isCustomAccent,
  isRoleColor,
  sameOverrides,
  type AccentOverrides,
  type CustomAccent,
  type AccentRole,
} from '@/theme/accent';
import { hexToHsv, hsvToHex, type Hsv } from '@/theme/colorPicker';

const hueStops = Array.from({ length: 7 }, (_, i) => hsvToHex({ h: i / 6, s: 1, v: 1 }));
const black = '#000000';
const clamp = (value: number) => Math.max(0, Math.min(value, 1));

type PlaneProps = {
  hueOnly?: boolean;
  color: Hsv;
  onPick: (value: Hsv) => void;
  onDragging?: (active: boolean) => void;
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
        onDragging?.(true);
        const { pageX, pageY, locationX, locationY } = event.nativeEvent;
        origin.current = { x: pageX - locationX, y: pageY - locationY };
        pick(event);
      }}
      onResponderMove={pick}
      onResponderRelease={() => onDragging?.(false)}
      onResponderTerminate={() => onDragging?.(false)}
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

function useColorDraft(initial: string, role?: AccentRole) {
  const [digits, setDigits] = useState(initial.slice(1).toUpperCase());
  const [color, setColor] = useState(() => hexToHsv(initial.slice(0, 7) as CustomAccent));
  const [alpha, setAlpha] = useState(initial.slice(7));
  const value = '#' + digits;
  const valid = role ? isRoleColor(role, value) : isCustomAccent(value);
  const updateText = (text: string) => {
    const next = text.trim().replace(/^#/, '').toUpperCase();
    const max = role === 'recordLens' ? 8 : 6;
    if (next.length > max || !/^[0-9A-F]*$/.test(next)) {
      return;
    }
    setDigits(next);
    const hex = '#' + next.slice(0, 6);
    if (isCustomAccent(hex)) {
      setColor(hexToHsv(hex, color.h));
      if (next.length !== 7) {
        setAlpha(next.slice(6));
      }
    }
  };
  const pick = (next: Hsv) => {
    setColor(next);
    setDigits(hsvToHex(next).slice(1) + alpha);
  };
  return { color, digits, valid, value, pick, updateText, preview: hsvToHex(color) };
}

function ColorEditor({
  draft,
  onDragging,
}: {
  draft: ReturnType<typeof useColorDraft>;
  onDragging?: (active: boolean) => void;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  return (
    <>
      <ColorPlane color={draft.color} onPick={draft.pick} onDragging={onDragging} />
      <ColorPlane hueOnly color={draft.color} onPick={draft.pick} onDragging={onDragging} />
      <View
        style={[
          styles.field,
          { backgroundColor: c.surface, borderColor: draft.valid ? c.border : c.error },
        ]}
      >
        <View style={[styles.swatch, { backgroundColor: draft.preview, borderColor: c.border }]} />
        <Text style={[styles.code, { color: c.textSecondary }]}>#</Text>
        <TextInput
          accessibilityLabel="HEX"
          value={draft.digits}
          autoCapitalize="characters"
          autoCorrect={false}
          spellCheck={false}
          onChangeText={draft.updateText}
          selectTextOnFocus
          returnKeyType="done"
          style={[styles.input, styles.code, { color: c.text }]}
        />
      </View>
    </>
  );
}

function confirmLeave(t: TFunction, discard: () => void, apply?: () => void, singleColor = false) {
  const buttons: AlertButton[] = [
    { text: t('settings.templates.continue'), style: 'cancel' },
    { text: t('history.discardChanges'), style: 'destructive', onPress: discard },
  ];
  if (apply) {
    buttons.push({
      text: t(singleColor ? 'settings.accentPreview.apply' : 'settings.templates.save'),
      onPress: apply,
    });
  }
  Alert.alert(
    t('settings.templates.unsaved'),
    t(singleColor ? 'settings.templates.colorWarning' : 'settings.templates.leaveWarning'),
    buttons
  );
}

function RoleEditor({
  target,
  customized,
  onChange,
  onDismiss,
}: {
  target: AccentTarget;
  customized: boolean;
  onChange: (value?: CustomAccent) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const {
    theme: { colors: c },
  } = useTheme();
  const [visible, setVisible] = useState(true);
  const draft = useColorDraft(target.value, target.role);
  const [restoreKey, setRestoreKey] = useState<object>();
  const changed = draft.value !== target.value.toUpperCase();
  const close = () => {
    Keyboard.dismiss();
    setVisible(false);
  };
  const apply = () => {
    if (isRoleColor(target.role, draft.value)) {
      if (changed) {
        onChange(draft.value);
      }
      close();
    }
  };
  return (
    <BottomSheetOverlay
      visible={visible}
      restoreKey={restoreKey}
      onRequestClose={() => {
        if (!changed) {
          close();
          return;
        }
        setRestoreKey({});
        confirmLeave(t, close, draft.valid ? apply : undefined, true);
      }}
      onDismiss={onDismiss}
      title={t(`settings.accentPreview.${target.mode}`) + ' · ' + target.label}
      keyboardAware
      dragFromHeaderOnly
    >
      <View style={styles.sheet}>
        <ColorEditor draft={draft} />
        {target.role === 'recordLens' && (
          <Text style={[styles.hint, { color: c.recordSecondary }]}>
            {t('settings.accentPreview.alpha')}
          </Text>
        )}
        <View style={styles.actions}>
          {customized && (
            <Pressable
              accessibilityRole="button"
              style={[styles.save, { backgroundColor: c.background }]}
              onPress={() => {
                onChange();
                close();
              }}
            >
              <Text style={[styles.saveLabel, { color: c.text }]}>
                {t('settings.accentPreview.follow')}
              </Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            disabled={!draft.valid}
            onPress={apply}
            style={[styles.save, { backgroundColor: c.primary }, !draft.valid && styles.disabled]}
          >
            <Text style={[styles.saveLabel, { color: c.onPrimary }]}>
              {t('settings.accentPreview.apply')}
            </Text>
          </Pressable>
        </View>
      </View>
    </BottomSheetOverlay>
  );
}

/** 调色仅更新页面草稿，保存后再将原始色值应用到全局。 */
export function AccentPickerScreen() {
  const navigation = useNavigation();
  const { t } = useTranslation();
  const { params } = useRoute<RouteProp<SettingsStackParamList, 'CustomAccent'>>();
  const { theme, library, changeTemplate } = useTheme();
  const source = params.kind === 'new' ? undefined : findTemplate(library, params.id);
  const editing = params.kind === 'edit' && source && !isBuiltin(source.id) ? source : undefined;
  const names = [...builtins, ...library.custom]
    .filter((item) => item.id !== editing?.id)
    .map((item) => templateName(item, t).trim().toLowerCase());
  const [name, setName] = useState(() => {
    if (editing) {
      return templateName(editing, t);
    }
    const baseName = source
      ? t('settings.templates.copyName', { name: templateName(source, t) })
      : t('settings.customColorTheme');
    let candidate = baseName;
    let suffix = 2;
    while (names.includes(candidate.toLowerCase())) {
      candidate = baseName + ' ' + suffix++;
    }
    return candidate;
  });
  const originalName = useRef(name);
  const [dragging, setDragging] = useState(false);
  const [target, setTarget] = useState<AccentTarget>();
  const [overrides, setOverrides] = useState<AccentOverrides>(() => ({
    ...source?.overrides,
  }));
  const base = source?.base ?? accentSeeds.blue;
  const initial = isCustomAccent(base) ? base : accentSeeds[base];
  const draft = useColorDraft(initial);
  const accent = draft.preview === initial.toUpperCase() ? base : draft.preview;
  const preview = createTheme('auto', theme.isDark ? 'dark' : 'light', accent).colors;
  const nameError = !name.trim()
    ? t('settings.templates.empty')
    : names.includes(name.trim().toLowerCase())
      ? t('settings.templates.taken')
      : undefined;
  const valid = draft.valid && !nameError;
  const changed =
    name.trim() !== originalName.current ||
    draft.value !== initial.toUpperCase() ||
    !sameOverrides(overrides, source?.overrides);
  const [saving, setSaving] = useState(false);
  const [exit, setExit] = useState<NavigationAction | 'back'>();
  const persist = async (
    action: TemplateAction,
    destination: NavigationAction | 'back' = 'back'
  ) => {
    if (saving || exit) {
      return;
    }
    setSaving(true);
    const success = await changeTemplate(action);
    if (!success) {
      setSaving(false);
      Alert.alert(t('settings.templates.failed'));
      return;
    }
    Keyboard.dismiss();
    setExit(destination);
  };
  const save = (destination?: NavigationAction) => {
    if (!valid) {
      return;
    }
    void persist(
      {
        type: 'save',
        item: { id: editing?.id ?? randomUUID(), name: name.trim(), base: accent, overrides },
      },
      destination
    );
  };
  usePreventRemove(!exit && (changed || saving || !!target), ({ data }) => {
    if (saving || target) {
      return;
    }
    confirmLeave(
      t,
      () => navigation.dispatch(data.action),
      valid ? () => save(data.action) : undefined
    );
  });
  useEffect(() => {
    if (exit === 'back') {
      navigation.goBack();
    } else if (exit) {
      navigation.dispatch(exit);
    }
  }, [exit, navigation]);
  const remove = () => {
    if (!editing) {
      return;
    }
    const message = t('settings.templates.confirm', { name: templateName(editing, t) });
    const fallback = library.selected === editing.id ? '\n' + t('settings.templates.fallback') : '';
    Alert.alert(t('settings.templates.delete'), message + fallback, [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: () => {
          void persist({ type: 'delete', id: editing.id });
        },
      },
    ]);
  };
  const changeRole = (value?: CustomAccent) => {
    if (!target) {
      return;
    }
    const { mode, role } = target;
    const next = { ...overrides[mode] };
    if (value) {
      next[role] = value;
    } else {
      delete next[role];
    }
    setOverrides({ ...overrides, [mode]: next });
  };
  return (
    <>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        scrollEnabled={!dragging}
        contentContainerStyle={styles.body}
      >
        <View style={[styles.nameRow, { backgroundColor: theme.colors.surface }]}>
          <Text style={[styles.nameLabel, { color: theme.colors.textSecondary }]}>
            {t('settings.templates.name')}
          </Text>
          <TextInput
            accessibilityLabel={t('settings.templates.name')}
            value={name}
            onChangeText={setName}
            selectTextOnFocus
            returnKeyType="done"
            style={[styles.nameInput, { color: theme.colors.text }]}
          />
        </View>
        {!!nameError && (
          <Text style={[styles.nameError, { color: theme.colors.error }]}>{nameError}</Text>
        )}
        <ColorEditor draft={draft} onDragging={setDragging} />
        <AccentPreview
          accent={accent}
          overrides={overrides}
          onEdit={(next) => {
            Keyboard.dismiss();
            setTarget(next);
          }}
        />
        {editing && (
          <Pressable
            accessibilityRole="button"
            onPress={remove}
            style={[styles.remove, { backgroundColor: theme.colors.surface }]}
          >
            <Text style={[styles.saveLabel, { color: theme.colors.error }]}>
              {t('settings.templates.delete')}
            </Text>
          </Pressable>
        )}
      </ScrollView>
      <View style={styles.footer}>
        <Pressable
          accessibilityRole="button"
          disabled={!valid || saving}
          accessibilityState={{ disabled: !valid || saving }}
          onPress={() => save()}
          style={({ pressed }) => [
            styles.save,
            {
              backgroundColor: preview.localActionFill,
              opacity: !valid ? 0.4 : pressed ? 0.75 : 1,
            },
          ]}
        >
          <Text style={[styles.saveLabel, { color: preview.localActionText }]}>
            {t('settings.templates.save')}
          </Text>
        </Pressable>
      </View>
      {target && (
        <RoleEditor
          target={target}
          customized={!!overrides[target.mode]?.[target.role]}
          onChange={changeRole}
          onDismiss={() => setTarget(undefined)}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    borderRadius: 14,
    marginBottom: 14,
  },
  nameLabel: { fontSize: 14 },
  nameInput: { flex: 1, fontSize: 16, minHeight: 46, textAlign: 'right', padding: 0 },
  nameError: { fontSize: 13, marginBottom: 10 },
  remove: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    marginTop: 20,
    borderRadius: 14,
  },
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
  footer: {
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    flexDirection: 'row',
  },
  sheet: { paddingHorizontal: 16, paddingBottom: 10 },
  hint: { fontSize: 13, marginTop: 8 },
  actions: { marginTop: 14, flexDirection: 'row', gap: 12 },
  field: {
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
    flex: 1,
    minHeight: 46,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
    minWidth: 90,
  },
  disabled: { opacity: 0.4 },
  saveLabel: { fontSize: 16, fontWeight: '600' },
});

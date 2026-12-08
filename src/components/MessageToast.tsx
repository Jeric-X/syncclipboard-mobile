/**
 * Message Toast Component
 * 自动关闭的条幅提示组件
 */

import React, { createContext, useCallback, useRef, useState } from 'react';
import {
  Text,
  StyleSheet,
  Animated,
  AccessibilityInfo,
  Platform,
  ToastAndroid,
} from 'react-native';
import { isMainWindowFocused } from 'native-util';
import { useTheme } from '@/hooks/useTheme';

export type MessageType = 'success' | 'error' | 'info';

interface Message {
  text: string;
  type: MessageType;
}

type ShowMessage = (text: string, type?: MessageType) => void;

/** 主 App 的前台消息入口，独立快捷窗口没有此 Provider。 */
export const AppMessageContext = createContext<ShowMessage | null>(null);

/** Android 返回其他 App 后仍可显示系统提示。 */
export function showSystemToast(text: string, type: MessageType = 'info') {
  if (Platform.OS === 'android') {
    ToastAndroid.show(text, type === 'error' ? ToastAndroid.LONG : ToastAndroid.SHORT);
  }
}

/** 主窗口可见时显示应用内消息，其他 Android 窗口接管交互时沿用系统提示。 */
export function useAppMessageToast() {
  const [message, setMessage] = useState<(Message & { id: number; duration: number }) | null>(null);
  const nextId = useRef(0);
  const showMessage = useCallback<ShowMessage>((text, type = 'info') => {
    const id = ++nextId.current;
    const defaultDuration = type === 'error' ? 3500 : 2500;
    const display = (duration: number) => {
      if (nextId.current !== id) {
        return;
      }
      if (Platform.OS === 'android' && !isMainWindowFocused()) {
        setMessage(null);
        showSystemToast(text, type);
        return;
      }
      setMessage({ id, text, type, duration });
      AccessibilityInfo.announceForAccessibility(text);
    };
    void AccessibilityInfo.getRecommendedTimeoutMillis(defaultDuration).then(display, () =>
      display(defaultDuration)
    );
  }, []);
  const handleMessageShown = useCallback(() => {
    setMessage((current) => (current === message ? null : current));
  }, [message]);
  return { message, showMessage, handleMessageShown };
}

interface MessageToastProps {
  message: Message | null;
  onMessageShown: () => void;
  duration?: number;
}

export function MessageToast({ message, onMessageShown, duration = 2500 }: MessageToastProps) {
  const { theme } = useTheme();
  const fadeAnim = useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    if (message) {
      // 淡入动画
      Animated.sequence([
        Animated.timing(fadeAnim, {
          toValue: 1,
          duration: 300,
          useNativeDriver: true,
        }),
        Animated.delay(duration),
        Animated.timing(fadeAnim, {
          toValue: 0,
          duration: 300,
          useNativeDriver: true,
        }),
      ]).start(() => {
        onMessageShown();
      });
    }
  }, [message, duration, fadeAnim, onMessageShown]);

  if (!message) {
    return null;
  }

  return (
    <Animated.View
      style={[
        styles.messageContainer,
        message.type === 'success' && { backgroundColor: theme.colors.messageSuccess },
        message.type === 'error' && { backgroundColor: theme.colors.messageError },
        message.type === 'info' && { backgroundColor: theme.colors.primary },
        { opacity: fadeAnim },
      ]}
    >
      <Text style={[styles.messageText, { color: theme.colors.white }]}>{message.text}</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  messageContainer: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    marginHorizontal: 16,
    marginBottom: 8,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  messageText: {
    fontSize: 15,
    fontWeight: '500',
  },
});

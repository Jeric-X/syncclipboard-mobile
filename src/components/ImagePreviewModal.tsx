import React from 'react';
import { Modal, Platform, StyleSheet, type ViewProps } from 'react-native';
import { requireNativeViewManager } from 'expo-modules-core';

const DialogStatusBar =
  Platform.OS === 'android'
    ? requireNativeViewManager<ViewProps & { hidden: boolean }>('NativeUtilModule')
    : null;

export function ImagePreviewModal({
  children,
  statusBarHidden,
  onRequestClose,
}: React.PropsWithChildren<{ statusBarHidden: boolean; onRequestClose: () => void }>) {
  return (
    <Modal
      transparent
      statusBarTranslucent
      presentationStyle="overFullScreen"
      animationType="none"
      onRequestClose={onRequestClose}
    >
      {children}
      {DialogStatusBar && <DialogStatusBar hidden={statusBarHidden} style={styles.statusBar} />}
    </Modal>
  );
}

const styles = StyleSheet.create({ statusBar: { position: 'absolute', width: 0, height: 0 } });

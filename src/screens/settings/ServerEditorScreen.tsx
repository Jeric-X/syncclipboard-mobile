import { useState, useContext, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  type TextInputInstance,
  ScrollView,
  type ScrollViewInstance,
  type LayoutChangeEvent,
  KeyboardAvoidingView,
  Keyboard,
  BackHandler,
  Platform,
  Linking,
  Alert,
} from 'react-native';
import axios from 'axios';
import { checkNetworkPath } from 'native-util';
import { NetworkError, TimeoutError } from '@/errors';
import { ThemedSwitch } from '@/components/settings/ThemedSwitch';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { NavigationCoveredContext } from '@/components/NavigationOverlay';
import { useIsFocused, usePreventRemove } from '@react-navigation/native';
import { useHeaderHeight } from '@react-navigation/elements';
import type { SettingsStackParamList } from '@/navigation/types';
import { useSettingsStore } from '@/stores';
import { useTheme } from '@/hooks/useTheme';
import { useTranslation } from 'react-i18next';
import { hasUnsupportedWebDAVPath } from '@/api/clients/WebDAVClient';
import { ServerConfig } from '@/types/api';
import { createClientFromConfig } from '@/services';
import { configService } from '@/services/ConfigService';
import {
  validateServerConnectionTestFields,
  validateServerCredentials,
} from '@/utils/serverCredentialsValidation';

function getConnectionTestErrorMessage(error: unknown): string | undefined {
  if (error instanceof NetworkError || error instanceof TimeoutError) {
    const cause = error.originalError;
    if (axios.isAxiosError(cause)) {
      const request: XMLHttpRequest | undefined = cause.request;
      const isTextRequest = request?.responseType === '' || request?.responseType === 'text';
      // React Native 将系统网络错误的原文保存在失败请求的 responseText。
      if (request && isTextRequest && request.responseText) {
        return request.responseText;
      }
      return cause.message || error.message;
    }
  }
  if (typeof error === 'string') {
    return error;
  }
  return error instanceof Error ? error.message : undefined;
}

// S3 可能把桶名加到主机名中。只传实际请求的协议、主机和端口，不传凭据及签名。
function connectionTestOrigin(error: unknown): string | null {
  if (Platform.OS !== 'ios' || !(error instanceof NetworkError)) {
    return null;
  }
  const cause = error.originalError;
  if (!axios.isAxiosError(cause) || cause.response || !cause.config?.url) {
    return null;
  }
  try {
    const { baseURL, url } = cause.config;
    const target = new URL(axios.getUri({ baseURL, url }));
    if (target.protocol === 'https:' || target.protocol === 'http:') {
      return target.origin;
    }
  } catch {
    // 无法确定目标时保留原错误。
  }
  return null;
}

type Props = NativeStackScreenProps<SettingsStackParamList, 'ServerEditor'>;

/** 新增和编辑服务器共用的设置页，草稿只在进入页面时初始化。 */
export const ServerEditorScreen = ({ navigation, route }: Props) => {
  const serverId = route.params?.serverId;
  const [initialConfig] = useState(() => {
    if (serverId) {
      return useSettingsStore.getState().config?.servers.find((server) => server.id === serverId);
    }
    return undefined;
  });
  const headerHeight = useHeaderHeight();
  const covered = useContext(NavigationCoveredContext);
  const focused = useIsFocused();
  const saving = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const { theme } = useTheme();
  const { t } = useTranslation();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const testAbortControllerRef = useRef<AbortController | null>(null);

  const formRef = useRef<ScrollViewInstance>(null);
  const formSize = useRef({ width: 0, height: 0 });

  const revealFocusedInput = useCallback(() => {
    const form = formRef.current;
    const input = TextInput.State.currentlyFocusedInput();
    if (!form || !input || !form.contains(input)) {
      return;
    }

    // 键盘上方还有固定的“测试连接”栏，以表单实际可见的下沿为准。
    const overflow =
      input.getBoundingClientRect().bottom + 12 - form.getBoundingClientRect().bottom;
    if (overflow > 0) {
      form.scrollTo({ y: form.scrollTop + overflow, animated: true });
    }
  }, []);

  const handleFormLayout = ({ nativeEvent }: LayoutChangeEvent) => {
    const { width, height } = nativeEvent.layout;
    const previous = formSize.current;
    formSize.current = { width, height };
    const shrank = height < previous.height || width < previous.width;
    // 收起键盘时仍可能保留焦点，避免打断用户手动滚动。
    if (shrank) {
      revealFocusedInput();
    }
  };

  const urlRef = useRef<TextInputInstance>(null);
  const usernameRef = useRef<TextInputInstance>(null);
  const passwordRef = useRef<TextInputInstance>(null);

  const [type, setType] = useState<'syncclipboard' | 'webdav' | 's3'>(
    initialConfig?.type || 'syncclipboard'
  );
  const [url, setUrl] = useState(initialConfig?.url || '');
  const [username, setUsername] = useState(initialConfig?.username || '');
  const [password, setPassword] = useState(initialConfig?.password || '');
  const [serverName, setServerName] = useState(initialConfig?.name || '');
  const [deletePreviousFilesOnPush, setDeletePreviousFilesOnPush] = useState(
    initialConfig ? initialConfig.deletePreviousFilesOnPush === true : true
  );

  // S3 专有字段
  const [region, setRegion] = useState(initialConfig?.region || 'us-east-1');
  const [bucketName, setBucketName] = useState(initialConfig?.bucketName || '');
  const [objectPrefix, setObjectPrefix] = useState(
    initialConfig?.objectPrefix ?? (initialConfig?.type === 's3' ? '' : 'syncclipboard')
  );
  const [forcePathStyle, setForcePathStyle] = useState(initialConfig?.forcePathStyle ?? false);

  const supportsCleanup = type === 'webdav' || type === 's3';

  const fields = [
    type,
    serverName,
    url,
    username,
    password,
    region,
    bucketName,
    objectPrefix,
    forcePathStyle,
    supportsCleanup && deletePreviousFilesOnPush,
  ];
  const initialFields = useRef(fields);
  const hasChanges = fields.some((value, index) => value !== initialFields.current[index]);

  usePreventRemove(!saved && (hasChanges || isSaving), ({ data }) => {
    if (saving.current) {
      return;
    }
    Alert.alert(t('networkAutoSwitch.unsavedTitle'), t('networkAutoSwitch.unsavedMessage'), [
      { text: t('server.keepEditing'), style: 'cancel' },
      {
        text: t('networkAutoSwitch.discard'),
        style: 'destructive',
        onPress: () => navigation.dispatch(data.action),
      },
    ]);
  });

  // 等原生栈解除返回拦截后再离开，避免保存成功时再次询问。
  useEffect(() => {
    if (saved) {
      navigation.popTo('SettingsMain', { serverSaved: serverId ? 'updated' : 'added' });
    }
  }, [navigation, saved, serverId]);

  const bucketNameRef = useRef<TextInputInstance>(null);
  const regionRef = useRef<TextInputInstance>(null);
  const objectPrefixRef = useRef<TextInputInstance>(null);

  const cancelTest = useCallback(() => {
    testAbortControllerRef.current?.abort();
    testAbortControllerRef.current = null;
    setIsTesting(false);
  }, []);

  useLayoutEffect(() => {
    if (!focused || covered) {
      cancelTest();
    }
    if (focused && covered) {
      Keyboard.dismiss();
    }
  }, [cancelTest, covered, focused]);

  useEffect(() => {
    return () => testAbortControllerRef.current?.abort();
  }, []);

  useEffect(() => {
    const handlesBack = Platform.OS === 'android' && focused && !covered;
    if (handlesBack) {
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        navigation.goBack();
        return true;
      });
      return () => subscription.remove();
    }
  }, [covered, focused, navigation]);

  const validateWebDAVPath = () => {
    if (type === 'webdav' && hasUnsupportedWebDAVPath(url)) {
      Alert.alert(t('server.errorTitle'), t('server.webdavPathInvalid'));
      return false;
    }
    return true;
  };

  const validateForm = (): boolean => {
    if (type === 's3') {
      // S3：bucketName 必填，url 可选（AWS 原生时留空）
      if (!bucketName.trim()) {
        Alert.alert(t('server.errorTitle'), t('server.bucketNameRequired'));
        return false;
      }
      if (!username.trim()) {
        Alert.alert(t('server.errorTitle'), t('server.accessKeyRequired'));
        return false;
      }
      if (!password.trim()) {
        Alert.alert(t('server.errorTitle'), t('server.secretKeyRequired'));
        return false;
      }
      if (url.trim()) {
        try {
          new URL(url);
        } catch {
          Alert.alert(t('server.errorTitle'), t('server.endpointInvalid'));
          return false;
        }
      }
      return true;
    }

    if (!url.trim()) {
      Alert.alert(t('server.errorTitle'), t('server.urlRequired'));
      return false;
    }

    try {
      new URL(url);
    } catch {
      Alert.alert(t('server.errorTitle'), t('server.urlInvalid'));
      return false;
    }

    const credentialsError = validateServerCredentials(type, username, password);
    if (credentialsError) {
      Alert.alert(t('server.errorTitle'), t(`server.${credentialsError}`));
      return false;
    }

    return true;
  };

  const showConnectionFailure = async (error: unknown, signal: AbortSignal) => {
    const title = t('server.connectionFailedTitle');
    const message = getConnectionTestErrorMessage(error) || t('server.connectionFailed');
    console.error('[ServerEditorScreen] Test failed:', message);
    const origin = connectionTestOrigin(error);
    if (!origin) {
      Alert.alert(title, message);
      return;
    }

    let reason = await checkNetworkPath(null, signal);
    if (signal.aborted) {
      return;
    }
    if (!reason) {
      const checkTarget = await new Promise<boolean>((resolve) => {
        Alert.alert(title, message, [
          { text: t('common.confirm'), style: 'cancel', onPress: () => resolve(false) },
          { text: t('server.checkNetwork'), onPress: () => resolve(true) },
        ]);
      });
      if (!checkTarget || signal.aborted) {
        return;
      }
      reason = await checkNetworkPath(origin, signal);
      if (signal.aborted) {
        return;
      }
    }

    const hint = t(`server.networkHint.${reason ?? 'unknown'}`);
    const detail = `${message}\n\n${hint}`;
    if (reason === 'vpnInactive') {
      Alert.alert(title, detail);
      return;
    }
    Alert.alert(title, detail, [
      { text: t('common.confirm'), style: 'cancel' },
      {
        text: t('common.goToSettings'),
        onPress: () => Linking.openSettings().catch(() => Alert.alert(t('common.operationFailed'))),
      },
    ]);
  };

  const handleTestConnection = async () => {
    if (testAbortControllerRef.current) {
      cancelTest();
      return;
    }

    if (!validateWebDAVPath()) {
      return;
    }
    const connectionFieldsError = validateServerConnectionTestFields({
      type,
      url,
      username,
      password,
      bucketName,
    });
    if (connectionFieldsError) {
      Alert.alert(t('server.tipTitle'), t(`server.${connectionFieldsError}`));
      return;
    }

    setIsTesting(true);
    const controller = new AbortController();
    testAbortControllerRef.current = controller;

    try {
      const testConfig: ServerConfig = {
        type,
        url: url.trim(),
        username: username.trim(),
        password: password.trim(),
        ...(type === 's3' && {
          region: region.trim() || 'us-east-1',
          bucketName: bucketName.trim(),
          objectPrefix: objectPrefix.trim(),
          forcePathStyle,
        }),
      };

      console.log('[ServerEditorScreen] Testing connection:', testConfig.url);
      const client = createClientFromConfig(testConfig);
      await client.testConnection(controller.signal);
      if (controller.signal.aborted) {
        return;
      }
      console.log('[ServerEditorScreen] Test succeeded');

      Alert.alert(t('server.testSuccessTitle'), t('server.testSuccess'));
    } catch (error: unknown) {
      if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        console.log('[ServerEditorScreen] Test cancelled');
        return;
      }
      await showConnectionFailure(error, controller.signal);
    } finally {
      if (testAbortControllerRef.current === controller) {
        setIsTesting(false);
        testAbortControllerRef.current = null;
      }
    }
  };

  const handleSave = async () => {
    if (saving.current) {
      return;
    }
    if (!validateForm() || !validateWebDAVPath()) {
      return;
    }

    const config: ServerConfig = {
      type,
      name: serverName.trim() || undefined,
      url: url.trim(),
      username: username.trim(),
      password: password.trim(),
      ...(supportsCleanup && { deletePreviousFilesOnPush }),
      ...(type === 's3' && {
        region: region.trim() || 'us-east-1',
        bucketName: bucketName.trim(),
        objectPrefix: objectPrefix.trim(),
        forcePathStyle,
      }),
    };

    cancelTest();
    saving.current = true;
    setIsSaving(true);
    setSaveError(null);
    try {
      if (serverId) {
        const current = await configService.getConfig();
        const index = current.servers.findIndex((server) => server.id === serverId);
        if (index < 0) {
          setSaveError(t('networkAutoSwitch.missingTarget'));
          return;
        }
        await configService.updateServer(index, config);
      } else {
        await configService.addServer(config);
      }
      if (!navigation.getState().routes.some((entry) => entry.key === route.key)) {
        return;
      }
      setSaved(true);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : t('common.operationFailed'));
    } finally {
      setIsSaving(false);
      saving.current = false;
    }
  };

  const saveRef = useRef(handleSave);
  useLayoutEffect(() => {
    saveRef.current = handleSave;
  });
  useLayoutEffect(() => {
    navigation.setOptions({
      headerLeft: () => (
        <TouchableOpacity
          accessibilityRole="button"
          style={styles.headerButton}
          onPress={navigation.goBack}
        >
          <Text style={[styles.headerButtonText, { color: theme.colors.primary }]}>
            {t('common.cancel')}
          </Text>
        </TouchableOpacity>
      ),
      headerRight: () => (
        <TouchableOpacity
          accessibilityRole="button"
          style={styles.headerButton}
          onPress={() => void saveRef.current()}
        >
          <Text
            style={[
              styles.headerButtonText,
              styles.headerButtonBold,
              { color: theme.colors.primary },
            ]}
          >
            {t('common.save')}
          </Text>
        </TouchableOpacity>
      ),
    });
  }, [navigation, t, theme.colors.primary]);

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : headerHeight}
    >
      {/* Form */}
      <ScrollView
        ref={formRef}
        onLayout={handleFormLayout}
        style={styles.scrollView}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {/* 服务器类型 */}
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>
            {t('server.typeSection')}
          </Text>
          <View
            style={[
              styles.card,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider },
            ]}
          >
            <TouchableOpacity
              style={[
                styles.typeOption,
                { borderBottomColor: theme.colors.divider },
                type === 'syncclipboard' && {
                  backgroundColor: theme.colors.primary + '10',
                },
              ]}
              disabled={isSaving}
              onPress={() => setType('syncclipboard')}
            >
              <View style={styles.typeContent}>
                <Text style={[styles.typeLabel, { color: theme.colors.text }]}>
                  {t('server.typeSyncClipboard')}
                </Text>
                <Text style={[styles.typeDescription, { color: theme.colors.textSecondary }]}>
                  {t('server.typeSyncClipboardDesc')}
                </Text>
              </View>
              {type === 'syncclipboard' && (
                <View style={[styles.checkmark, { backgroundColor: theme.colors.primary }]}>
                  <Text style={[styles.checkmarkIcon, { color: theme.colors.onPrimary }]}>✓</Text>
                </View>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.typeOption,
                { borderBottomColor: theme.colors.divider },
                type === 'webdav' && { backgroundColor: theme.colors.primary + '10' },
              ]}
              disabled={isSaving}
              onPress={() => setType('webdav')}
            >
              <View style={styles.typeContent}>
                <Text style={[styles.typeLabel, { color: theme.colors.text }]}>
                  {t('server.typeWebDAV')}
                </Text>
                <Text style={[styles.typeDescription, { color: theme.colors.textSecondary }]}>
                  {t('server.typeWebDAVDesc')}
                </Text>
              </View>
              {type === 'webdav' && (
                <View style={[styles.checkmark, { backgroundColor: theme.colors.primary }]}>
                  <Text style={[styles.checkmarkIcon, { color: theme.colors.onPrimary }]}>✓</Text>
                </View>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.typeOption,
                type === 's3' && { backgroundColor: theme.colors.primary + '10' },
              ]}
              disabled={isSaving}
              onPress={() => setType('s3')}
            >
              <View style={styles.typeContent}>
                <Text style={[styles.typeLabel, { color: theme.colors.text }]}>
                  {t('server.typeS3')}
                </Text>
                <Text style={[styles.typeDescription, { color: theme.colors.textSecondary }]}>
                  {t('server.typeS3Desc')}
                </Text>
              </View>
              {type === 's3' && (
                <View style={[styles.checkmark, { backgroundColor: theme.colors.primary }]}>
                  <Text style={[styles.checkmarkIcon, { color: theme.colors.onPrimary }]}>✓</Text>
                </View>
              )}
            </TouchableOpacity>
          </View>
        </View>

        {/* 服务器信息 */}
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>
            {t('server.connectionSection')}
          </Text>
          <View
            style={[
              styles.card,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider },
            ]}
          >
            <View style={styles.inputGroup}>
              <Text style={[styles.inputLabel, { color: theme.colors.text }]}>
                {t('server.name')}
              </Text>
              <TextInput
                onFocus={revealFocusedInput}
                editable={!isSaving}
                style={[
                  styles.input,
                  {
                    color: theme.colors.text,
                    backgroundColor: theme.colors.background,
                    borderColor: theme.colors.divider,
                  },
                ]}
                placeholder={t('server.namePlaceholder')}
                placeholderTextColor={theme.colors.textTertiary}
                value={serverName}
                onChangeText={setServerName}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() =>
                  type === 's3' ? bucketNameRef.current?.focus() : urlRef.current?.focus()
                }
              />
            </View>

            {type === 's3' ? (
              <>
                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: theme.colors.text }]}>
                    {t('server.bucketName')}
                  </Text>
                  <TextInput
                    onFocus={revealFocusedInput}
                    editable={!isSaving}
                    ref={bucketNameRef}
                    style={[
                      styles.input,
                      {
                        color: theme.colors.text,
                        backgroundColor: theme.colors.background,
                        borderColor: theme.colors.divider,
                      },
                    ]}
                    placeholder="my-bucket"
                    placeholderTextColor={theme.colors.textTertiary}
                    value={bucketName}
                    onChangeText={setBucketName}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() => usernameRef.current?.focus()}
                  />
                </View>

                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: theme.colors.text }]}>
                    Access Key ID *
                  </Text>
                  <TextInput
                    onFocus={revealFocusedInput}
                    editable={!isSaving}
                    ref={usernameRef}
                    style={[
                      styles.input,
                      {
                        color: theme.colors.text,
                        backgroundColor: theme.colors.background,
                        borderColor: theme.colors.divider,
                      },
                    ]}
                    placeholder=""
                    placeholderTextColor={theme.colors.textTertiary}
                    value={username}
                    onChangeText={setUsername}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() => passwordRef.current?.focus()}
                  />
                </View>

                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: theme.colors.text }]}>
                    Secret Access Key *
                  </Text>
                  <TextInput
                    onFocus={revealFocusedInput}
                    editable={!isSaving}
                    ref={passwordRef}
                    style={[
                      styles.input,
                      {
                        color: theme.colors.text,
                        backgroundColor: theme.colors.background,
                        borderColor: theme.colors.divider,
                      },
                    ]}
                    placeholder=""
                    placeholderTextColor={theme.colors.textTertiary}
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() => urlRef.current?.focus()}
                  />
                </View>

                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: theme.colors.text }]}>
                    {t('server.endpoint')}
                  </Text>
                  <TextInput
                    onFocus={revealFocusedInput}
                    editable={!isSaving}
                    ref={urlRef}
                    style={[
                      styles.input,
                      {
                        color: theme.colors.text,
                        backgroundColor: theme.colors.background,
                        borderColor: theme.colors.divider,
                      },
                    ]}
                    placeholder={t('server.endpointPlaceholder')}
                    placeholderTextColor={theme.colors.textTertiary}
                    value={url}
                    onChangeText={setUrl}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() => regionRef.current?.focus()}
                  />
                </View>

                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: theme.colors.text }]}>
                    {t('server.region')}
                  </Text>
                  <TextInput
                    onFocus={revealFocusedInput}
                    editable={!isSaving}
                    ref={regionRef}
                    style={[
                      styles.input,
                      {
                        color: theme.colors.text,
                        backgroundColor: theme.colors.background,
                        borderColor: theme.colors.divider,
                      },
                    ]}
                    placeholder="us-east-1"
                    placeholderTextColor={theme.colors.textTertiary}
                    value={region}
                    onChangeText={setRegion}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() => objectPrefixRef.current?.focus()}
                  />
                </View>

                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: theme.colors.text }]}>
                    {t('server.objectPrefix')}
                  </Text>
                  <TextInput
                    onFocus={revealFocusedInput}
                    editable={!isSaving}
                    ref={objectPrefixRef}
                    style={[
                      styles.input,
                      {
                        color: theme.colors.text,
                        backgroundColor: theme.colors.background,
                        borderColor: theme.colors.divider,
                      },
                    ]}
                    value={objectPrefix}
                    onChangeText={setObjectPrefix}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="done"
                    onSubmitEditing={() => objectPrefixRef.current?.blur()}
                  />
                </View>

                <View style={styles.switchGroup}>
                  <Text style={[styles.inputLabel, { color: theme.colors.text }]}>
                    {t('server.forcePathStyle')}
                  </Text>
                  <ThemedSwitch
                    disabled={isSaving}
                    value={forcePathStyle}
                    onValueChange={setForcePathStyle}
                  />
                </View>
                <Text style={[styles.hintText, { color: theme.colors.textTertiary }]}>
                  {t('server.forcePathStyleHint')}
                </Text>
              </>
            ) : (
              <>
                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: theme.colors.text }]}>
                    {t('server.url')}
                  </Text>
                  <TextInput
                    onFocus={revealFocusedInput}
                    editable={!isSaving}
                    ref={urlRef}
                    style={[
                      styles.input,
                      {
                        color: theme.colors.text,
                        backgroundColor: theme.colors.background,
                        borderColor: theme.colors.divider,
                      },
                    ]}
                    placeholder=""
                    placeholderTextColor={theme.colors.textTertiary}
                    value={url}
                    onChangeText={setUrl}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() => usernameRef.current?.focus()}
                  />
                </View>

                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: theme.colors.text }]}>
                    {t('server.username')}
                  </Text>
                  <TextInput
                    onFocus={revealFocusedInput}
                    editable={!isSaving}
                    ref={usernameRef}
                    style={[
                      styles.input,
                      {
                        color: theme.colors.text,
                        backgroundColor: theme.colors.background,
                        borderColor: theme.colors.divider,
                      },
                    ]}
                    placeholder=""
                    placeholderTextColor={theme.colors.textTertiary}
                    value={username}
                    onChangeText={setUsername}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() => passwordRef.current?.focus()}
                  />
                </View>

                <View style={styles.inputGroup}>
                  <Text style={[styles.inputLabel, { color: theme.colors.text }]}>
                    {t('server.password')}
                  </Text>
                  <TextInput
                    onFocus={revealFocusedInput}
                    editable={!isSaving}
                    ref={passwordRef}
                    style={[
                      styles.input,
                      {
                        color: theme.colors.text,
                        backgroundColor: theme.colors.background,
                        borderColor: theme.colors.divider,
                      },
                    ]}
                    placeholder=""
                    placeholderTextColor={theme.colors.textTertiary}
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="done"
                    onSubmitEditing={() => passwordRef.current?.blur()}
                  />
                </View>
              </>
            )}
            {supportsCleanup && (
              <View style={styles.switchGroup}>
                <Text style={[styles.inputLabel, styles.switchLabel, { color: theme.colors.text }]}>
                  {t('server.deletePreviousFilesOnPush')}
                </Text>
                <ThemedSwitch
                  accessibilityLabel={t('server.deletePreviousFilesOnPush')}
                  disabled={isSaving}
                  value={deletePreviousFilesOnPush}
                  onValueChange={setDeletePreviousFilesOnPush}
                />
              </View>
            )}
          </View>
        </View>
      </ScrollView>

      <View
        style={[
          styles.footer,
          { backgroundColor: theme.colors.background, borderTopColor: theme.colors.divider },
        ]}
      >
        {saveError && (
          <ScrollView style={styles.feedback} keyboardShouldPersistTaps="handled">
            <Text accessibilityRole="alert" selectable style={{ color: theme.colors.error }}>
              {saveError}
            </Text>
          </ScrollView>
        )}
        <TouchableOpacity
          style={[
            styles.testButton,
            isTesting
              ? {
                  backgroundColor: theme.colors.error + '20',
                  borderColor: theme.colors.error,
                }
              : {
                  backgroundColor: theme.colors.primary + '20',
                  borderColor: theme.colors.primary,
                },
          ]}
          disabled={isSaving}
          onPress={handleTestConnection}
        >
          {isTesting ? (
            <Text style={[styles.testButtonText, { color: theme.colors.error }]}>
              {t('server.cancelTest')}
            </Text>
          ) : (
            <Text style={[styles.testButtonText, { color: theme.colors.primary }]}>
              {t('server.testConnection')}
            </Text>
          )}
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  headerButton: {
    paddingVertical: 8,
    paddingHorizontal: 16,
  },
  headerButtonText: {
    fontSize: 17,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 16,
  },
  feedback: { maxHeight: 90, flexGrow: 0, marginBottom: 8 },
  footer: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  section: {
    marginTop: 20,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginHorizontal: 16,
    marginBottom: 8,
  },
  card: {
    marginHorizontal: 16,
    borderRadius: 12,
    padding: 16,
    borderWidth: 1,
  },
  typeOption: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 8,
    marginBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  typeContent: {
    flex: 1,
  },
  typeLabel: {
    fontSize: 16,
    fontWeight: '500',
    marginBottom: 4,
  },
  typeDescription: {
    fontSize: 13,
  },
  checkmark: {
    width: 24,
    height: 24,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    marginLeft: 12,
  },
  checkmarkIcon: {
    fontSize: 16,
    fontWeight: 'bold',
  },
  inputGroup: {
    marginBottom: 16,
  },
  switchLabel: {
    flex: 1,
    marginRight: 12,
  },
  switchGroup: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  hintText: {
    fontSize: 12,
    marginBottom: 16,
  },
  inputLabel: {
    fontSize: 15,
    fontWeight: '500',
    marginBottom: 8,
  },
  input: {
    fontSize: 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
  },
  inputHint: {
    fontSize: 12,
    marginTop: 4,
  },
  testButton: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    marginTop: 8,
  },
  testButtonText: {
    fontSize: 16,
    fontWeight: '600',
  },
  headerButtonBold: {
    fontWeight: '600',
  },
});

import { compareHash } from '@/utils/clipboard/profileId';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, Platform, Text, StatusBar, StyleSheet, View } from 'react-native';
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, {
  clamp,
  SensorType,
  useAnimatedReaction,
  useAnimatedSensor,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { MenuView, type MenuAction } from '@react-native-menu/menu';
import { ChevronLeft, Download, Share, MoreHorizontal, DownloadCloud } from 'react-native-feather';
import { StarIcon } from './StarIcon';
import { EditIcon } from './EditIcon';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { nearestQuarterTurn, imageQuarterTurn } from './historyImageRotation';
import { hasImageAttachment } from './HistoryImageTile';
import { HistoryImagePage } from './HistoryImagePage';
import { useHistoryImagePager } from './useHistoryImagePager';
import {
  scrolledPreviewSource,
  type PreviewOffset,
  type PreviewSource,
} from './historyImagePreviewSource';
import { NavigationOverlay, NavigationOverlayHost } from './NavigationOverlay';
import { MessageToast } from './MessageToast';
import { useTheme } from '@/hooks/useTheme';
import { darkColors } from '@/theme/colors';
import { useMessageStore } from '@/stores/messageStore';
import { useTransferQueueStore } from '@/stores/transferQueueStore';
import { getHistoryTransferQueue } from '@/services/history/HistoryTransferQueue';
import { TransferIndicator, currentTransfer, recordSummaryLabel } from './TransferIndicator';
import { getProfileId } from '@/utils';
import { HistorySyncStatus, type HistoryItem } from '@/types/clipboard';

type ItemAction = (item: HistoryItem) => void;
interface Props {
  children?: React.ReactNode;
  images: HistoryItem[];
  initialHash: string;
  initialSource: PreviewSource | null;
  previewOffset?: PreviewOffset;
  measureSource: (hash: string, offset?: number) => PreviewSource | null;
  onClose: () => void;
  onDelete?: ItemAction;
  onStar?: ItemAction;
  onEdit?: ItemAction;
  onSave: ItemAction;
  onShare: ItemAction;
  onCopy?: ItemAction;
  onUpload?: ItemAction;
  onDownload?: ItemAction;
}

/** 当前历史分类中的图片浏览器。底栏操作始终作用于当前可见图片。 */
export function HistoryImageViewer({
  children,
  images,
  initialHash,
  initialSource,
  measureSource,
  previewOffset,
  onClose,
  onDelete,
  onStar,
  onEdit,
  onSave,
  onShare,
  onCopy,
  onUpload,
  onDownload,
}: Props) {
  const [controlsVisible, setControlsVisible] = useState(true);
  const toggleControls = useCallback(() => setControlsVisible((visible) => !visible), []);
  const [{ width, height: pageHeight }, setViewport] = useState({ width: 0, height: 0 });
  const dismissY = useSharedValue(0);
  const progress = useSharedValue(0);
  const source = useSharedValue(initialSource);
  const returnTarget = useSharedValue<PreviewSource | null>(null);
  const fadeStart = useSharedValue(0);
  const pageStyle = useAnimatedStyle(() => ({
    opacity: fadeStart.value > 0 ? progress.value / fadeStart.value : 1,
  }));
  const closing = useRef(false);
  const fadeReturn = useCallback(() => {
    'worklet';
    if (returnTarget.value) {
      // 保留最后可见的裁切框。直接清空 source 会让图片跳回全屏。
      returnTarget.value = null;
      fadeStart.value = progress.value;
    }
  }, [returnTarget, fadeStart, progress]);
  useLayoutEffect(() => {
    // 历史数据变化可能引起列表锚点补偿，旧位置和滚动量已不能推算新落点。
    if (closing.current && previewOffset) {
      scheduleOnUI(fadeReturn);
    }
  }, [images, previewOffset, fadeReturn]);
  useAnimatedReaction(
    () => previewOffset?.value,
    (offset) => {
      const target = returnTarget.value;
      if (!target || offset === undefined) {
        return;
      }
      const next = offset === null ? null : scrolledPreviewSource(target, offset);
      if (next) {
        source.value = next;
      } else {
        fadeReturn();
      }
    }
  );
  const started = useRef(false);
  const [phase, setPhase] = useState<'opening' | 'open' | 'closing'>('opening');
  const markOpen = useCallback(() => {
    if (!closing.current) {
      setPhase('open');
    }
  }, []);
  useEffect(() => {
    if (pageHeight > 0 && !started.current && !closing.current) {
      started.current = true;
      progress.value = withTiming(1, { duration: 300 }, (finished) => {
        if (finished) {
          scheduleOnRN(markOpen);
        }
      });
    }
  }, [pageHeight, progress, markOpen]);

  const fadeStyle = useAnimatedStyle(() => ({
    opacity:
      progress.value * (1 - clamp(Math.abs(dismissY.value) / Math.max(1, pageHeight * 0.5), 0, 1)),
  }));
  const {
    list,
    item,
    activeIndex,
    trackPageScroll,
    onContentSizeChange,
    isCurrentPageSettled,
    pageGestures,
  } = useHistoryImagePager(images, initialHash, width);
  const { sensor } = useAnimatedSensor(SensorType.GRAVITY, { interval: 100 });
  const turns = useSharedValue(0);
  const orientation = useSharedValue(0);
  const thumbnailTurns = useSharedValue(0);
  useAnimatedReaction(
    () => sensor.value,
    ({ x, y }) => {
      const next = imageQuarterTurn(x, y, orientation.value);
      if (next !== orientation.value) {
        orientation.value = next;
        turns.value = withTiming(nearestQuarterTurn(turns.value, next), { duration: 300 });
      }
    }
  );
  const insets = useSafeAreaInsets();
  const {
    theme: { colors, isDark },
  } = useTheme();
  const scheme = isDark ? 'dark' : 'light';
  const themedBackground = isDark ? colors.surface : colors.background;
  const backgroundColor = controlsVisible ? themedBackground : darkColors.background;
  const android = Platform.OS === 'android';
  const { t } = useTranslation();
  const { message, clearMessage } = useMessageStore();
  const [missingImages, setMissingImages] = useState(() => new Set<HistoryItem>());
  const deleteVisibleImage = () => {
    if (item && isCurrentPageSettled()) {
      onDelete?.(item);
    }
  };
  const available = !!item?.fileUri && !missingImages.has(item);
  const canDownload =
    !!onDownload &&
    !!item?.hasData &&
    item.syncStatus !== HistorySyncStatus.LocalOnly &&
    !available;
  const pendingSaves = useRef(new Set<string>());
  const [savingFiles, setSavingFiles] = useState<ReadonlySet<string>>(() => new Set());
  const saveDisabled = !!item?.fileUri && savingFiles.has(item.fileUri);
  const saveImage = async () => {
    const uri = item?.fileUri;
    if (!uri || pendingSaves.current.has(uri)) {
      return;
    }
    pendingSaves.current.add(uri);
    setSavingFiles(new Set(pendingSaves.current));
    try {
      await onSave(item);
    } finally {
      pendingSaves.current.delete(uri);
      setSavingFiles(new Set(pendingSaves.current));
    }
  };
  const closePreview = () => {
    if (closing.current) {
      return;
    }
    closing.current = true;
    setPhase('closing');
    thumbnailTurns.value = nearestQuarterTurn(turns.value, 0);
    const offset = previewOffset?.value;
    const target = item && offset !== null ? measureSource(item.profileHash, offset) : null;
    source.value = target;
    returnTarget.value = target;
    progress.value = withTiming(0, { duration: 260 }, (finished) => {
      if (finished) {
        scheduleOnRN(onClose);
      }
    });
  };
  const profileId = item && getProfileId(item.type, item.profileHash);
  const tasks = useTransferQueueStore((state) => state.tasks);
  const transfer = currentTransfer(tasks, profileId);
  const attemptedDownload = useRef<string | null>(null);
  useEffect(() => {
    if (!compareHash(attemptedDownload.current, profileId)) {
      attemptedDownload.current = null;
    }
    if (!item || !profileId || !canDownload || !onDownload || closing.current) {
      return;
    }
    if (compareHash(attemptedDownload.current, profileId)) {
      return;
    }
    // 点开或翻到缺图即请求附件；网络偏好只控制列表预取。取消后由用户决定是否重试。
    attemptedDownload.current = profileId;
    const alreadyQueued = useTransferQueueStore
      .getState()
      .tasks.some(
        (task) =>
          compareHash(task.profileId, profileId) &&
          task.type === 'download' &&
          (task.status === 'pending' || task.status === 'running' || task.status === 'waitForRetry')
      );
    if (!alreadyQueued) {
      onDownload(item);
    }
  }, [item, profileId, canDownload, onDownload]);
  const button = (
    label: string,
    Icon: typeof EditIcon,
    press: () => void,
    selected?: boolean,
    disabled = false
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={() => {
        if (isCurrentPageSettled()) {
          press();
        }
      }}
      style={({ pressed }) => [styles.button, (pressed || disabled) && styles.disabledButton]}
    >
      <Icon
        width={21}
        height={21}
        stroke={selected ? colors.recordFavorite : colors.recordInk}
        fill={selected ? colors.recordFavorite : 'none'}
      />
    </Pressable>
  );
  const options: MenuAction[] = [];
  if (available && onCopy) {
    options.push({ id: 'copy', title: t('common.copy') });
  }
  if (available && onUpload && !transfer && item.syncStatus !== HistorySyncStatus.Synced) {
    options.push({ id: 'upload', title: t('clipboard.upload') });
  }
  if (onDelete) {
    options.push({ id: 'delete', title: t('common.delete'), attributes: { destructive: true } });
  }
  const glass = !android && isLiquidGlassAvailable();
  const material = { backgroundColor: colors.recordGlass };
  const panel = glass || android ? null : material;
  const syncStatus = onUpload || onDownload ? item?.syncStatus : undefined;
  const position = [
    images.length > 1 ? activeIndex + 1 + ' / ' + images.length : '',
    recordSummaryLabel(t, syncStatus, !!item?.hasData && !available, transfer),
  ]
    .filter(Boolean)
    .join(' · ');
  const label = item?.title || item?.text || item?.dataName || t('common.typeImage');

  return (
    <NavigationOverlay
      onRequestClose={closePreview}
      allowBackgroundInteraction={phase === 'closing'}
    >
      {/* 详情面板覆盖当前预览，关闭时保留当前页和缩放位置。 */}
      <SafeAreaInsetsContext.Provider value={insets}>
        <NavigationOverlayHost>
          <GestureHandlerRootView
            pointerEvents={phase === 'open' ? 'auto' : 'none'}
            onAccessibilityEscape={closePreview}
            style={styles.screen}
          >
            {phase !== 'closing' && (
              <StatusBar
                hidden={!controlsVisible}
                barStyle={isDark ? 'light-content' : 'dark-content'}
              />
            )}
            <Animated.View
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, { backgroundColor }, fadeStyle]}
            />
            <View
              style={styles.screen}
              onLayout={({ nativeEvent: { layout } }) =>
                setViewport({ width: layout.width, height: layout.height })
              }
            >
              {width > 0 && pageHeight > 0 && (
                <GestureDetector gesture={pageGestures.pager}>
                  <Animated.FlatList
                    style={pageStyle}
                    onScroll={trackPageScroll}
                    scrollEventThrottle={16}
                    ref={list}
                    contentInsetAdjustmentBehavior="never"
                    automaticallyAdjustContentInsets={false}
                    key={width}
                    data={images}
                    horizontal
                    pagingEnabled
                    directionalLockEnabled
                    showsHorizontalScrollIndicator={false}
                    initialScrollIndex={Math.max(0, activeIndex)}
                    initialNumToRender={1}
                    windowSize={3}
                    keyExtractor={(image) => image.profileHash}
                    getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
                    onContentSizeChange={onContentSizeChange}
                    renderItem={({ item: image, index }) => (
                      <HistoryImagePage
                        gestures={pageGestures}
                        item={image}
                        width={width}
                        height={pageHeight}
                        dismissY={dismissY}
                        progress={progress}
                        source={source}
                        onClose={closePreview}
                        turns={turns}
                        thumbnailTurns={thumbnailTurns}
                        pageIndex={index}
                        onToggleControls={toggleControls}
                        onError={(failed) => {
                          if (!hasImageAttachment(failed)) {
                            setMissingImages((previous) => new Set(previous).add(failed));
                          }
                        }}
                      />
                    )}
                  />
                </GestureDetector>
              )}
            </View>
            {controlsVisible && (
              <>
                <Animated.View
                  pointerEvents="none"
                  style={[
                    styles.statusBackdrop,
                    {
                      paddingTop: insets.top + 5,
                      paddingLeft: insets.left + 20,
                      paddingRight: insets.right + 20,
                    },
                    fadeStyle,
                  ]}
                >
                  <Svg style={StyleSheet.absoluteFill} width="100%" height="100%">
                    <Defs>
                      <LinearGradient id="shade" x1="0" y1="0" x2="0" y2="100%">
                        <Stop offset="0" stopColor={backgroundColor} stopOpacity={0.94} />
                        <Stop offset="0.67" stopColor={backgroundColor} stopOpacity={0.74} />
                        <Stop offset="1" stopColor={backgroundColor} stopOpacity={0} />
                      </LinearGradient>
                    </Defs>
                    <Rect width="100%" height="100%" fill="url(#shade)" />
                  </Svg>
                  <Text style={[styles.name, { color: colors.recordInk }]} numberOfLines={1}>
                    {label}
                  </Text>
                  {!!position && (
                    <Text style={[styles.position, { color: colors.recordSecondary }]}>
                      {position}
                    </Text>
                  )}
                </Animated.View>
                <Animated.View pointerEvents="box-none" style={[styles.bottomOverlay, fadeStyle]}>
                  <MessageToast message={message} onMessageShown={clearMessage} />
                  <View
                    style={[
                      styles.toolbar,
                      android && material,
                      {
                        paddingLeft: insets.left + 14,
                        paddingRight: insets.right + 14,
                        paddingBottom: insets.bottom + 8,
                      },
                    ]}
                  >
                    <GlassView colorScheme={scheme} style={[styles.back, panel]}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t('common.close')}
                        style={styles.back}
                        onPress={closePreview}
                      >
                        <ChevronLeft stroke={colors.recordInk} width={25} height={25} />
                      </Pressable>
                    </GlassView>
                    {item && (
                      <GlassView colorScheme={scheme} style={[styles.actions, panel]}>
                        {available && button(t('clipboard.share'), Share, () => onShare(item))}
                        {onStar &&
                          button(
                            t('history.tabStarred'),
                            StarIcon,
                            () => onStar(item),
                            item.starred
                          )}
                        {onEdit && button(t('common.edit'), EditIcon, () => onEdit(item))}
                        {profileId && transfer && (onDownload || onUpload) ? (
                          <TransferIndicator
                            task={transfer}
                            onCancel={() =>
                              getHistoryTransferQueue().cancelTask(profileId, transfer.type)
                            }
                          />
                        ) : available ? (
                          button(t('clipboard.save'), Download, saveImage, undefined, saveDisabled)
                        ) : (
                          canDownload &&
                          onDownload &&
                          button(t('clipboard.download'), DownloadCloud, () => onDownload(item))
                        )}
                        {!!options.length && (
                          <MenuView
                            key={item.profileHash}
                            actions={options}
                            themeVariant={scheme}
                            {...({
                              accessible: true,
                              accessibilityRole: 'button',
                              accessibilityLabel: t('common.moreOptions'),
                            } as const)}
                            onPressAction={({ nativeEvent }) => {
                              if (!isCurrentPageSettled()) {
                                return;
                              }
                              switch (nativeEvent.event) {
                                case 'delete':
                                  deleteVisibleImage();
                                  break;
                                case 'copy':
                                  onCopy?.(item);
                                  break;
                                case 'upload':
                                  onUpload?.(item);
                                  break;
                              }
                            }}
                          >
                            <View pointerEvents="none" style={styles.more}>
                              <MoreHorizontal stroke={colors.recordInk} width={23} height={23} />
                            </View>
                          </MenuView>
                        )}
                      </GlassView>
                    )}
                  </View>
                </Animated.View>
              </>
            )}
          </GestureHandlerRootView>
          {children}
        </NavigationOverlayHost>
      </SafeAreaInsetsContext.Provider>
    </NavigationOverlay>
  );
}
const styles = StyleSheet.create({
  screen: { flex: 1 },
  statusBackdrop: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    alignItems: 'center',
    paddingBottom: 28,
    gap: 4,
  },
  name: { fontSize: 16, fontWeight: '600' },
  position: { fontSize: 12, fontVariant: ['tabular-nums'] },
  bottomOverlay: { position: 'absolute', bottom: 0, left: 0, right: 0 },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 8,
    justifyContent: 'center',
    gap: 12,
  },
  back: {
    width: 50,
    height: 50,
    borderRadius: 25,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  actions: {
    flexDirection: 'row',
    flexShrink: 1,
    alignItems: 'center',
    justifyContent: 'space-evenly',
    height: 52,
    paddingHorizontal: 4,
    borderRadius: Platform.OS === 'android' ? 0 : 26,
    overflow: 'hidden',
  },
  button: {
    width: 56,
    minWidth: 44,
    flexShrink: 1,
    height: 50,
    alignItems: 'center',
    justifyContent: 'center',
  },
  more: { width: 45, height: 50, alignItems: 'center', justifyContent: 'center' },
  disabledButton: { opacity: 0.45 },
});

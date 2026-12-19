import type { TFunction } from 'i18next';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import { formatFileSize } from '@/utils';
import { compareHash } from '@/utils/clipboard/profileId';
import { HistorySyncStatus } from '@/types/clipboard';
import type { TransferTask } from '@/services/history/HistoryTransferQueue';

export function currentTransfer(tasks: TransferTask[], profileId?: string) {
  return tasks.find(
    (task) =>
      compareHash(task.profileId, profileId) &&
      ['running', 'pending', 'waitForRetry'].includes(task.status)
  );
}
type Progress = Pick<TransferTask, 'type' | 'status' | 'progress' | 'bytesTransferred'>;
/** 进度未知时，第一批数据到达前只显示方向，之后显示已传输大小。 */
export function transferLabel(t: TFunction, task: Progress, includeDirection = false) {
  if (task.status !== 'running') {
    return task.status === 'waitForRetry'
      ? t('transfer.statusWaitForRetry')
      : t('transfer.statusPending');
  }
  const upload = task.type === 'upload';
  const unknown = task.progress < 0;
  if (unknown && !task.bytesTransferred) {
    return t(upload ? 'history.uploading' : 'history.downloading');
  }
  const progress = unknown
    ? formatFileSize(task.bytesTransferred)
    : Math.round(Math.min(100, task.progress)) + '%';
  return includeDirection
    ? t(upload ? 'history.uploadingProgress' : 'history.downloadingProgress', { progress })
    : progress;
}

/** 列表和预览只显示一个状态，传输任务和缺失的附件优先于记录同步状态。 */
export function recordSummaryLabel(
  t: TFunction,
  syncStatus: HistorySyncStatus | undefined,
  missing: boolean,
  task?: Progress
) {
  if (task) {
    return transferLabel(t, task, true);
  }
  if (missing) {
    return t('history.syncStatusNotDownloaded');
  }
  return syncLabel(t, syncStatus);
}

function syncLabel(t: TFunction, syncStatus?: HistorySyncStatus) {
  switch (syncStatus) {
    case HistorySyncStatus.Synced:
      return t('history.syncStatusSynced');
    case HistorySyncStatus.LocalOnly:
      return t('history.syncStatusLocalOnly');
    case HistorySyncStatus.NeedSync:
      return t('history.syncStatusPending');
    default:
      return '';
  }
}

/** 详情页分别显示记录同步状态和本机附件可用性。 */
export function recordStatusLabel(
  t: TFunction,
  syncStatus: HistorySyncStatus | undefined,
  missing: boolean
) {
  return [syncLabel(t, syncStatus), missing && t('history.syncStatusNotDownloaded')]
    .filter(Boolean)
    .join(' · ');
}

/** 历史列表和详情页共用单行进度，点击可取消传输。 */
export function TransferProgressButton({
  task,
  onCancel,
}: {
  task: Progress;
  onCancel: () => void;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  const label = transferLabel(t, task);
  const running = task.status === 'running';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t(
        task.type === 'upload' ? 'history.cancelUpload' : 'history.cancelDownload'
      )}
      accessibilityValue={{ text: label }}
      onPress={onCancel}
      style={styles.progressAction}
    >
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        style={[
          styles.progressText,
          running && task.progress >= 0 && styles.rowPercent,
          { color: running ? c.controlAccent : c.recordSecondary },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** 队列采用百分制；未知长度显示实际已接收的字节数。 */
export function TransferIndicator({
  task,
  onCancel,
  inline = false,
  labelOverride,
}: {
  task: Progress;
  onCancel?: () => void;
  inline?: boolean;
  labelOverride?: string;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const { t } = useTranslation();
  const upload = task.type === 'upload';
  const waiting = task.status !== 'running';
  const percent = Math.min(100, Math.max(0, task.progress));
  const known = !waiting && task.progress >= 0;
  const label = transferLabel(t, task);
  const color = waiting ? c.textSecondary : c.controlAccent;
  const icon = waiting
    ? 'M14 8v6l4 2'
    : upload
      ? 'M14 20V8M9 13L14 8L19 13'
      : 'M14 8v12M9 15L14 20L19 15';
  return (
    <Pressable
      accessibilityRole={onCancel ? 'button' : 'progressbar'}
      disabled={!onCancel}
      accessibilityLabel={
        onCancel
          ? t(upload ? 'history.cancelUpload' : 'history.cancelDownload')
          : t(upload ? 'clipboard.upload' : 'clipboard.download')
      }
      accessibilityValue={{ text: label }}
      onPress={onCancel}
      style={[styles.transfer, inline && styles.inline]}
    >
      <View pointerEvents="none">
        <Svg width={26} height={26} viewBox="0 0 28 28" fill="none">
          <Circle
            cx={14}
            cy={14}
            r={12}
            stroke={color}
            strokeWidth={2}
            opacity={waiting ? 0.6 : 0.2}
          />
          {!waiting && (
            <Circle
              cx={14}
              cy={14}
              r={12}
              stroke={color}
              strokeWidth={2}
              strokeDasharray={known ? [76, 76] : [3, 4]}
              strokeDashoffset={known ? 76 * (1 - percent / 100) : 0}
              transform="rotate(-90 14 14)"
            />
          )}
          <Path
            d={icon}
            stroke={color}
            strokeWidth={1.9}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      </View>
      <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.percent, { color }]}>
        {labelOverride ?? label}
      </Text>
      {inline && !labelOverride && <Text style={{ color }}>{t('common.cancel')}</Text>}
    </Pressable>
  );
}
const styles = StyleSheet.create({
  progressAction: {
    minHeight: 44,
    minWidth: 48,
    maxWidth: 82,
    paddingHorizontal: 4,
    justifyContent: 'center',
    alignItems: 'center',
  },
  progressText: { fontVariant: ['tabular-nums'], fontSize: 13, fontWeight: '600' },
  rowPercent: { fontSize: 15 },
  transfer: {
    minHeight: 46,
    minWidth: 48,
    maxWidth: 74,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 4,
  },
  inline: { flexDirection: 'row', maxWidth: '100%', gap: 9 },
  percent: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
});

import { useEffect, useReducer } from 'react';
import type { TFunction } from 'i18next';

const minute = 60_000;

function describeTime(
  t: TFunction,
  timestamp: number | undefined,
  now: number,
  source: 'home' | 'history'
): { label: string; nextChange?: number } {
  if (timestamp == null) {
    return { label: source === 'home' ? t('common.timeJustNow') : '' };
  }

  const minutes = Math.floor((now - timestamp) / minute);
  if (minutes >= 0 && minutes < 60) {
    return {
      label: minutes === 0 ? t('common.timeJustNow') : t('common.timeMinutesAgo', { minutes }),
      nextChange: timestamp + (minutes + 1) * minute,
    };
  }

  const date = new Date(timestamp);
  const label =
    String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
  if (source === 'history') {
    return { label };
  }

  // 首页没有历史列表的日期分组，跨日后补上日期。
  if (date.toDateString() === new Date(now).toDateString()) {
    return { label, nextChange: date.setHours(24, 0, 0, 0) };
  }
  return {
    label: date.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }),
  };
}

/** 按记录时间的下一次显示变化安排刷新，满一小时后历史行停止计时。 */
export function useClipboardTime(
  t: TFunction,
  timestamp: number | undefined,
  source: 'home' | 'history'
) {
  const [tick, refresh] = useReducer((value: number) => value + 1, 0);
  const { label, nextChange } = describeTime(t, timestamp, Date.now(), source);
  useEffect(() => {
    if (nextChange === undefined) {
      return;
    }
    // 原生计时器可能提前触发，此时即使目标时间不变也要重新安排刷新。
    const timer = setTimeout(refresh, Math.max(1, nextChange - Date.now()));
    return () => clearTimeout(timer);
  }, [nextChange, tick]);
  return label;
}

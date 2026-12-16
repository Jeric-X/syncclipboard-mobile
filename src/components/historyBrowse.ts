import type { HistoryItem } from '@/types/clipboard';
import { normalizeHistoryMetadata } from '@/services/history/historyMetadata';

export const scopes = ['any', 'title', 'body', 'filename', 'tags'] as const;
export type BrowseFilter = {
  query: string;
  scope: (typeof scopes)[number];
  tags: string[];
  untagged: boolean;
  starred: boolean;
  days: number;
};
export const blankFilter: BrowseFilter = {
  query: '',
  scope: 'any',
  tags: [],
  untagged: false,
  starred: false,
  days: 0,
};

export function isLink(item: Pick<HistoryItem, 'type' | 'text'>) {
  return item.type === 'Text' && /^https?:\/\/[^\s]+$/i.test(item.text?.trim());
}
export function displayContent(item: HistoryItem) {
  return item.type === 'Text' ? item.text : item.text || item.dataName || '';
}
export function startOfDay(timestamp: number) {
  const d = new Date(timestamp);
  return d.setHours(0, 0, 0, 0);
}

/** 对首屏和后续同步的记录使用同一组条件。每个关键词均须命中，标签之间取并集。 */
export function browseHistory(items: HistoryItem[], f: BrowseFilter, now = Date.now()) {
  const words = f.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const since = new Date(startOfDay(now));
  since.setDate(since.getDate() - f.days + 1);
  const all = items.filter((item) => {
    if (item.isDeleted || (f.starred && !item.starred)) {
      return false;
    }
    if (f.days && item.timestamp < since.getTime()) {
      return false;
    }
    if (f.untagged && item.tags?.length) {
      return false;
    }
    if (f.tags.length && !item.tags?.some((tag) => f.tags.includes(tag))) {
      return false;
    }
    if (!words.length) {
      return true;
    }
    const fields = {
      title: item.title ?? '',
      body: item.type === 'Text' ? item.text : '',
      filename: item.type === 'Text' ? '' : [item.text, item.dataName].join(' '),
      tags: item.tags?.join(' ') ?? '',
      any: [
        item.title,
        item.text,
        item.type === 'Text' ? '' : item.dataName,
        ...(item.tags ?? []),
      ].join(' '),
    };
    const value = (fields[f.scope] ?? '').toLowerCase();
    return words.every((word) => value.includes(word));
  });
  const pages: Record<string, HistoryItem[]> = { all, Text: [], Link: [], Image: [], File: [] };
  for (const item of all) {
    if (item.type === 'Text') {
      pages[isLink(item) ? 'Link' : 'Text'].push(item);
    } else if (item.type === 'Image') {
      pages.Image.push(item);
    } else {
      pages.File.push(item);
    }
  }
  return pages;
}

/** 只写入用户改动的字段；批量操作始终保留各条记录原有的其他标签。 */
export function editTags(
  existing: readonly string[] | undefined,
  add: readonly string[],
  remove: readonly string[]
) {
  const retained = (existing ?? []).filter((tag) => !remove.includes(tag));
  return normalizeHistoryMetadata({ tags: [...retained, ...add] }).tags!;
}

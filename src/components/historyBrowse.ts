import type { HistoryItem } from '@/types/clipboard';

export const scopes = ['any', 'title', 'body', 'filename', 'tags'] as const;
export type BrowseFilter = {
  query: string;
  scope: (typeof scopes)[number];
  tags: string[];
  untagged: boolean;
  starred: boolean;
};
export const blankFilter: BrowseFilter = {
  query: '',
  scope: 'any',
  tags: [],
  untagged: false,
  starred: false,
};

/** 首页和历史记录共用链接提取规则，排除 Markdown 链接的外层括号。 */
export function extractLink(text: string) {
  return text.match(/https?:\/\/[^\s<>"'()\]\[{}]+/i)?.[0] ?? null;
}

export function isLink(item: Pick<HistoryItem, 'type' | 'text'>) {
  return item.type === 'Text' && /^https?:\/\/[^\s]+$/i.test(item.text?.trim());
}
export function displayContent(item: HistoryItem) {
  return item.type === 'Text' ? item.text : item.text || item.dataName || '';
}

/** 长文本优先使用记录中的全文长度，否则按可用文本的 Unicode 码点计数。 */
export function historyTextLength(item: HistoryItem): number {
  if (item.hasData && item.size != null && item.size > 0) {
    return item.size;
  }
  const text = item.text ?? '';
  let count = text.length;
  for (let i = 0; i < text.length; i++) {
    if ((text.codePointAt(i) ?? 0) > 0xffff) {
      count--;
      i++;
    }
  }
  return count;
}

export function startOfDay(timestamp: number) {
  const d = new Date(timestamp);
  return d.setHours(0, 0, 0, 0);
}

/** 对首屏和后续同步的记录使用同一组条件。每个关键词均须命中，标签之间取并集。 */
export function browseHistory(items: HistoryItem[], f: BrowseFilter) {
  const words = f.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const all = items.filter((item) => {
    if (item.isDeleted || (f.starred && !item.starred)) {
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
      pages.Text.push(item);
      if (isLink(item)) {
        pages.Link.push(item);
      }
    } else if (item.type === 'Image') {
      pages.Image.push(item);
    } else {
      pages.File.push(item);
    }
  }
  return pages;
}

/** 固定顺序独立于当前筛选，暂时没有对应记录的标签只隐藏、不丢失顺序。 */
export function groupFilterTags(
  tags: readonly string[],
  selected: readonly string[],
  order: readonly string[],
  query: string
) {
  const all = new Set([...tags, ...selected]);
  const needle = query.trim().toLowerCase();
  const matches = (name: string) => name.toLowerCase().includes(needle);
  const pinned = order.filter((name) => all.has(name) && matches(name));
  const fixed = new Set(order);
  const rest = [...all].filter((name) => !fixed.has(name) && matches(name)).sort();
  return { pinned, rest };
}

/** before 为 null 时放到末尾，undefined 表示从固定区移出。 */
export function placePinnedTag(
  order: readonly string[],
  name: string,
  before: string | null | undefined
) {
  if (name === before) {
    return order;
  }
  const next = order.filter((tag) => tag !== name);
  if (before !== undefined) {
    const index = before === null ? -1 : next.indexOf(before);
    next.splice(index < 0 ? next.length : index, 0, name);
  }
  return next;
}

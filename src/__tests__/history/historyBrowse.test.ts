import {
  blankFilter,
  groupFilterTags,
  placePinnedTag,
  browseHistory,
  extractLink,
  startOfDay,
} from '@/components/historyBrowse';
import { editTags } from '@/services/history/historyMetadata';
import { createHistoryItem } from '@/types/clipboard';
const now = new Date(2026, 11, 17, 10).getTime();
const text = createHistoryItem({
  profileHash: 'aa',
  type: 'Text',
  timestamp: now,
  hasData: false,
  title: 'Design brief',
  text: 'Review tomorrow',
  tags: ['ui', 'work'],
  starred: true,
});
const photo = createHistoryItem({
  profileHash: 'bb',
  type: 'Image',
  timestamp: startOfDay(now) - 1,
  hasData: true,
  text: '',
  dataName: 'Lake.HEIC',
  tags: ['travel'],
});
const link = { ...text, profileHash: 'cc', text: 'https://example.com/demo', tags: undefined };
const rows = [text, photo, link];
it('从 Markdown 链接中取出可直接打开的地址', () => {
  expect(extractLink('[demo](https://example.com/demo)')).toBe(link.text);
});
it('多词跨标题、正文、标签，限定范围后仅匹配指定字段', () => {
  expect(browseHistory(rows, { ...blankFilter, query: 'design REVIEW ui' }).all).toEqual([text]);
  expect(browseHistory(rows, { ...blankFilter, query: 'review', scope: 'title' }).all).toEqual([]);
  expect(browseHistory(rows, { ...blankFilter, query: 'heic', scope: 'filename' }).Image).toEqual([
    photo,
  ]);
  expect(browseHistory(rows, { ...blankFilter, query: 'heic', scope: 'body' }).all).toEqual([]);
});
it('标签并集与收藏叠加，同步更新后立即移出结果', () => {
  const filter = { ...blankFilter, tags: ['travel', 'ui'] };
  expect(browseHistory(rows, filter).all).toEqual([text, photo]);
  expect(browseHistory(rows, { ...filter, starred: true }).all).toEqual([text]);
  expect(
    browseHistory([{ ...text, tags: ['other'] }, photo, link], { ...filter, starred: true }).all
  ).toEqual([]);
  expect(browseHistory(rows, { ...blankFilter, untagged: true }).Link).toEqual([link]);
  expect(browseHistory(rows, blankFilter).Text).toEqual([text, link]);
});
it('增删标签保留各记录其他标签，遵循存储层约束', () => {
  expect(editTags(text.tags, [' travel ', 'ui'], ['work'])).toEqual(['travel', 'ui']);
  expect(editTags(undefined, ['tag'], [])).toEqual(['tag']);
  expect(() => editTags([], ['x'.repeat(65)], [])).toThrow();
});

it('点选、取消与搜索不会移动筛选标签，暂时不可用的固定标签保留原顺序', () => {
  const tags = ['alpha', 'bravo', 'charlie', 'delta'];
  const order = ['delta', 'other', 'bravo'];
  const expected = { pinned: ['delta', 'bravo'], rest: ['alpha', 'charlie'] };
  expect(groupFilterTags(tags, [], order, '')).toEqual(expected);
  expect(groupFilterTags(tags, ['charlie', 'bravo'], order, '')).toEqual(expected);
  expect(groupFilterTags(tags, ['alpha'], order, ' BR ')).toEqual({ pinned: ['bravo'], rest: [] });
  expect(groupFilterTags(tags, ['other'], order, '').pinned).toEqual(order);
});
it('长按固定标签支持前移、后移、取消固定及重复放置', () => {
  const order = ['一', '二', '三'];
  expect(placePinnedTag([], '一', null)).toEqual(['一']);
  expect(placePinnedTag(order, '三', '一')).toEqual(['三', '一', '二']);
  expect(placePinnedTag(order, '一', '三')).toEqual(['二', '一', '三']);
  expect(placePinnedTag(order, '一', null)).toEqual(['二', '三', '一']);
  expect(placePinnedTag(order, '二', '二')).toEqual(order);
  expect(placePinnedTag(order, '二', undefined)).toEqual(['一', '三']);
  expect(order).toEqual(['一', '二', '三']);
});

import type { TFunction } from 'i18next';
import { isLocalFileReady, type HistoryItem } from '@/types/clipboard';
import { extractLink } from './historyBrowse';

type ItemAction = (item: HistoryItem) => void;

export interface HistoryContentHandlers {
  onWordPick?: (text: string) => void;
  onOpenLink?: (url: string) => void;
  onCopy?: ItemAction;
  onShare: ItemAction;
  onOpen?: ItemAction;
  onSave?: ItemAction;
}

const icons = {
  wordPick: 'cut-outline',
  copy: 'copy-outline',
  openLink: 'link-outline',
  share: 'share-outline',
  open: 'open-outline',
  save: 'download-outline',
} as const;

export type HistoryActionId = keyof typeof icons;

/** 长按菜单与详情共用内容操作，上传下载由各自的进度控件管理。 */
export function historyContentActions(
  t: TFunction,
  item: HistoryItem,
  { onWordPick, onOpenLink, onCopy, onShare, onOpen, onSave }: HistoryContentHandlers
) {
  const action = (id: HistoryActionId, onPress: () => void) => ({
    id,
    label: t(id === 'copy' ? 'common.copy' : `clipboard.${id}`),
    icon: icons[id],
    onPress,
  });
  const actions = [];
  const text = item.type === 'Text';
  if (text && item.text) {
    if (onWordPick) {
      actions.push(action('wordPick', () => onWordPick(item.text)));
    }
    const url = extractLink(item.text);
    if (url && onOpenLink) {
      actions.push(action('openLink', () => onOpenLink(url)));
    }
  }
  if (!isLocalFileReady(item)) {
    return actions;
  }
  const canCopy = text || item.type === 'Image';
  if (canCopy && onCopy) {
    actions.push(action('copy', () => onCopy(item)));
  }
  if (item.type !== 'Group') {
    actions.push(action('share', () => onShare(item)));
  }
  if (!text && item.fileUri) {
    if (item.type === 'File' && onOpen) {
      actions.push(action('open', () => onOpen(item)));
    }
    if (onSave) {
      actions.push(action('save', () => onSave(item)));
    }
  }
  return actions;
}

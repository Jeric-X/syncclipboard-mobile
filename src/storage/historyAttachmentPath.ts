import type { HistoryItem } from '../types/clipboard';
import { HISTORY_BASE_DIR } from '../utils/fileStorage';

/** 保留结尾分隔符，避免把同名前缀的其他目录识别成历史目录。 */
export function historyDirectoryUri(): string {
  return `${HISTORY_BASE_DIR.uri}/`.replace(/\/+$/, '/');
}

function validRelativePath(path: string): boolean {
  // 保留 URI 编码中的文件名字符，排除会被 URL 解析器解释为分隔符或忽略的原始字符。
  if (/[\\?#\u0000-\u001f]/.test(path) || path.endsWith(' ')) {
    return false;
  }
  return path.split('/').every((segment) => {
    try {
      const name = decodeURIComponent(segment);
      return !!name && name !== '.' && name !== '..' && !/[/\u0000]/.test(name);
    } catch {
      return false;
    }
  });
}

function storedPath(uri: string | undefined, root: string): string | undefined {
  if (typeof uri !== 'string') {
    return undefined;
  }
  let relative: string;
  if (uri.startsWith(root)) {
    relative = uri.slice(root.length);
  } else if (uri.startsWith('/')) {
    try {
      const directory = decodeURIComponent(root.replace(/^file:\/\//, ''));
      if (!uri.startsWith(directory)) {
        return uri;
      }
      relative = uri.slice(directory.length).split('/').map(encodeURIComponent).join('/');
    } catch {
      return uri;
    }
  } else {
    return uri;
  }
  return validRelativePath(relative) && !hasScheme(relative) ? relative : uri;
}

function hasScheme(uri: string): boolean {
  return /^[a-z][a-z\d+.-]*:/i.test(uri);
}

/** 仅将历史目录里的文件写成可还原的相对路径。 */
export function serializeHistoryItem(item: HistoryItem, root: string, original?: string): string {
  const fileUri = storedPath(item.fileUri, root);
  if (fileUri === item.fileUri) {
    return original ?? JSON.stringify(item);
  }
  return JSON.stringify({ ...item, fileUri });
}

/** 同时返回业务对象和用于比较的快照，避免在读取时改写旧绝对路径。 */
export function deserializeHistoryItem(payload: string, root: string) {
  const item = JSON.parse(payload) as HistoryItem;
  const path = item.fileUri;
  if (typeof path !== 'string' && path !== undefined) {
    delete item.fileUri;
    return { item, snapshot: JSON.stringify(item) };
  }
  if (path && !path.startsWith('/') && !hasScheme(path)) {
    if (!validRelativePath(path)) {
      delete item.fileUri;
      return { item, snapshot: JSON.stringify(item) };
    }
    item.fileUri = root + path;
    return { item, snapshot: payload };
  }
  return { item, snapshot: serializeHistoryItem(item, root, payload) };
}

import { File, type Directory } from 'expo-file-system';

/** 返回可访问的文件。相对路径以调用方传入的目录为基准。 */
export function getExistingFile(
  path: string | File | null | undefined,
  base?: Directory
): File | undefined {
  if (!path) {
    return undefined;
  }
  try {
    let file: File;
    if (typeof path !== 'string') {
      file = path;
    } else if (path.startsWith('/')) {
      file = new File('file:///', path);
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(path)) {
      file = new File(path);
    } else if (base) {
      file = new File(base, path);
    } else {
      return undefined;
    }
    return file.exists ? file : undefined;
  } catch {
    return undefined;
  }
}

import { AsyncSemaphore, throwIfAborted } from '@/utils/async';

const attachmentWrites = new Map<string, { lock: AsyncSemaphore; users: number }>();

/** 导入与下载共用同一目录写锁，直到登记附件或回滚结束。 */
export async function withAttachmentWrite<T>(
  profileId: string,
  write: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const directory = profileId.toLowerCase();
  let writes = attachmentWrites.get(directory);
  if (!writes) {
    writes = { lock: new AsyncSemaphore(1), users: 0 };
    attachmentWrites.set(directory, writes);
  }

  // 等待中的调用也持有引用，避免交接时为同一目录创建另一把锁。
  writes.users++;
  try {
    await writes.lock.acquire(...(signal ? [signal] : []));
    try {
      throwIfAborted(signal);
      return await write();
    } finally {
      writes.lock.release();
    }
  } finally {
    writes.users--;
    if (writes.users === 0) {
      attachmentWrites.delete(directory);
    }
  }
}

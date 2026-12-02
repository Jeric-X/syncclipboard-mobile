export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw Object.assign(new Error('Operation was aborted'), { name: 'AbortError' });
  }
}

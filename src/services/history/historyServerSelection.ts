import { abortError, waitAsync } from '@/utils/async';

let selectServer: (() => Promise<void>) | undefined;

/** 运行时注入与主屏、分享相同的选服服务。 */
export function setHistoryServerSelection(select: (() => Promise<void>) | undefined): void {
  selectServer = select;
}

/** 选服期间若历史客户端已被替换，旧绑定的记录或附件不能继续发送。 */
export async function ensureHistoryServer(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    throw abortError();
  }
  if (selectServer) {
    await waitAsync(selectServer(), signal);
    if (signal.aborted) {
      throw abortError();
    }
  }
}

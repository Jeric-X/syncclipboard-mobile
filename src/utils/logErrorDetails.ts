const diagnosticCodes = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
  'ERR_NETWORK',
  'ERR_CANCELED',
  'ERR_BAD_REQUEST',
  'ERR_BAD_RESPONSE',
  'ERR_JOB_NOT_FOUND',
  'ERR_FILE_NOT_FOUND',
  'ERR_OPEN_FAILED',
  'ERR_COPY_ERROR',
  'ERR_HASH_ERROR',
  'ERR_UPLOAD_ERROR',
  'ERR_DOWNLOAD_ERROR',
  'ERR_WAIT_FOR_JOB',
  'ERR_UNEXPECTED_RESULT',
  'ERR_ZIP_ERROR',
  'ERR_NO_CONTEXT',
  'ERR_NO_PERMISSION',
  'ERR_OVERLAY_SHOW',
  'ERR_OVERLAY_HIDE',
  'ERR_SHIZUKU_CLIPBOARD_READ',
  'ERR_UNSUPPORTED_ERROR',
  'ERR_REACT_CONTEXT_MISSING_ERROR',
  'ERR_SHARING_IN_PROGRESS',
  'ERR_SHARING_INVALID_ARGS',
  'ERR_SHARING_FAILED',
  'ERR_FAILED_TO_RESOLVE_SHARED_DATA',
  'E_INVALID_CONTENT',
  'E_UNABLE_TO_OPEN_DIALOG',
  // expo-file-system 的 Android 文件操作错误码。
  'ERR_COPY_OR_MOVE_DIRECTORY_TO_FILE',
  'ERR_INVALID_TYPE_FOLDER',
  'ERR_INVALID_TYPE_FILE',
  'ERR_DESTINATION_DOES_NOT_EXIST',
  'ERR_UNABLE_TO_DOWNLOAD',
  'ERR_UNABLE_TO_DELETE',
  'ERR_UNABLE_TO_CREATE',
  'ERR_INVALID_PERMISSION',
  'ERR_UNABLE_TO_READ_HANDLE',
  'ERR_UNABLE_TO_WRITE_HANDLE',
  'ERR_MISSING_APP_CONTEXT',
  'ERR_PICKER_CANCELLED',
  'ERR_DESTINATION_ALREADY_EXISTS',
]);

const nativeAliases = new Map([
  ['JOB_NOT_FOUND', 'ERR_JOB_NOT_FOUND'],
  ['CANCELLED', 'ERR_CANCELED'],
  ['ERR_CANCELLED', 'ERR_CANCELED'],
]);

const errorCategories = new Map([
  ['ValidationError', 'validation error'],
  ['ConfigurationError', 'configuration error'],
  ['TimeoutError', 'timeout'],
  ['NetworkError', 'network error'],
  ['SyncConflictError', 'sync conflict'],
  ['RecordNotFoundError', 'record not found'],
  ['HistoryAPINotInitializedError', 'history API unavailable'],
]);

function isHttpStatus(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599;
}

/** 诊断日志只接受已知错误码和 HTTP 状态。异常消息、请求配置及响应可能包含用户数据。 */
export function logErrorDetails(error: unknown): string {
  // WebDAV 的 buildError 和网络错误都通过 originalError 保留底层异常。
  // 限制层数以处理循环引用。每层都只接受相同的白名单字段。
  let current = error;
  let status: number | undefined;
  let code: string | undefined;
  let category: string | undefined;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    if (current instanceof Error && current.name === 'AbortError') {
      return 'code=ERR_CANCELED';
    }
    if (current instanceof Error) {
      category ??= errorCategories.get(current.name);
      if (current.name === 'ValidationError') {
        return 'validation error';
      }
    }
    const details = current as {
      code?: unknown;
      statusCode?: unknown;
      response?: { status?: unknown };
      originalError?: unknown;
    };
    let candidate = details.statusCode ?? details.response?.status;
    const nativeHttpError = details.code === 'ERR_HTTP_ERROR' || details.code === 'HTTP_ERROR';
    if (nativeHttpError && current instanceof Error) {
      // 原生桥只在消息开头提供三位状态码，其后的正文可能含用户数据。
      const match = /^HTTP ([1-5]\d{2}):/.exec(current.message);
      if (match) {
        candidate = Number(match[1]);
      }
    }
    if (isHttpStatus(candidate)) {
      status ??= candidate;
    }
    if (typeof details.code === 'string') {
      const normalized = nativeAliases.get(details.code) ?? details.code;
      if (diagnosticCodes.has(normalized)) {
        code ??= normalized;
      }
    }
    current = current instanceof Error ? details.originalError : undefined;
  }
  const fields: string[] = [];
  if (status !== undefined) {
    fields.push(`status=${status}`);
  }
  if (code) {
    fields.push(`code=${code}`);
  }
  return fields.join(' ') || category || 'unknown error';
}

/** 按原始字符生成 HTTP、WebDAV 和 SignalR 共用的 UTF-8 Basic 认证头。 */
export function buildBasicAuthHeader(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  // btoa 的输入是二进制字符串，每个字符对应一个字节。
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return `Basic ${btoa(binary)}`;
}

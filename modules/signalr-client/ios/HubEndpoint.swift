import Foundation
import SignalRClient

/// 保存当前服务器的 Hub 地址和凭据，每次连接都由微软客户端协商传输方式。
struct HubEndpoint {
  let url: URL
  let authorization: String?

  init(url: String, username: String, password: String) throws {
    guard let base = URL(string: url), ["http", "https"].contains(base.scheme?.lowercased()),
          base.host != nil else { throw URLError(.badURL) }
    self.url = base.appendingPathComponent("SyncClipboardHub")
    authorization = username.isEmpty && password.isEmpty ? nil :
      "Basic " + Data("\(username):\(password)".utf8).base64EncodedString()
  }

  func makeHub() -> HubConnection {
    var options = HttpConnectionOptions()
    if let authorization {
      options.headers = ["Authorization": authorization]
    }
    return HubConnectionBuilder().withUrl(url: url.absoluteString, options: options).build()
  }
}

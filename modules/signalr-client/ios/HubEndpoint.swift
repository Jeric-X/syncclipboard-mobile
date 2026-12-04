import Foundation
import SignalRClient

/// 为每次协商单独保存 Cookie，将本次的连接令牌交给微软客户端完成 WebSocket 握手。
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

  func negotiate() async throws -> HubConnection {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForResource = 30
    config.urlCredentialStorage = nil
    let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    defer { session.invalidateAndCancel() }
    let negotiateURL = url.appendingPathComponent("negotiate")
    var request = URLRequest(url: try adding("negotiateVersion", "1", to: negotiateURL))
    request.httpMethod = "POST"
    request.setValue(authorization, forHTTPHeaderField: "Authorization")
    let (data, response) = try await session.data(for: request)
    guard let response = response as? HTTPURLResponse, (200..<300).contains(response.statusCode) else {
      throw URLError(.badServerResponse)
    }
    let reply = try JSONDecoder().decode(Reply.self, from: data)
    guard reply.url == nil, reply.error == nil,
          reply.availableTransports?.contains(where: {
            $0.transport == "WebSockets" && $0.transferFormats.contains("Text")
          }) == true,
          let token = (reply.negotiateVersion ?? 0) == 0 ? reply.connectionId : reply.connectionToken,
          !token.isEmpty else { throw URLError(.unsupportedURL) }

    let cookies = config.httpCookieStorage?.cookies(for: url) ?? []
    var headers = HTTPCookie.requestHeaderFields(with: cookies)
    headers["Authorization"] = authorization
    var options = HttpConnectionOptions()
    options.transport = .webSockets
    options.skipNegotiation = true
    options.headers = headers
    let socketURL = try adding("id", token, to: url)
    return HubConnectionBuilder().withUrl(url: socketURL.absoluteString, options: options).build()
  }

  private func adding(_ key: String, _ value: String, to url: URL) throws -> URL {
    guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { throw URLError(.badURL) }
    parts.queryItems = (parts.queryItems ?? []) + [URLQueryItem(name: key, value: value)]
    guard let result = parts.url else { throw URLError(.badURL) }
    return result
  }

  private struct Reply: Decodable {
    struct Transport: Decodable {
      let transport: String
      let transferFormats: [String]
    }
    let url, error, connectionId, connectionToken: String?
    let negotiateVersion: Int?
    let availableTransports: [Transport]?
  }

  private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
      completionHandler(nil)
    }
  }
}

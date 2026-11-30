import ExpoModulesCore
import Foundation

class FileTransferDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  let progress: (Int64, Int64) -> Void
  private let finish: (Result<String, Exception>) -> Void
  var errorBody = Data()

  init(progress: @escaping (Int64, Int64) -> Void, finish: @escaping (Result<String, Exception>) -> Void) {
    self.progress = progress
    self.finish = finish
  }

  func commitFile() throws {}
  func cleanUp() {}

  func urlSession(_ session: URLSession, task: URLSessionTask,
                  willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                  completionHandler: @escaping (URLRequest?) -> Void) {
    guard request.httpMethod == task.originalRequest?.httpMethod,
          response.statusCode != 303 || request.httpMethod == "GET",
          let original = task.originalRequest?.url, let destination = request.url,
          let scheme = original.scheme?.lowercased(), let targetScheme = destination.scheme?.lowercased() else {
      completionHandler(nil)
      return
    }
    let defaultPort = scheme == "https" ? 443 : 80
    let sameOrigin = scheme == targetScheme && original.host?.lowercased() == destination.host?.lowercased()
      && (original.port ?? defaultPort) == (destination.port ?? defaultPort)
    if !sameOrigin {
      if request.httpMethod == "GET", targetScheme == "https", destination.host != nil,
         destination.user == nil, destination.password == nil {
        var redirected = URLRequest(url: destination)
        redirected.httpShouldHandleCookies = false
        for header in ["Range", "If-Range"] {
          redirected.setValue(task.originalRequest?.value(forHTTPHeaderField: header), forHTTPHeaderField: header)
        }
        completionHandler(redirected)
      } else {
        completionHandler(nil)
      }
      return
    }
    var redirected = request
    if let authorization = task.originalRequest?.value(forHTTPHeaderField: "Authorization") {
      redirected.setValue(authorization, forHTTPHeaderField: "Authorization")
    }
    completionHandler(redirected)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    defer { cleanUp() }
    if let error = error as? URLError, error.code == .cancelled {
      finish(.failure(Exception(name: "Cancelled", description: "Operation was cancelled", code: "CANCELLED")))
    } else if let error {
      finish(.failure(UnexpectedException(error)))
    } else if let response = task.response as? HTTPURLResponse {
      if (200..<300).contains(response.statusCode) {
        do {
          try commitFile()
          finish(.success("success"))
        } catch {
          finish(.failure(UnexpectedException(error)))
        }
      } else {
        let message = "HTTP \(response.statusCode): \(String(decoding: errorBody, as: UTF8.self))"
        finish(.failure(Exception(name: "HTTPError", description: message, code: "HTTP_ERROR")))
      }
    } else {
      finish(.failure(UnexpectedException(URLError(.badServerResponse))))
    }
  }
}

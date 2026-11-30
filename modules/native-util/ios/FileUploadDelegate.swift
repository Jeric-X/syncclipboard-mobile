import ExpoModulesCore
import Foundation

final class FileUploadDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
  private let promise: Promise
  private let progress: (Int64, Int64) -> Void
  private let finish: () -> Void
  private var errorBody = Data()

  init(promise: Promise, progress: @escaping (Int64, Int64) -> Void, finish: @escaping () -> Void) {
    self.promise = promise
    self.progress = progress
    self.finish = finish
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
                  totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
    progress(totalBytesSent, totalBytesExpectedToSend)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    if let response = dataTask.response as? HTTPURLResponse, !(200..<300).contains(response.statusCode) {
      errorBody.append(data.prefix(16 * 1024 - errorBody.count))
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask,
                  willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                  completionHandler: @escaping (URLRequest?) -> Void) {
    guard response.statusCode != 303, request.httpMethod == "PUT",
          let original = task.originalRequest?.url, let destination = request.url,
          let scheme = original.scheme?.lowercased(), scheme == destination.scheme?.lowercased(),
          original.host?.lowercased() == destination.host?.lowercased() else {
      completionHandler(nil)
      return
    }
    let defaultPort = scheme == "https" ? 443 : 80
    guard (original.port ?? defaultPort) == (destination.port ?? defaultPort) else {
      completionHandler(nil)
      return
    }
    var redirected = request
    if let authorization = task.originalRequest?.value(forHTTPHeaderField: "Authorization") {
      redirected.setValue(authorization, forHTTPHeaderField: "Authorization")
    }
    completionHandler(redirected)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    defer { finish() }
    if let error = error as? URLError, error.code == .cancelled {
      promise.reject("CANCELLED", "Operation was cancelled")
    } else if let error {
      promise.reject(error)
    } else if let response = task.response as? HTTPURLResponse {
      if (200..<300).contains(response.statusCode) {
        promise.resolve()
      } else {
        promise.reject("HTTP_ERROR", "HTTP \(response.statusCode): \(String(decoding: errorBody, as: UTF8.self))")
      }
    } else {
      promise.reject(URLError(.badServerResponse))
    }
  }
}

import ExpoModulesCore
import Foundation

class FileTransferDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  let progress: (Int64, Int64) -> Void
  private let finish: (Result<String, Exception>) -> Void
  var errorBody = Data()
  var localFailure: Error?

  init(progress: @escaping (Int64, Int64) -> Void, finish: @escaping (Result<String, Exception>) -> Void) {
    self.progress = progress
    self.finish = finish
  }

  func commitFile() throws {}
  func cleanUp() {}

  func httpError(_ response: HTTPURLResponse) -> Exception {
    let message = "HTTP \(response.statusCode): \(String(decoding: errorBody, as: UTF8.self))"
    return Exception(name: "HTTPError", description: message, code: "HTTP_ERROR")
  }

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
    let result = completionResult(task: task, error: error)
    cleanUp()
    let tag = "Transfer" + (task.originalRequest?.httpMethod ?? "")
    let jobId = task.taskDescription ?? "unknown"
    let status = (task.response as? HTTPURLResponse).map { " status=\($0.statusCode)" } ?? ""
    switch result {
    case .success:
      NativeLogger.log(.debug, tag: tag, message: "Completed job=\(jobId)\(status)")
    case .failure(let failure as Exception):
      if failure.code == "CANCELLED" {
        NativeLogger.log(.info, tag: tag, message: "Cancelled job=\(jobId)")
      } else {
        NativeLogger.log(.error, tag: tag, message: "Failed job=\(jobId) code=\(failure.code)\(status)")
      }
    case .failure(let error):
      NativeLogger.failure(error, tag: tag, jobId: jobId)
    }
    finish(result.mapError { $0 as? Exception ?? UnexpectedException($0) })
  }

  private func completionResult(task: URLSessionTask, error: Error?) -> Result<String, Error> {
    if let localFailure {
      return .failure(localFailure)
    } else if let error = error as? URLError, error.code == .cancelled {
      return .failure(Exception(name: "Cancelled", description: "Operation was cancelled", code: "CANCELLED"))
    } else if let error {
      return .failure(error)
    } else if let response = task.response as? HTTPURLResponse {
      if (200..<300).contains(response.statusCode) {
        do {
          try commitFile()
          return .success("success")
        } catch {
          return .failure(error)
        }
      } else {
        return .failure(httpError(response))
      }
    } else {
      return .failure(URLError(.badServerResponse))
    }
  }
}

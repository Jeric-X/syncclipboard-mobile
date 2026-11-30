import ExpoModulesCore
import Foundation

final class MultipartUploadDelegate: FileUploadDelegate, @unchecked Sendable {
  private let body: MultipartBody
  private var stopStream: (() -> Void)?
  private var generation = 0

  init(body: MultipartBody, progress: @escaping (Int64, Int64) -> Void,
       finish: @escaping (Result<String, Exception>) -> Void) {
    self.body = body
    super.init(progress: progress, finish: finish)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, needNewBodyStream completionHandler: @escaping (InputStream?) -> Void) {
    stopStream?()
    generation += 1
    let attempt = generation
    do {
      let (stream, stop) = try body.makeStream { error in
        session.delegateQueue.addOperation { [weak self, weak task] in
          guard let self, let task, self.generation == attempt else { return }
          self.localFailure = UnexpectedException(error)
          task.cancel()
        }
      }
      stopStream = stop
      completionHandler(stream)
    } catch {
      localFailure = UnexpectedException(error)
      completionHandler(nil)
    }
  }

  override func cleanUp() {
    stopStream?()
    stopStream = nil
  }
}

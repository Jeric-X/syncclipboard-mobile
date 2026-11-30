import Darwin
import ExpoModulesCore
import Foundation

final class FileDownloadDelegate: FileTransferDelegate, URLSessionDownloadDelegate, @unchecked Sendable {
  private let destination: URL
  private let staging: URL
  private var stagingError: Error?
  private var staged = false

  init(destination: URL, progress: @escaping (Int64, Int64) -> Void,
       finish: @escaping (Result<String, Exception>) -> Void) {
    self.destination = destination
    self.staging = destination.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
    super.init(progress: progress, finish: finish)
  }

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                  totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
    progress(totalBytesWritten, totalBytesExpectedToWrite)
  }

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                  didFinishDownloadingTo location: URL) {
    guard let response = downloadTask.response as? HTTPURLResponse else { return }
    guard (200..<300).contains(response.statusCode) else {
      if let handle = try? FileHandle(forReadingFrom: location) {
        defer { try? handle.close() }
        errorBody = (try? handle.read(upToCount: 16 * 1024)) ?? Data()
      }
      return
    }
    do {
      if response.statusCode == 206 && downloadTask.originalRequest?.value(forHTTPHeaderField: "Range") == nil {
        throw URLError(.badServerResponse)
      }
      try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
      try FileManager.default.moveItem(at: location, to: staging)
      staged = true
    } catch {
      stagingError = error
    }
  }

  override func commitFile() throws {
    if let stagingError { throw stagingError }
    guard staged else { throw URLError(.badServerResponse) }
    guard rename(staging.path, destination.path) == 0 else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
    staged = false
  }

  override func cleanUp() {
    if staged { try? FileManager.default.removeItem(at: staging) }
  }
}

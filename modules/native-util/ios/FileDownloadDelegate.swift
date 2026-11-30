import Darwin
import ExpoModulesCore
import Foundation

final class FileDownloadDelegate: FileTransferDelegate, URLSessionDataDelegate, @unchecked Sendable {
  private static let stagingDirectory: URL = {
    let files = FileManager.default
    let directory = files.temporaryDirectory.appendingPathComponent("syncclipboard-downloads", isDirectory: true)
    try? files.removeItem(at: directory)
    return directory
  }()

  private let destination: URL
  private let staging: URL
  private var staged = false
  private var output: FileHandle?
  private var received: Int64 = 0
  private var total: Int64 = -1
  private var lastReported: Int64?
  private var nextProgressUpdate: TimeInterval = 0

  init(destination: URL, progress: @escaping (Int64, Int64) -> Void,
       finish: @escaping (Result<String, Exception>) -> Void) {
    self.destination = destination
    self.staging = Self.stagingDirectory.appendingPathComponent(UUID().uuidString)
    super.init(progress: progress, finish: finish)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                  completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    do {
      guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
      if (200..<300).contains(http.statusCode) {
        if http.statusCode == 206 && dataTask.originalRequest?.value(forHTTPHeaderField: "Range") == nil {
          throw URLError(.badServerResponse)
        }
        try FileManager.default.createDirectory(at: Self.stagingDirectory, withIntermediateDirectories: true)
        try Data().write(to: staging, options: .withoutOverwriting)
        staged = true
        output = try FileHandle(forWritingTo: staging)
        let encoding = http.value(forHTTPHeaderField: "Content-Encoding")?.lowercased()
        if encoding == nil || encoding == "identity" { total = http.expectedContentLength }
      }
      completionHandler(.allow)
    } catch {
      localFailure = UnexpectedException(error)
      completionHandler(.cancel)
    }
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard localFailure == nil, let response = dataTask.response as? HTTPURLResponse else { return }
    guard let output else {
      errorBody.append(data.prefix(16 * 1024 - errorBody.count))
      if errorBody.count == 16 * 1024 {
        localFailure = httpError(response)
        dataTask.cancel()
      }
      return
    }
    do {
      try output.write(contentsOf: data)
      received += Int64(data.count)
      let now = ProcessInfo.processInfo.systemUptime
      if now >= nextProgressUpdate || received == total {
        progress(received, total)
        lastReported = received
        nextProgressUpdate = now + 0.25
      }
    } catch {
      localFailure = UnexpectedException(error)
      dataTask.cancel()
    }
  }

  override func commitFile() throws {
    guard let output else { throw URLError(.badServerResponse) }
    try output.close()
    self.output = nil
    try publishFile()
    if lastReported != received { progress(received, total) }
  }

  private func publishFile() throws {
    try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
    if rename(staging.path, destination.path) == 0 {
      staged = false
      return
    }
    guard errno == EXDEV else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
    let files = FileManager.default
    let directory = try files.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                  appropriateFor: destination, create: true)
    defer { try? files.removeItem(at: directory) }
    let replacement = directory.appendingPathComponent(UUID().uuidString)
    try files.copyItem(at: staging, to: replacement)
    guard rename(replacement.path, destination.path) == 0 else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
  }

  override func cleanUp() {
    try? output?.close()
    if staged { try? FileManager.default.removeItem(at: staging) }
  }
}

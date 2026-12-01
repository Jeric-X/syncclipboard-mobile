import CryptoKit
import ExpoModulesCore
import Foundation

enum NativeHash {
  static func stringMD5(_ text: String) -> String {
    Data(Insecure.MD5.hash(data: Data(text.utf8))).base64EncodedString()
  }

  static func fileDigest<H: HashFunction>(
    _ file: URL, using algorithm: H.Type, progress: ((Int64, Int64) -> Void)? = nil
  ) throws -> H.Digest {
    try Task.checkCancellation()
    guard file.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
    let source = file.resolvingSymlinksInPath()
    let info = try source.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
    guard info.isRegularFile == true else { throw POSIXError(.EINVAL) }

    let handle = try FileHandle(forReadingFrom: source)
    defer { try? handle.close() }
    var hash = H()
    var bytesRead: Int64 = 0
    let totalBytes = Int64(info.fileSize ?? 0)
    while true {
      try Task.checkCancellation()
      let chunk = try autoreleasepool { try handle.read(upToCount: 1024 * 1024) }
      guard let chunk, !chunk.isEmpty else { break }
      hash.update(data: chunk)
      bytesRead += Int64(chunk.count)
      if totalBytes > 0 { progress?(bytesRead, totalBytes) }
    }
    try Task.checkCancellation()
    return hash.finalize()
  }
}

// Expo changes subscriptions on its module queue while file jobs run on worker threads.
final class HashProgressObserver {
  private let lock = NSLock()
  private var observed = false

  func setObserved(_ value: Bool) {
    lock.lock()
    defer { lock.unlock() }
    observed = value
  }

  var isObserved: Bool {
    lock.lock()
    defer { lock.unlock() }
    return observed
  }
}

extension NativeUtilModule {
  private func startHashJob(_ work: @escaping (String) throws -> String) -> String {
    startJob { jobId, finish in
      let task = Task.detached(priority: .utility) {
        do {
          finish(.success(try work(jobId)))
        } catch is CancellationError {
          finish(.failure(Exception(name: "Cancelled", description: "Operation was cancelled", code: "CANCELLED")))
        } catch {
          finish(.failure(UnexpectedException(error)))
        }
      }
      return task.cancel
    }
  }

  func startFileMD5(_ file: URL) -> String {
    startHashJob { _ in
      let digest = try NativeHash.fileDigest(file, using: Insecure.MD5.self)
      return Data(digest).base64EncodedString()
    }
  }

  func startFileSHA256(_ file: URL) -> String {
    startHashJob { [weak self] jobId in
      let digest = try NativeHash.fileDigest(file, using: SHA256.self) { bytesRead, totalBytes in
        // Expo starts observing asynchronously. A short job can finish before that notification.
        guard let self, bytesRead == totalBytes || self.hashProgress.isObserved else { return }
        self.sendEvent("onHashProgress", [
          "jobId": jobId, "progress": min(1, Double(bytesRead) / Double(totalBytes)),
          "bytesRead": bytesRead, "totalBytes": totalBytes
        ])
      }
      return digest.map { String(format: "%02X", $0) }.joined()
    }
  }
}

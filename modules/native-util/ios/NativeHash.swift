import CryptoKit
import ExpoModulesCore
import Foundation

enum NativeHash {
  static func stringMD5(_ text: String) -> String {
    Data(Insecure.MD5.hash(data: Data(text.utf8))).base64EncodedString()
  }

  static func textSHA256(_ value: String, _ escaped: Bool) throws -> String {
    try Task.checkCancellation()
    var text = escaped ? try JSONDecoder().decode(String.self, from: Data(value.utf8)) : value
    return try text.withUTF8 { bytes in
      let buffer = UnsafeRawBufferPointer(bytes)
      var hash = SHA256()
      let chunkSize = 64 * 1024
      for offset in stride(from: 0, to: bytes.count, by: chunkSize) {
        try Task.checkCancellation()
        let end = min(offset + chunkSize, bytes.count)
        hash.update(bufferPointer: UnsafeRawBufferPointer(rebasing: buffer[offset..<end]))
      }
      try Task.checkCancellation()
      let hex = hash.finalize().map { String(format: "%02X", $0) }.joined()
      return "\(hex):\(bytes.count)"
    }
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
  func startFileMD5(_ file: URL) -> String {
    startFileJob("FileMD5") { _ in
      let digest = try NativeHash.fileDigest(file, using: Insecure.MD5.self)
      return Data(digest).base64EncodedString()
    }
  }

  func startTextSHA256(_ value: String, _ escaped: Bool) -> String {
    startFileJob("TextSHA256") { _ in try NativeHash.textSHA256(value, escaped) }
  }

  func startFileSHA256(_ file: URL) -> String {
    startFileJob("FileSHA256") { [weak self] jobId in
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

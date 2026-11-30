import Darwin
import ExpoModulesCore
import Foundation

public final class NativeUtilModule: Module {
  private let uploadQueue = DispatchQueue(label: "syncclipboard.file-upload")
  private var uploads: [String: URLSessionUploadTask] = [:]

  public func definition() -> ModuleDefinition {
    Name("NativeUtilModule")
    Events("onUploadProgress")

    AsyncFunction("uploadFile") { (jobId: String, url: URL, headers: [String: String], file: URL, promise: Promise) in
      guard file.isFileURL else {
        throw CocoaError(.fileReadUnsupportedScheme)
      }
      let sourceFile = file.resolvingSymlinksInPath()
      guard try sourceFile.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
        throw POSIXError(.EINVAL)
      }
      guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme), url.host != nil else {
        throw URLError(.badURL)
      }

      var request = URLRequest(url: url)
      request.httpMethod = "PUT"
      request.allHTTPHeaderFields = headers
      let delegate = FileUploadDelegate(promise: promise, progress: { [weak self] sent, total in
        self?.sendEvent("onUploadProgress", [
          "jobId": jobId, "bytesWritten": sent, "totalBytes": total,
          "progress": total > 0 ? Double(sent) / Double(total) : -1
        ])
      }, finish: { [weak self] in
        self?.uploadQueue.async { [weak self] in self?.uploads.removeValue(forKey: jobId) }
      })
      let session = URLSession(configuration: .default, delegate: delegate, delegateQueue: nil)
      let task = session.uploadTask(with: request, fromFile: sourceFile)
      self.uploads[jobId] = task
      task.resume()
      session.finishTasksAndInvalidate()
    }.runOnQueue(uploadQueue)

    AsyncFunction("cancelJob") { (jobId: String) in
      self.uploads[jobId]?.cancel()
    }.runOnQueue(uploadQueue)

    OnDestroy {
      self.uploadQueue.async {
        self.uploads.values.forEach { $0.cancel() }
        self.uploads.removeAll()
      }
    }

    AsyncFunction("copyFile") { (source: URL, destination: URL) in
      guard source.isFileURL, destination.isFileURL else {
        throw CocoaError(.fileReadUnsupportedScheme)
      }
      let sourceFile = source.resolvingSymlinksInPath()
      guard try sourceFile.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
        throw POSIXError(.EINVAL)
      }

      let files = FileManager.default
      let temporary = destination.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
      defer { try? files.removeItem(at: temporary) }

      try files.copyItem(at: sourceFile, to: temporary)
      // Photos can supply a read-only original. The app opens its own copy for hashing.
      try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: temporary.path)
      guard rename(temporary.path, destination.path) == 0 else {
        throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
      }
    }
  }
}

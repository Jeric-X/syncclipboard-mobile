import Darwin
import ExpoModulesCore
import Foundation

public final class NativeUtilModule: Module {
  private enum UploadJob {
    case running(URLSessionUploadTask, Promise?)
    case finished(Result<String, Exception>)
  }

  private let uploadQueue = DispatchQueue(label: "syncclipboard.file-upload")
  private var uploads: [String: UploadJob] = [:]

  public func definition() -> ModuleDefinition {
    Name("NativeUtilModule")
    Events("onUploadProgress")

    Function("startUploadFile") { (url: URL, headers: [String: String], file: URL) -> String in
      let jobId = UUID().uuidString
      self.uploadQueue.async {
        do {
          try self.startUpload(jobId, url: url, headers: headers, file: file)
        } catch {
          self.uploads[jobId] = .finished(.failure(UnexpectedException(error)))
        }
      }
      return jobId
    }

    AsyncFunction("waitForJob") { (jobId: String, promise: Promise) in
      switch self.uploads[jobId] {
      case .running(let task, nil):
        self.uploads[jobId] = .running(task, promise)
      case .finished(let result):
        self.uploads.removeValue(forKey: jobId)
        promise.settle(with: result)
      default:
        promise.reject("JOB_NOT_FOUND", "No pending job for \(jobId)")
      }
    }.runOnQueue(uploadQueue)

    AsyncFunction("cancelJob") { (jobId: String) in
      if case .running(let task, _) = self.uploads[jobId] { task.cancel() }
    }.runOnQueue(uploadQueue)

    OnDestroy {
      self.uploadQueue.async {
        for case .running(let task, let waiter) in self.uploads.values {
          task.cancel()
          waiter?.reject("CANCELLED", "Operation was cancelled")
        }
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

  private func startUpload(_ jobId: String, url: URL, headers: [String: String], file: URL) throws {
    guard file.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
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
    let delegate = FileUploadDelegate(progress: { [weak self] sent, total in
      self?.sendEvent("onUploadProgress", [
        "jobId": jobId, "bytesWritten": sent, "totalBytes": total,
        "progress": total > 0 ? Double(sent) / Double(total) : -1
      ])
    }, finish: { [weak self] result in
      self?.uploadQueue.async { [weak self] in
        guard let self, case .running(_, let waiter) = self.uploads[jobId] else { return }
        if let waiter {
          self.uploads.removeValue(forKey: jobId)
          waiter.settle(with: result)
        } else {
          self.uploads[jobId] = .finished(result)
        }
      }
    })
    let session = URLSession(configuration: .default, delegate: delegate, delegateQueue: nil)
    let task = session.uploadTask(with: request, fromFile: sourceFile)
    uploads[jobId] = .running(task, nil)
    task.resume()
    session.finishTasksAndInvalidate()
  }
}

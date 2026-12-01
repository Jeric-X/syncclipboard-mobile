import CryptoKit
import Darwin
import ExpoModulesCore
import Foundation

public final class NativeUtilModule: Module {
  private enum Job {
    case running(cancel: () -> Void, waiter: Promise?)
    case finished(Result<String, Exception>)
  }

  private enum Transfer {
    case upload(URL)
    case download(URL)
    case multipart([String: String], URL?)

    var method: String {
      switch self {
      case .upload: return "PUT"
      case .download: return "GET"
      case .multipart: return "POST"
      }
    }
  }

  private let transferQueue = DispatchQueue(label: "syncclipboard.file-transfer")
  private var jobs: [String: Job] = [:]

  public func definition() -> ModuleDefinition {
    Name("NativeUtilModule")
    Events("onUploadProgress", "onDownloadProgress")

    Function("calculateStringMD5Base64") { (data: String) -> String in
      Data(Insecure.MD5.hash(data: Data(data.utf8))).base64EncodedString()
    }

    Function("startCalculateFileMD5Base64") { (file: URL) -> String in
      self.startFileMD5(file)
    }

    Function("startUploadFile") { (url: URL, headers: [String: String], file: URL) -> String in
      self.startTransfer(.upload(file), url: url, headers: headers)
    }

    Function("startDownloadFile") { (url: URL, headers: [String: String], file: URL) -> String in
      self.startTransfer(.download(file), url: url, headers: headers)
    }

    Function("startUploadMultipart") { (url: URL, headers: [String: String], fields: [String: String], file: URL?) -> String in
      self.startTransfer(.multipart(fields, file), url: url, headers: headers)
    }

    AsyncFunction("waitForJob") { (jobId: String, promise: Promise) in
      switch self.jobs[jobId] {
      case .running(let cancel, nil):
        self.jobs[jobId] = .running(cancel: cancel, waiter: promise)
      case .finished(let result):
        self.jobs.removeValue(forKey: jobId)
        promise.settle(with: result)
      default:
        promise.reject("JOB_NOT_FOUND", "No pending job for \(jobId)")
      }
    }.runOnQueue(transferQueue)

    AsyncFunction("cancelJob") { (jobId: String) in
      if case .running(let cancel, _) = self.jobs[jobId] { cancel() }
    }.runOnQueue(transferQueue)

    OnDestroy {
      self.transferQueue.async {
        for case .running(let cancel, let waiter) in self.jobs.values {
          cancel()
          waiter?.reject("CANCELLED", "Operation was cancelled")
        }
        self.jobs.removeAll()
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

  private func startFileMD5(_ file: URL) -> String {
    let jobId = UUID().uuidString
    transferQueue.async {
      let task = Task.detached(priority: .utility) { [weak self] in
        let result: Result<String, Exception>
        do {
          result = .success(try Self.fileMD5(file))
        } catch is CancellationError {
          result = .failure(Exception(name: "Cancelled", description: "Operation was cancelled", code: "CANCELLED"))
        } catch {
          result = .failure(UnexpectedException(error))
        }
        self?.finishJob(jobId, with: result)
      }
      self.jobs[jobId] = .running(cancel: task.cancel, waiter: nil)
    }
    return jobId
  }

  private static func fileMD5(_ file: URL) throws -> String {
    try Task.checkCancellation()
    guard file.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
    let source = file.resolvingSymlinksInPath()
    guard try source.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
      throw POSIXError(.EINVAL)
    }
    let handle = try FileHandle(forReadingFrom: source)
    defer { try? handle.close() }

    var hash = Insecure.MD5()
    while true {
      try Task.checkCancellation()
      let chunk = try autoreleasepool { try handle.read(upToCount: 1024 * 1024) }
      guard let chunk, !chunk.isEmpty else { break }
      hash.update(data: chunk)
    }
    try Task.checkCancellation()
    return Data(hash.finalize()).base64EncodedString()
  }

  private func finishJob(_ jobId: String, with result: Result<String, Exception>) {
    transferQueue.async {
      guard case .running(_, let waiter) = self.jobs[jobId] else { return }
      if let waiter {
        self.jobs.removeValue(forKey: jobId)
        waiter.settle(with: result)
      } else {
        self.jobs[jobId] = .finished(result)
      }
    }
  }

  private func startTransfer(_ transfer: Transfer, url: URL, headers: [String: String]) -> String {
    let jobId = UUID().uuidString
    transferQueue.async {
      do {
        let (task, session) = try self.makeTransfer(jobId, transfer: transfer, url: url, headers: headers)
        self.jobs[jobId] = .running(cancel: task.cancel, waiter: nil)
        task.resume()
        session.finishTasksAndInvalidate()
      } catch {
        self.jobs[jobId] = .finished(.failure(UnexpectedException(error)))
      }
    }
    return jobId
  }

  private func makeTransfer(_ jobId: String, transfer: Transfer, url: URL,
                            headers: [String: String]) throws -> (URLSessionTask, URLSession) {
    guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme), url.host != nil else {
      throw URLError(.badURL)
    }
    var request = URLRequest(url: url)
    request.httpMethod = transfer.method
    request.allHTTPHeaderFields = headers

    let isUpload = transfer.method != "GET"
    let progress: (Int64, Int64) -> Void = { [weak self] transferred, total in
      self?.sendEvent(isUpload ? "onUploadProgress" : "onDownloadProgress", [
        "jobId": jobId, isUpload ? "bytesWritten" : "bytesRead": transferred, "totalBytes": total,
        "progress": total > 0 ? Double(transferred) / Double(total) : -1
      ])
    }
    let finish: (Result<String, Exception>) -> Void = { [weak self] result in
      self?.finishJob(jobId, with: result)
    }

    switch transfer {
    case .upload(let file):
      guard file.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
      let source = file.resolvingSymlinksInPath()
      guard try source.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
        throw POSIXError(.EINVAL)
      }
      let delegate = FileUploadDelegate(progress: progress, finish: finish)
      let session = URLSession(configuration: .default, delegate: delegate, delegateQueue: nil)
      return (session.uploadTask(with: request, fromFile: source), session)

    case .download(let file):
      guard file.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
      let delegate = FileDownloadDelegate(destination: file, progress: progress, finish: finish)
      let configuration = URLSessionConfiguration.default
      configuration.urlCache = nil
      let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
      return (session.dataTask(with: request), session)

    case .multipart(let fields, let file):
      let body = try MultipartBody(fields: fields, file: file)
      request.setValue(body.contentType, forHTTPHeaderField: "Content-Type")
      request.setValue(String(body.length), forHTTPHeaderField: "Content-Length")
      let delegate = MultipartUploadDelegate(body: body, progress: progress, finish: finish)
      let session = URLSession(configuration: .default, delegate: delegate, delegateQueue: nil)
      return (session.uploadTask(withStreamedRequest: request), session)
    }
  }
}

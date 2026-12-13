import Darwin
import ExpoModulesCore
import Foundation
import ImageIO
import OSLog
import Photos
import QuickLook
import UIKit
import UniformTypeIdentifiers

private final class FilePreviewSource: NSObject, QLPreviewControllerDataSource {
  let file: NSURL

  init(file: URL) {
    self.file = file as NSURL
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
    file
  }
}

public final class NativeUtilModule: Module {
  typealias JobCompletion = (Result<String, Exception>) -> Void

  private enum Job {
    case running(cancel: () -> Void, waiter: Promise?)
    case finished(Result<String, Exception>)
  }

  private let jobQueue = DispatchQueue(label: "syncclipboard.native-jobs")
  private var jobs: [String: Job] = [:]
  // QLPreviewController keeps a weak reference to its data source.
  private var previewSource: FilePreviewSource?
  private weak var filePreview: QLPreviewController?
  private var previewRequest: Task<Void, Never>?
  let hashProgress = HashProgressObserver()

  // 每次启动都标记父目录，覆盖升级前的文件和日后重建的数据库、附件及日志。
  private static func excludeAppDataFromBackup() {
    let files = FileManager.default
    var values = URLResourceValues()
    values.isExcludedFromBackup = true

    func exclude(_ directory: URL, tag: String) {
      var url = directory
      do {
        try url.setResourceValues(values)
      } catch {
        NativeLogger.failure(error, tag: tag)
      }
    }

    for directory in files.urls(for: .documentDirectory, in: .userDomainMask) {
      exclude(directory, tag: "Backup.Documents")
    }
    for directory in files.urls(for: .libraryDirectory, in: .userDomainMask) {
      exclude(directory, tag: "Backup.Library")
    }

    // 分享扩展与主应用使用同一个独立的 App Group 容器。
    guard let id = Bundle.main.object(forInfoDictionaryKey: "ExpoShareIntoAppGroupId") as? String else { return }
    guard let group = files.containerURL(forSecurityApplicationGroupIdentifier: id) else {
      NativeLogger.log(.error, tag: "Backup.AppGroup", message: "Container unavailable")
      return
    }
    exclude(group, tag: "Backup.AppGroup")
  }

  public func definition() -> ModuleDefinition {
    Name("NativeUtilModule")
    Events("onUploadProgress", "onDownloadProgress", "onHashProgress", "onZipProgress", "onCopyProgress")

    OnCreate {
      Self.excludeAppDataFromBackup()
      NativeLogger.cleanAbandonedExports()
      let info = Bundle.main.infoDictionary
      let version = info?["CFBundleShortVersionString"] as? String ?? "unknown"
      let build = info?["CFBundleVersion"] as? String ?? "unknown"
      let system = ProcessInfo.processInfo.operatingSystemVersionString
      NativeLogger.log(.info, tag: "NativeUtil", message: "Started | version: \(version) (build \(build)) | \(system)")
    }

    OnStartObserving("onHashProgress") { self.hashProgress.setObserved(true) }
    OnStopObserving("onHashProgress") { self.hashProgress.setObserved(false) }
    Function("calculateStringMD5Base64", NativeHash.stringMD5)
    Function("startCalculateFileMD5Base64", startFileMD5)
    Function("startCalculateTextHash", startTextSHA256)
    Function("startCalculateFileHash", startFileSHA256)
    Function("startZipFiles") { (files: [URL], destination: URL) -> String in
      self.startZipJob("Zip") { report in try NativeZip.write(files, to: destination, progress: report) }
    }
    Function("startZipLogFiles") { (files: [URL], destination: URL) -> String in
      self.startZipJob("ZipLogs") { report in
        // NativeZip verifies input lengths. Clone the logs so writers can keep appending.
        let snapshots = destination.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: snapshots, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: snapshots) }
        let inputs = try files.map { file in
          let snapshot = snapshots.appendingPathComponent(file.lastPathComponent)
          try NativeFile.copy(file, to: snapshot, cancellable: true)
          return snapshot
        }
        try NativeZip.write(inputs, to: destination, progress: report)
      }
    }
    Function("startUnzipFile") { (file: URL, directory: URL) -> String in
      self.startZipJob("Unzip") { report in try await NativeUnzip.extract(file, to: directory, progress: report) }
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
    }.runOnQueue(jobQueue)

    AsyncFunction("cancelJob") { (jobId: String) in
      if case .running(let cancel, _) = self.jobs[jobId] { cancel() }
    }.runOnQueue(jobQueue)

    OnDestroy {
      self.jobQueue.async {
        for case .running(let cancel, let waiter) in self.jobs.values {
          cancel()
          waiter?.reject("CANCELLED", "Operation was cancelled")
        }
        self.jobs.removeAll()
      }
    }

    Function("startCopyFileToDirectory") { (file: URL, directory: URL, name: String, overwrite: Bool) -> String in
      self.startFileJob("CopyToDirectory") { jobId in
        try await NativeFile.copyToDirectory(file, directory: directory, name: name, overwrite: overwrite) { bytes, total in
          self.sendEvent("onCopyProgress", [
            "jobId": jobId, "progress": total > 0 ? Double(bytes) / Double(total) : 1,
            "bytesCopied": bytes, "totalBytes": total
          ])
        }
        return "success"
      }
    }
    AsyncFunction("copyFile") { (file: URL, destination: URL) in
      do {
        try NativeFile.copy(file, to: destination)
        NativeLogger.log(.debug, tag: "CopyFile", message: "Completed")
      } catch {
        NativeLogger.failure(error, tag: "CopyFile")
        throw error
      }
    }
    Function("startCopyFile") { (file: URL, destination: URL) -> String in
      self.startFileJob("CopyFile") { _ in
        try NativeFile.copy(file, to: destination, cancellable: true)
        return "success"
      }
    }
    // 用户导出或清除日志时，先等待已经排队的写入。
    Function("flushNativeLogs") { NativeLogger.queue.sync {} }
    AsyncFunction("shareLogArchive") { (file: URL, promise: Promise) in
      guard file.isFileURL, FileManager.default.isReadableFile(atPath: file.path) else {
        NativeLogger.log(.error, tag: "ShareLogs", message: "Archive is unreadable")
        throw CocoaError(.fileReadNoSuchFile)
      }
      guard let presenter = self.appContext?.utilities?.currentViewController(),
            presenter.viewIfLoaded?.window != nil, presenter.presentedViewController == nil,
            !presenter.isBeingDismissed else {
        NativeLogger.log(.warning, tag: "ShareLogs", message: "No available presenter")
        throw Exception(name: "MissingViewController", description: "No active view to share the log archive.")
      }
      let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
      sheet.completionWithItemsHandler = { _, completed, _, error in
        if let error {
          NativeLogger.failure(error, tag: "ShareLogs")
          promise.reject(error)
        } else {
          NativeLogger.log(.info, tag: "ShareLogs", message: completed ? "Shared" : "Dismissed")
          promise.resolve(nil)
        }
      }
      if let popover = sheet.popoverPresentationController {
        popover.sourceView = presenter.view
        let bounds = presenter.view.bounds
        popover.sourceRect = CGRect(x: bounds.midX, y: bounds.midY, width: 1, height: 1)
        popover.permittedArrowDirections = []
      }
      presenter.present(sheet, animated: true)
    }.runOnQueue(.main)
    AsyncFunction("presentFilePreview") { (file: URL, promise: Promise) in
      // The main queue receives requests in bridge order. Only the most recent may present.
      self.previewRequest?.cancel()
      self.previewRequest = Task { @MainActor in
        do {
          let supported = try await self.replaceFilePreview(with: file)
          NativeLogger.log(supported ? .debug : .warning, tag: "FilePreview",
                           message: supported ? "Presented" : "Unsupported format")
          promise.resolve(supported)
        } catch is CancellationError {
          // A later Open superseded this request; there is no error to display.
          NativeLogger.log(.debug, tag: "FilePreview", message: "Replaced by newer request")
          promise.resolve(true)
        } catch {
          NativeLogger.failure(error, tag: "FilePreview")
          promise.reject(error)
        }
      }
    }.runOnQueue(.main)
    AsyncFunction("saveImageToPhotoLibrary") { (file: URL) async throws in
      guard file.isFileURL, let source = CGImageSourceCreateWithURL(file as CFURL, nil),
            let identifier = CGImageSourceGetType(source) as String?, let type = UTType(identifier),
            type.conforms(to: .image), type != .svg, CGImageSourceGetCount(source) > 0 else {
        NativeLogger.log(.error, tag: "PhotoLibrary", message: "Invalid image")
        throw CocoaError(.fileReadCorruptFile)
      }
      let access = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
      guard access == .authorized || access == .limited else {
        NativeLogger.log(.warning, tag: "PhotoLibrary", message: "Add permission unavailable")
        throw CocoaError(.fileWriteNoPermission)
      }
      do {
        try await PHPhotoLibrary.shared().performChanges {
          PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: file, options: nil)
        }
        NativeLogger.log(.debug, tag: "PhotoLibrary", message: "Saved image")
      } catch {
        NativeLogger.failure(error, tag: "PhotoLibrary")
        throw error
      }
    }
    AsyncFunction("hasClipboardImage") { () async -> Bool in
      await NativeClipboardImage.hasImage()
    }
    AsyncFunction("saveClipboardImageToFile") { (directory: URL) async throws -> [String: Any]? in
      do {
        let image = try await NativeClipboardImage.save(to: directory)
        if image != nil {
          NativeLogger.log(.debug, tag: "ClipboardImage", message: "Saved representation")
        }
        return image
      } catch {
        NativeLogger.failure(error, tag: "ClipboardImage")
        throw error
      }
    }
    AsyncFunction("setClipboardImageFromFile") { (file: URL) async throws -> Bool in
      do {
        let copied = try await NativeClipboardImage.copy(from: file)
        NativeLogger.log(copied ? .debug : .warning, tag: "ClipboardImage",
                         message: copied ? "Copied image" : "Unsupported representation")
        return copied
      } catch {
        NativeLogger.failure(error, tag: "ClipboardImage")
        throw error
      }
    }
  }

  @MainActor
  private func replaceFilePreview(with file: URL) async throws -> Bool {
    try Task.checkCancellation()
    if let previous = filePreview {
      while let host = previous.presentingViewController, host.presentedViewController === previous {
        // A swipe can finish or cancel. Recheck UIKit's actual state before dismissing.
        if previous.isBeingPresented || previous.isBeingDismissed || previous.transitionCoordinator != nil {
          try await Task.sleep(nanoseconds: 16_000_000)
          continue
        }
        await withCheckedContinuation { continuation in
          host.dismiss(animated: true) { continuation.resume() }
        }
        break
      }
    }
    try Task.checkCancellation()
    guard file.isFileURL, FileManager.default.isReadableFile(atPath: file.path) else {
      throw CocoaError(.fileReadNoSuchFile)
    }
    guard QLPreviewController.canPreview(file as NSURL) else { return false }
    guard let presenter = appContext?.utilities?.currentViewController(),
          presenter.viewIfLoaded?.window != nil, presenter.presentedViewController == nil,
          !presenter.isBeingDismissed, !(presenter is QLPreviewController) else {
      throw Exception(name: "MissingViewController", description: "No active view to present the file preview.")
    }
    let source = FilePreviewSource(file: file)
    let preview = QLPreviewController()
    previewSource = source
    filePreview = preview
    preview.dataSource = source
    presenter.present(preview, animated: true)
    return true
  }

  private func startZipJob(_ operation: String, _ work: @escaping ((Int64, Int64) -> Void) async throws -> Void) -> String {
    startFileJob(operation) { jobId in
      try await work { bytes, total in
        self.sendEvent("onZipProgress", [
          "jobId": jobId, "progress": total > 0 ? Double(bytes) / Double(total) : -1,
          "bytesWritten": bytes, "totalBytes": total
        ])
      }
      return "success"
    }
  }

  func startFileJob(_ operation: String, _ work: @escaping (String) async throws -> String) -> String {
    startJob(operation) { jobId, finish in
      let task = Task.detached(priority: .utility) {
        do {
          let result = try await work(jobId)
          NativeLogger.log(.debug, tag: operation, message: "Completed job=\(jobId)")
          finish(.success(result))
        } catch is CancellationError {
          NativeLogger.log(.info, tag: operation, message: "Cancelled job=\(jobId)")
          finish(.failure(Exception(name: "Cancelled", description: "Operation was cancelled", code: "CANCELLED")))
        } catch {
          NativeLogger.failure(error, tag: operation, jobId: jobId)
          finish(.failure(UnexpectedException(error)))
        }
      }
      return task.cancel
    }
  }

  func startJob(_ operation: String, _ start: @escaping (String, @escaping JobCompletion) throws -> () -> Void) -> String {
    let jobId = UUID().uuidString
    jobQueue.async {
      NativeLogger.log(.debug, tag: operation, message: "Started job=\(jobId)")
      do {
        let cancel = try start(jobId) { [weak self] result in
          self?.finishJob(jobId, with: result)
        }
        self.jobs[jobId] = .running(cancel: cancel, waiter: nil)
      } catch {
        NativeLogger.failure(error, tag: operation, jobId: jobId)
        self.jobs[jobId] = .finished(.failure(UnexpectedException(error)))
      }
    }
    return jobId
  }

  private func finishJob(_ jobId: String, with result: Result<String, Exception>) {
    jobQueue.async {
      guard case .running(_, let waiter) = self.jobs[jobId] else { return }
      if let waiter {
        self.jobs.removeValue(forKey: jobId)
        waiter.settle(with: result)
      } else {
        self.jobs[jobId] = .finished(result)
      }
    }
  }
}

@objc public enum NativeLogLevel: Int {
  case debug, info, warning, error

  fileprivate var label: String {
    switch self {
    case .debug: return "DEBUG"
    case .info: return "INFO"
    case .warning: return "WARN"
    case .error: return "ERROR"
    }
  }
}

/// 所有原生模块共用的文件日志。调用方只传可随诊断包分享的内容。
@objc public final class NativeLogger: NSObject {
  fileprivate static let queue = DispatchQueue(label: "SyncClipboard.NativeLogger")
  private static let diagnostics = Logger(subsystem: "com.jericx.syncclipboardmobile", category: "NativeLogger")
  private static let formatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = .autoupdatingCurrent
    formatter.dateFormat = "yyyy-MM-dd HH:mm:ss"
    return formatter
  }()

  // 每个进程只清理一次。JS 重新加载时已有的分享面板仍可读取自己的 ZIP。
  private static let cleanPreviousProcessExports: Void = {
    guard let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return }
    let directory = cache.appendingPathComponent("log-exports", isDirectory: true)
    do {
      try FileManager.default.removeItem(at: directory)
    } catch let error as CocoaError where error.code == .fileNoSuchFile {
      return
    } catch {
      diagnostics.error("Failed to clean log exports: \(error.localizedDescription, privacy: .private)")
    }
  }()

  fileprivate static func cleanAbandonedExports() {
    queue.async { _ = cleanPreviousProcessExports }
  }

  // 错误描述、userInfo 和自定义 domain 都可能携带路径、URL 或响应正文。
  static func failure(_ error: Error, tag: String, jobId: String? = nil) {
    let native = error as NSError
    let knownDomains = [NSCocoaErrorDomain, NSURLErrorDomain, NSPOSIXErrorDomain, PHPhotosErrorDomain]
    let domain = knownDomains.contains(native.domain) ? native.domain : "Native"
    let job = jobId.map { " job=\($0)" } ?? ""
    log(.error, tag: tag, message: "Failed\(job) domain=\(domain) code=\(native.code)")
  }

  @objc public static func log(_ level: NativeLogLevel, tag: String, message: String) {
    let date = Date()
    queue.async {
      do {
        let files = FileManager.default
        let documents = try files.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let directory = documents.appendingPathComponent("logs", isDirectory: true)
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        let timestamp = formatter.string(from: date)
        let file = directory.appendingPathComponent("swift_\(timestamp.prefix(10)).txt")
        let fd = open(file.path, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close() }
        let entry = "\(timestamp) \(level.label) [\(tag)]: \(message)\n"
        try handle.write(contentsOf: Data(entry.utf8))
      } catch {
        diagnostics.error("Failed to write native log: \(error.localizedDescription, privacy: .private)")
      }
    }
  }
}

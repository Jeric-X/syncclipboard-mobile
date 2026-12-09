import ExpoModulesCore
import Foundation
import ImageIO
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

  public func definition() -> ModuleDefinition {
    Name("NativeUtilModule")
    Events("onUploadProgress", "onDownloadProgress", "onHashProgress", "onZipProgress", "onCopyProgress")

    OnStartObserving("onHashProgress") { self.hashProgress.setObserved(true) }
    OnStopObserving("onHashProgress") { self.hashProgress.setObserved(false) }
    Function("calculateStringMD5Base64", NativeHash.stringMD5)
    Function("startCalculateFileMD5Base64", startFileMD5)
    Function("startCalculateFileHash", startFileSHA256)
    Function("startZipFiles") { (files: [URL], destination: URL) -> String in
      self.startZipJob { report in try NativeZip.write(files, to: destination, progress: report) }
    }
    Function("startUnzipFile") { (file: URL, directory: URL) -> String in
      self.startZipJob { report in try await NativeUnzip.extract(file, to: directory, progress: report) }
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
      self.startFileJob { jobId in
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
      try NativeFile.copy(file, to: destination)
    }
    Function("startCopyFile") { (file: URL, destination: URL) -> String in
      self.startFileJob { _ in
        try NativeFile.copy(file, to: destination, cancellable: true)
        return "success"
      }
    }
    AsyncFunction("presentFilePreview") { (file: URL, promise: Promise) in
      // The main queue receives requests in bridge order. Only the most recent may present.
      self.previewRequest?.cancel()
      self.previewRequest = Task { @MainActor in
        do {
          let supported = try await self.replaceFilePreview(with: file)
          promise.resolve(supported)
        } catch is CancellationError {
          // A later Open superseded this request; there is no error to display.
          promise.resolve(true)
        } catch {
          promise.reject(error)
        }
      }
    }.runOnQueue(.main)
    AsyncFunction("saveImageToPhotoLibrary") { (file: URL) async throws in
      guard file.isFileURL, let source = CGImageSourceCreateWithURL(file as CFURL, nil),
            let identifier = CGImageSourceGetType(source) as String?, let type = UTType(identifier),
            type.conforms(to: .image), type != .svg, CGImageSourceGetCount(source) > 0 else {
        throw CocoaError(.fileReadCorruptFile)
      }
      let access = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
      guard access == .authorized || access == .limited else {
        throw CocoaError(.fileWriteNoPermission)
      }
      try await PHPhotoLibrary.shared().performChanges {
        PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: file, options: nil)
      }
    }
    AsyncFunction("hasClipboardImage") { () async -> Bool in
      await NativeClipboardImage.hasImage()
    }
    AsyncFunction("saveClipboardImageToFile") { (directory: URL) async throws -> [String: Any]? in
      try await NativeClipboardImage.save(to: directory)
    }
    AsyncFunction("setClipboardImageFromFile") { (file: URL) async throws -> Bool in
      try await NativeClipboardImage.copy(from: file)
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

  private func startZipJob(_ work: @escaping ((Int64, Int64) -> Void) async throws -> Void) -> String {
    startFileJob { jobId in
      try await work { bytes, total in
        self.sendEvent("onZipProgress", [
          "jobId": jobId, "progress": total > 0 ? Double(bytes) / Double(total) : -1,
          "bytesWritten": bytes, "totalBytes": total
        ])
      }
      return "success"
    }
  }

  func startFileJob(_ work: @escaping (String) async throws -> String) -> String {
    startJob { jobId, finish in
      let task = Task.detached(priority: .utility) {
        do {
          finish(.success(try await work(jobId)))
        } catch is CancellationError {
          finish(.failure(Exception(name: "Cancelled", description: "Operation was cancelled", code: "CANCELLED")))
        } catch {
          finish(.failure(UnexpectedException(error)))
        }
      }
      return task.cancel
    }
  }

  func startJob(_ start: @escaping (String, @escaping JobCompletion) throws -> () -> Void) -> String {
    let jobId = UUID().uuidString
    jobQueue.async {
      do {
        let cancel = try start(jobId) { [weak self] result in
          self?.finishJob(jobId, with: result)
        }
        self.jobs[jobId] = .running(cancel: cancel, waiter: nil)
      } catch {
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

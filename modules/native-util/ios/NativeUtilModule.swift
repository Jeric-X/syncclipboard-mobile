import CoreLocation
import Darwin
import ExpoModulesCore
import Foundation
import ImageIO
import Network
import OSLog
import Photos
import QuickLook
import UIKit
import UniformTypeIdentifiers
import UserNotifications
import WidgetKit

private enum WidgetAppearance {
  static var defaults: UserDefaults? {
    if let bundleID = Bundle.main.bundleIdentifier, !bundleID.isEmpty {
      let group = "group.\(bundleID)"
      if FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) != nil {
        return UserDefaults(suiteName: group)
      }
    }
    guard let group = Bundle.main.object(forInfoDictionaryKey: "ExpoShareIntoAppGroupId") as? String,
          FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) != nil else {
      return nil
    }
    return UserDefaults(suiteName: group)
  }

  static var artwork: URL? {
    Bundle.main.builtInPlugInsURL?.appendingPathComponent("QuickWidgets.appex/QuickWidgetArt", isDirectory: true)
  }
}

private struct LocalNotificationOptions: Record {
  @Field var id: Int
  @Field var title: String
  @Field var content: String
}

/// 系统只弱引用代理。仅为本模块发送的本地通知请求前台横幅。
private final class LocalNotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
  static let shared = LocalNotificationDelegate()
  static let prefix = "native-util."

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    let local = notification.request.identifier.hasPrefix(Self.prefix)
    completionHandler(local ? [.banner] : [])
  }
}

/// 仅检查和申请使用期间的精确位置权限，不启动定位或读取坐标。
private final class WifiLocationPermission: NSObject, CLLocationManagerDelegate {
  private lazy var manager = CLLocationManager()
  private var pending: [(String) -> Void] = []

  // CLLocationManager 和代理均在主队列上使用。
  func check(request: Bool, completion: @escaping (String) -> Void) {
    // 总开关独立于 App 授权。在后台查询，关闭时不发起授权请求。
    DispatchQueue.global(qos: .userInitiated).async {
      let enabled = CLLocationManager.locationServicesEnabled()
      DispatchQueue.main.async {
        guard enabled else {
          completion("disabled")
          return
        }
        self.checkAppPermission(request: request, completion: completion)
      }
    }
  }

  private func checkAppPermission(request: Bool, completion: @escaping (String) -> Void) {
    guard request, manager.authorizationStatus == .notDetermined else {
      resolve(completion)
      return
    }
    guard UIApplication.shared.applicationState == .active else {
      completion("undetermined")
      return
    }
    pending.append(completion)
    if pending.count == 1 {
      manager.delegate = self
      manager.requestWhenInUseAuthorization()
    }
  }

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    if manager.authorizationStatus != .notDetermined {
      finishPending()
    }
  }

  // 退后台可能打断系统弹窗，此时以当前状态结束等待，允许用户返回后重试。
  func finishPending() {
    guard !pending.isEmpty else { return }
    let callbacks = pending
    pending.removeAll()
    check(request: false) { state in callbacks.forEach { $0(state) } }
  }

  private func resolve(_ completion: @escaping (String) -> Void) {
    switch manager.authorizationStatus {
    case .notDetermined:
      completion("undetermined")
    case .authorizedAlways, .authorizedWhenInUse:
      completion(manager.accuracyAuthorization == .fullAccuracy ? "granted" : "limited")
    case .restricted:
      completion("restricted")
    case .denied:
      completion("blocked")
    @unknown default:
      completion("unavailable")
    }
  }
}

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
  private let previewSession = ModalPresentation.Session()
  private let wifiPermission = WifiLocationPermission()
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
  }

  public func definition() -> ModuleDefinition {
    Name("NativeUtilModule")

    Function("getWidgetAppearance") { () -> [String: Any] in
      let style = WidgetAppearance.defaults?.string(forKey: "quickWidgetStyle") ?? "classic"
      return [
        "style": style,
        "artworkRoot": WidgetAppearance.artwork?.absoluteString ?? "",
        "simplifiedChinese": Bundle.main.preferredLocalizations.first == "zh-Hans"
      ]
    }

    AsyncFunction("setWidgetStyle") { (style: String) in
      guard let defaults = WidgetAppearance.defaults,
            let directory = WidgetAppearance.artwork,
            try FileManager.default.contentsOfDirectory(atPath: directory.path).contains(style + ".webp") else {
        throw NSError(domain: "QuickWidgets", code: 1, userInfo: [
          NSLocalizedDescriptionKey: "Widget art or shared app group unavailable."
        ])
      }
      defaults.set(style, forKey: "quickWidgetStyle")
      WidgetCenter.shared.reloadAllTimelines()
    }
    Events("onUploadProgress", "onDownloadProgress", "onHashProgress", "onZipProgress", "onCopyProgress")

    OnCreate {
      let notifications = UNUserNotificationCenter.current()
      if notifications.delegate == nil {
        notifications.delegate = LocalNotificationDelegate.shared
      }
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
          try NativeFile.copy(file, to: snapshot)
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

    Function("startDownloadFile") { (url: URL, headers: [String: String], file: URL, sha256Header: String?) -> String in
      self.startTransfer(.download(file, sha256Header), url: url, headers: headers)
    }

    Function("startUploadMultipart") { (url: URL, headers: [String: String], fields: [String: String], file: URL?) -> String in
      self.startTransfer(.multipart(fields, file), url: url, headers: headers)
    }

    Function("startNetworkPathCheck") { (origin: String?) -> String in
      self.startJob("NetworkPath") { _, finish in
        self.checkNetworkPath(origin) { finish(.success($0)) }
      }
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
      self.startCopyJob("CopyToDirectory") { report in
        try await NativeFile.copyToDirectory(file, directory: directory, name: name, overwrite: overwrite, progress: report)
      }
    }
    Function("startCopyFile") { (file: URL, destination: URL) -> String in
      self.startCopyJob("CopyFile") { report in
        try NativeFile.copy(file, to: destination, progress: report)
      }
    }
    Function("setNativeLogLevel") { (severity: Int) in NativeLogger.setLogLevel(severity) }
    Function("collectCrashLogs") { (since: Double) in CrashLogs.collect(since: since) }
    Function("markLogsCleared") { CrashLogs.markCleared() }
    // 用户导出或清除日志时，先等待已经排队的写入。
    Function("flushNativeLogs") { NativeLogger.queue.sync {} }
    OnAppEntersBackground { self.wifiPermission.finishPending() }
    // 区分从未询问和已拒绝，只有用户主动申请时才弹出系统授权框。
    AsyncFunction("notificationPermission") { (request: Bool) async throws -> String in
      let center = UNUserNotificationCenter.current()
      let settings = await center.notificationSettings()
      switch settings.authorizationStatus {
      case .notDetermined:
        guard request else { return "undetermined" }
        let granted = try await center.requestAuthorization(options: [.alert])
        return granted ? "granted" : "denied"
      case .authorized:
        return "granted"
      default:
        return "denied"
      }
    }
    AsyncFunction("showNotification") { (options: LocalNotificationOptions) async throws -> Bool in
      let center = UNUserNotificationCenter.current()
      let settings = await center.notificationSettings()
      guard settings.authorizationStatus == .authorized else { return false }
      let content = UNMutableNotificationContent()
      content.title = options.title
      content.body = options.content
      let identifier = LocalNotificationDelegate.prefix + String(options.id)
      try await center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
      return true
    }
    AsyncFunction("wifiLocationPermission") { (request: Bool, promise: Promise) in
      self.wifiPermission.check(request: request) { promise.resolve($0) }
    }.runOnQueue(.main)
    AsyncFunction("shareLogArchive") { (file: URL, promise: Promise) in
      guard file.isFileURL, FileManager.default.isReadableFile(atPath: file.path) else {
        NativeLogger.log(.error, tag: "ShareLogs", message: "Archive is unreadable")
        throw CocoaError(.fileReadNoSuchFile)
      }
      guard let presenter = self.appContext?.utilities?.currentViewController(),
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
      Task { @MainActor in
        do {
          try await ModalPresentation.present(sheet, from: presenter)
        } catch {
          sheet.completionWithItemsHandler = nil
          NativeLogger.failure(error, tag: "ShareLogs")
          promise.reject(error)
        }
      }
    }.runOnQueue(.main)
    AsyncFunction("presentFilePreview") { (file: URL, promise: Promise) in
      MainActor.assumeIsolated {
        let request = self.previewSession.replace {
          guard file.isFileURL, FileManager.default.isReadableFile(atPath: file.path) else {
            throw CocoaError(.fileReadNoSuchFile)
          }
          guard QLPreviewController.canPreview(file as NSURL) else { return nil }
          let source = FilePreviewSource(file: file)
          let preview = QLPreviewController()
          preview.dataSource = source
          return (preview, source)
        }
        Task { @MainActor in
          do {
            let supported = try await request.value
            NativeLogger.log(supported ? .debug : .warning, tag: "FilePreview",
                             message: supported ? "Presented" : "Unsupported format")
            promise.resolve(supported)
          } catch is CancellationError {
            NativeLogger.log(.debug, tag: "FilePreview", message: "Replaced by newer request")
            promise.resolve(true)
          } catch {
            NativeLogger.failure(error, tag: "FilePreview")
            promise.reject(error)
          }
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

  // 默认只观察当前路径。用户主动检查时才连接目标，不发送 HTTP 请求或认证信息。
  private func checkNetworkPath(_ origin: String?, complete: @escaping (String) -> Void) -> () -> Void {
    var stop: (() -> Void)?
    // 状态、超时和取消均在 jobQueue 上串行处理，忽略取消后的回调。
    func finish(_ result: String) {
      guard let cancel = stop else { return }
      stop = nil
      cancel()
      complete(result)
    }
    func reason(_ path: NWPath?) -> String {
      guard let path, path.status == .unsatisfied else { return "" }
      if #available(iOS 17.0, *), path.unsatisfiedReason == .vpnInactive {
        return "vpnInactive"
      }
      switch path.unsatisfiedReason {
      case .wifiDenied: return "wifiDenied"
      case .cellularDenied: return "cellularDenied"
      case .localNetworkDenied: return "localNetworkDenied"
      default: return "unknown"
      }
    }

    if let origin {
      // 代理或自动代理配置下，直连的结果不能代表原请求。
      guard let url = URL(string: origin), let host = url.host,
            let scheme = url.scheme, scheme == "http" || scheme == "https",
            let number = UInt16(exactly: url.port ?? (scheme == "https" ? 443 : 80)),
            number > 0, let port = NWEndpoint.Port(rawValue: number),
            let settings = CFNetworkCopySystemProxySettings()?.takeRetainedValue(),
            let proxies = CFNetworkCopyProxiesForURL(url as CFURL, settings).takeRetainedValue() as? [[String: Any]],
            proxies.count == 1,
            proxies.first?[kCFProxyTypeKey as String] as? String == kCFProxyTypeNone as String else {
        complete("")
        return {}
      }
      let connection = NWConnection(host: NWEndpoint.Host(host), port: port, using: .tcp)
      stop = { connection.cancel() }
      connection.stateUpdateHandler = { [weak connection] state in
        switch state {
        case .waiting, .failed:
          finish(reason(connection?.currentPath))
        case .ready, .cancelled:
          finish("")
        default: break
        }
      }
      connection.start(queue: jobQueue)
    } else {
      let monitor = NWPathMonitor()
      stop = { monitor.cancel() }
      monitor.pathUpdateHandler = { path in finish(reason(path)) }
      monitor.start(queue: jobQueue)
    }
    jobQueue.asyncAfter(deadline: .now() + .seconds(1)) { finish("") }
    return { finish("") }
  }

  private func startCopyJob(_ operation: String, _ work: @escaping ((Int64, Int64) -> Void) async throws -> Void) -> String {
    startFileJob(operation) { jobId in
      try await work { bytes, total in
        self.sendEvent("onCopyProgress", [
          "jobId": jobId, "progress": total > 0 ? Double(bytes) / Double(total) : 1,
          "bytesCopied": bytes, "totalBytes": total
        ])
      }
      return "success"
    }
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
  // NativeLogLevel 与 JS 的 LOG_LEVELS 顺序一致。首次同步前只记录错误。
  private static let levelKey = "NativeLogger.minimumLevel"

  fileprivate static func setLogLevel(_ severity: Int) {
    UserDefaults.standard.set(severity, forKey: levelKey)
  }

  static let queue = DispatchQueue(label: "SyncClipboard.NativeLogger")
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
    let minimum = UserDefaults.standard.object(forKey: levelKey) as? Int ?? NativeLogLevel.error.rawValue
    guard level.rawValue >= minimum else { return }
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

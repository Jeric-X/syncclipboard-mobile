import CryptoKit
import Foundation
import MachO

/// 现场异常和系统诊断共用导出目录与保留周期。
enum CrashLogFiles {
  private static let previous = NSGetUncaughtExceptionHandler()
  private static let directory = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)
    .first?.appendingPathComponent("logs", isDirectory: true)

  private static let registration: Void = {
    // 安装前保存旧处理器，避免首次崩溃时才惰性读取到自己。
    _ = previous
    _ = directory
    NSSetUncaughtExceptionHandler { exception in
      defer { previous?(exception) }
      guard let directory else { return }
      // 崩溃可能就在日志队列上，直接同步写入，不等待队列。
      try? writeException(exception, directory: directory)
    }
  }()

  static func installExceptionHandler() {
    _ = registration
  }

  static func writeException(_ exception: NSException, directory: URL) throws {
    let timestamp = Int64(Date().timeIntervalSince1970 * 1000)
    let pid = ProcessInfo.processInfo.processIdentifier
    let info = Bundle.main.infoDictionary
    let addresses = exception.callStackReturnAddresses
    var report: [String: Any] = [
      "source": "NSException",
      "timestampMs": timestamp,
      "pid": pid,
      "mainThread": Thread.isMainThread,
      "osVersion": ProcessInfo.processInfo.operatingSystemVersionString,
      "exceptionName": exception.name.rawValue,
      "callStackSymbols": exception.callStackSymbols,
      "callStackReturnAddresses": addresses,
      "binaryImages": binaryImages(for: addresses)
    ]
    report["thread"] = Thread.current.name
    report["applicationVersion"] = info?["CFBundleShortVersionString"]
    report["build"] = info?["CFBundleVersion"]
    report["exceptionReason"] = exception.reason
    let data = try JSONSerialization.data(withJSONObject: report, options: [.sortedKeys, .prettyPrinted])
    let file = directory.appendingPathComponent("crash_\(timestamp)_\(pid).txt")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try data.write(to: file, options: .atomic)
  }

  // 只收集栈中涉及的镜像，保留地址与 UUID，便于从同版本的多次构建中选择 dSYM。
  static func binaryImages(for addresses: [NSNumber]) -> [[String: Any]] {
    var seen = Set<UInt>()
    var images: [[String: Any]] = []
    for address in addresses {
      var info = Dl_info()
      guard let pc = UnsafeRawPointer(bitPattern: address.uintValue),
            dladdr(pc, &info) != 0, let base = info.dli_fbase, let path = info.dli_fname else { continue }
      let start = UInt(bitPattern: base)
      guard seen.insert(start).inserted else { continue }
      var image: [String: Any] = [
        "name": URL(fileURLWithPath: String(cString: path)).lastPathComponent,
        "loadAddress": start
      ]
      image["uuid"] = imageUUID(at: base)
      images.append(image)
    }
    return images
  }

  private static func imageUUID(at base: UnsafeRawPointer) -> String? {
    let header = base.load(as: mach_header_64.self)
    guard header.magic == MH_MAGIC_64 else { return nil }
    var command = base.advanced(by: MemoryLayout<mach_header_64>.size)
    var remaining = Int(header.sizeofcmds)
    for _ in 0..<header.ncmds {
      guard remaining >= MemoryLayout<load_command>.size else { return nil }
      let entry = command.loadUnaligned(as: load_command.self)
      let size = Int(entry.cmdsize)
      guard size >= MemoryLayout<load_command>.size, size <= remaining else { return nil }
      if entry.cmd == LC_UUID, size >= MemoryLayout<uuid_command>.size {
        return UUID(uuid: command.loadUnaligned(as: uuid_command.self).uuid).uuidString
      }
      command = command.advanced(by: size)
      remaining -= size
    }
    return nil
  }

  private static let cutoffFile = "cleared-through-ms"

  static func clear(directory: URL, markers: URL, at date: Date = Date()) throws {
    let files = FileManager.default
    let cutoff = Int64(date.timeIntervalSince1970 * 1000)
    try files.createDirectory(at: markers, withIntermediateDirectories: true)
    try Data(String(cutoff).utf8).write(to: markers.appendingPathComponent(cutoffFile), options: .atomic)
    guard files.fileExists(atPath: directory.path) else { return }
    for name in try files.contentsOfDirectory(atPath: directory.path) {
      guard name.hasPrefix("crash_"), name.hasSuffix(".txt") else { continue }
      try Data().write(to: markers.appendingPathComponent(name), options: .atomic)
      try files.removeItem(at: directory.appendingPathComponent(name))
    }
  }

  /// 订阅与历史读取可能交付同一份报告，同一批次内完全相同的多次崩溃仍分别保留。
  static func writeMetricKit(_ report: [String: Any], end: Int64, directory: URL,
                             occurrences: inout [Data: Int], markers: URL) throws {
    // 系统诊断可能晚于现场日志送达。跨越清空时间的批次仍可能包含新崩溃。
    let cutoffFileURL = markers.appendingPathComponent(cutoffFile)
    if FileManager.default.fileExists(atPath: cutoffFileURL.path) {
      let value = try String(contentsOf: cutoffFileURL, encoding: .utf8)
      if let cutoff = Int64(value), end <= cutoff, cutoff <= Int64(Date().timeIntervalSince1970 * 1000) {
        return
      }
    }
    // 新增的异常字段不参与旧报告的标识计算，升级后仍能识别已有文件和清空标记。
    var identity = report
    identity.removeValue(forKey: "exceptionName")
    identity.removeValue(forKey: "exceptionReason")
    let key = try JSONSerialization.data(withJSONObject: identity, options: [.sortedKeys, .prettyPrinted])
    let digest = Data(SHA256.hash(data: key))
    let index = occurrences[digest, default: 0]
    occurrences[digest] = index + 1
    let id = digest.prefix(8).reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
    let identifier = String(format: "%020llu", id)
    let file = directory.appendingPathComponent("crash_\(end)_\(identifier)\(index).txt")
    let marker = markers.appendingPathComponent(file.lastPathComponent)
    guard !FileManager.default.fileExists(atPath: marker.path),
          !FileManager.default.fileExists(atPath: file.path) else { return }
    let data = try JSONSerialization.data(withJSONObject: report, options: [.sortedKeys, .prettyPrinted])
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try data.write(to: file, options: .atomic)
  }
}

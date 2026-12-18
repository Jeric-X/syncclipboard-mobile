import CryptoKit
import Foundation
import MetricKit

/// 订阅者随进程存活。所有读取、回调和清空标记均在原生日志队列中串行处理。
final class CrashLogs: NSObject, MXMetricManagerSubscriber {
  private static let shared = CrashLogs()
  private var previousDays: Int?

  // 每条已清空的报告只留一个空文件。文件名与日志对应，单个标记损坏不影响其他报告。
  private static func markerDirectory() throws -> URL {
    let library = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                              appropriateFor: nil, create: true)
    return library.appendingPathComponent("cleared-crash-logs", isDirectory: true)
  }

  static func collect(since: Double) {
    let calendar = Calendar.current
    let start = Date(timeIntervalSince1970: since / 1000)
    let days = calendar.dateComponents([.day], from: start, to: calendar.startOfDay(for: Date())).day ?? 0
    NativeLogger.queue.async {
      let manager = MXMetricManager.shared
      if shared.previousDays == nil {
        manager.add(shared)
      }
      shared.previousDays = days
      let history = manager.pastDiagnosticPayloads
      shared.save(history, since: Int64(since))
      do {
        let markers = try markerDirectory()
        guard FileManager.default.fileExists(atPath: markers.path) else { return }
        // 时区变化可能使本地零点回退。系统仍保留的报告以及边界附近的空标记暂不清理。
        let available = Set(history.map { milliseconds($0.timeStampEnd) })
        let cutoff = Int64(since) - 48 * 60 * 60 * 1000
        for file in try FileManager.default.contentsOfDirectory(at: markers, includingPropertiesForKeys: nil) {
          let parts = file.lastPathComponent.split(separator: "_")
          guard parts.count == 3, let end = Int64(parts[1]), end < cutoff, !available.contains(end) else { continue }
          try FileManager.default.removeItem(at: file)
        }
      } catch {
        NativeLogger.failure(error, tag: "CrashLogs")
      }
    }
  }

  /// 在同一队列中标记并删除，避免误删清空期间新到的诊断。
  static func markCleared() -> Bool {
    NativeLogger.queue.sync {
      do {
        let documents = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask,
                                                    appropriateFor: nil, create: true)
        let logs = documents.appendingPathComponent("logs", isDirectory: true)
        guard FileManager.default.fileExists(atPath: logs.path) else { return true }
        try clear(directory: logs, markers: markerDirectory())
        return true
      } catch {
        NativeLogger.failure(error, tag: "CrashLogs")
        return false
      }
    }
  }

  static func clear(directory: URL, markers: URL) throws {
    let files = FileManager.default
    for name in try files.contentsOfDirectory(atPath: directory.path) {
      guard name.hasPrefix("crash_"), name.hasSuffix(".txt") else { continue }
      try files.createDirectory(at: markers, withIntermediateDirectories: true)
      try Data().write(to: markers.appendingPathComponent(name), options: .atomic)
      try files.removeItem(at: directory.appendingPathComponent(name))
    }
  }

  func didReceive(_ payloads: [MXDiagnosticPayload]) {
    NativeLogger.queue.async {
      let calendar = Calendar.current
      guard let days = self.previousDays,
            let start = calendar.date(byAdding: .day, value: -days, to: calendar.startOfDay(for: Date())) else { return }
      self.save(payloads, since: Self.milliseconds(start))
    }
  }

  private static func milliseconds(_ date: Date) -> Int64 {
    Int64(date.timeIntervalSince1970 * 1000)
  }

  private func save(_ payloads: [MXDiagnosticPayload], since firstDay: Int64) {
    guard let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
    let directory = documents.appendingPathComponent("logs", isDirectory: true)
    for payload in payloads {
      // MetricKit 只提供报告区间，不把结束时间当作精确的崩溃时刻。
      let end = Self.milliseconds(payload.timeStampEnd)
      guard end >= firstDay else { continue }
      var occurrences: [Data: Int] = [:]
      for crash in payload.crashDiagnostics ?? [] {
        do {
          // 只保留定位调用栈所需的字段，异常名称和消息可能包含业务数据。
          var report: [String: Any] = [
            "source": "MetricKit",
            "payloadBeginMs": Self.milliseconds(payload.timeStampBegin),
            "payloadEndMs": end,
            "applicationVersion": crash.applicationVersion,
            "build": crash.metaData.applicationBuildVersion,
            "osVersion": crash.metaData.osVersion,
            "deviceType": crash.metaData.deviceType,
            "callStackTree": try JSONSerialization.jsonObject(with: crash.callStackTree.jsonRepresentation())
          ]
          report["signal"] = crash.signal
          report["exceptionType"] = crash.exceptionType
          report["exceptionCode"] = crash.exceptionCode
          try Self.write(report, end: end, directory: directory, occurrences: &occurrences, markers: Self.markerDirectory())
        } catch {
          NativeLogger.failure(error, tag: "CrashLogs")
        }
      }
    }
  }

  /// 订阅与历史读取可能交付同一份报告，同一批次内完全相同的多次崩溃仍分别保留。
  static func write(_ report: [String: Any], end: Int64, directory: URL, occurrences: inout [Data: Int],
                    markers: URL) throws {
    let data = try JSONSerialization.data(withJSONObject: report, options: [.sortedKeys, .prettyPrinted])
    let digest = Data(SHA256.hash(data: data))
    let index = occurrences[digest, default: 0]
    occurrences[digest] = index + 1
    let id = digest.prefix(8).reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
    let identifier = String(format: "%020llu", id)
    let file = directory.appendingPathComponent("crash_\(end)_\(identifier)\(index).txt")
    let marker = markers.appendingPathComponent(file.lastPathComponent)
    guard !FileManager.default.fileExists(atPath: marker.path),
          !FileManager.default.fileExists(atPath: file.path) else { return }
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try data.write(to: file, options: .atomic)
  }
}

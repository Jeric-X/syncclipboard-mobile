import ExpoModulesCore
import Foundation
import MetricKit

/// 在 JS 和原生模块初始化前注册，避免启动阶段的未捕获异常缺少现场日志。
public final class CrashLogAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func subscriberDidRegister() {
    CrashLogFiles.installExceptionHandler()
  }
}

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
        try CrashLogFiles.clear(directory: logs, markers: markerDirectory())
        return true
      } catch {
        NativeLogger.failure(error, tag: "CrashLogs")
        return false
      }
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
          if #available(iOS 17.0, *), let reason = crash.exceptionReason {
            report["exceptionName"] = reason.exceptionName
            report["exceptionReason"] = reason.composedMessage
          }
          try CrashLogFiles.writeMetricKit(report, end: end, directory: directory,
                                           occurrences: &occurrences, markers: Self.markerDirectory())
        } catch {
          NativeLogger.failure(error, tag: "CrashLogs")
        }
      }
    }
  }
}

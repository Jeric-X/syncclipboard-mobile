import XCTest
@testable import CrashLogStorage

final class CrashLogsTests: XCTestCase {
  func testStackImagesHaveUniqueLoadAddressesAndUsableUUIDs() throws {
    let frames = Thread.callStackReturnAddresses
    let images = CrashLogFiles.binaryImages(for: frames + frames)
    let bases = images.compactMap { $0["loadAddress"] as? UInt }
    XCTAssertFalse(images.isEmpty)
    XCTAssertEqual(Set(bases).count, images.count)
    let image = try XCTUnwrap(images.first)
    let uuid = try XCTUnwrap(image["uuid"] as? String)
    XCTAssertNotNil(UUID(uuidString: uuid))
  }

  func testUncaughtExceptionPreservesMultilineReasonAndClearsWithOtherLogs() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let logs = root.appendingPathComponent("logs")
    let reason = "分享失败\nsecond line"
    let exception = NSException(name: .invalidArgumentException, reason: reason, userInfo: nil)
    try CrashLogFiles.writeException(exception, directory: logs)

    let names = try FileManager.default.contentsOfDirectory(atPath: logs.path)
    XCTAssertEqual(names.count, 1)
    let name = try XCTUnwrap(names.first)
    XCTAssertNotNil(name.range(of: #"^crash_\d+_\d+\.txt$"#, options: .regularExpression))
    let data = try Data(contentsOf: logs.appendingPathComponent(name))
    let report = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    XCTAssertEqual(report["exceptionName"] as? String, exception.name.rawValue)
    XCTAssertEqual(report["exceptionReason"] as? String, reason)
    try CrashLogFiles.clear(directory: logs, markers: root.appendingPathComponent("markers"))
    XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: logs.path).isEmpty)
  }

  func testClearRejectsDelayedMetricKitReportButAllowsLaterInterval() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let logs = root.appendingPathComponent("logs")
    let markers = root.appendingPathComponent("markers")
    let exception = NSException(name: .invalidArgumentException, reason: "old", userInfo: nil)
    try CrashLogFiles.writeException(exception, directory: logs)
    let now = Date()
    let cutoff = Int64(now.timeIntervalSince1970 * 1000)
    try CrashLogFiles.clear(directory: logs, markers: markers, at: now)

    var seen: [Data: Int] = [:]
    let report = ["source": "MetricKit", "exceptionReason": "old"]
    try CrashLogFiles.writeMetricKit(report, end: cutoff, directory: logs, occurrences: &seen, markers: markers)
    XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: logs.path).isEmpty)
    try CrashLogFiles.writeMetricKit(report, end: cutoff + 1, directory: logs, occurrences: &seen, markers: markers)
    XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: logs.path).count, 1)
  }

  func testNewExceptionFieldsRespectExistingMetricKitFilesAndClearMarkers() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let logs = root.appendingPathComponent("logs")
    let markers = root.appendingPathComponent("markers")
    func deliver(_ report: [String: Any]) throws {
      var seen: [Data: Int] = [:]
      try CrashLogFiles.writeMetricKit(report, end: 123, directory: logs, occurrences: &seen, markers: markers)
    }

    var report = ["source": "MetricKit"]
    try deliver(report)
    report["exceptionName"] = "NSInvalidArgumentException"
    report["exceptionReason"] = "invalid value"
    try deliver(report)
    XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: logs.path).count, 1)
    try CrashLogFiles.clear(directory: logs, markers: markers, at: Date(timeIntervalSince1970: 0))
    try deliver(report)
    XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: logs.path).isEmpty)
  }
}

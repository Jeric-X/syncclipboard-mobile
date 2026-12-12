import Foundation

@main
struct NativeFileCopyTests {
  static func main() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: directory) }

    let original = Data(repeating: 0x61, count: 1024 * 1024)
    let suffix = Data("追加的日志\n".utf8)
    var failures = 0
    for scenario in ["append", "truncate", "truncateToZero", "unchanged", "empty"] {
      do {
        let source = directory.appendingPathComponent("source")
        let destination = directory.appendingPathComponent("result")
        var expected = scenario == "empty" ? Data() : original
        try expected.write(to: source)
        let writer = try FileHandle(forWritingTo: source)
        defer { try? writer.close() }
        var lastProgress: (Int64, Int64)?
        var mutationError: Error?
        try await NativeFile.copyToDirectory(source, directory: directory, name: "result", overwrite: true) { bytes, total in
          defer { lastProgress = (bytes, total) }
          guard lastProgress == nil, bytes < total else { return }
          do {
            if scenario == "append" {
              try writer.seekToEnd()
              try writer.write(contentsOf: suffix)
              expected.append(suffix)
            } else if scenario == "truncate" {
              try writer.truncate(atOffset: UInt64(bytes + 1))
              expected = expected.prefix(Int(bytes + 1))
            } else if scenario == "truncateToZero" {
              try writer.truncate(atOffset: 0)
              expected = Data()
            }
          } catch {
            mutationError = error
          }
        }
        if let mutationError { throw mutationError }
        let expectedSize = Int64(expected.count)
        let contents = try Data(contentsOf: destination)
        guard contents == expected, lastProgress?.0 == expectedSize, lastProgress?.1 == expectedSize,
              scenario != "append" || expected.count > original.count,
              scenario != "truncate" || expected.count < original.count,
              scenario != "truncateToZero" || expected.isEmpty else {
          throw CocoaError(.fileReadCorruptFile)
        }
        print("PASS", scenario)
      } catch {
        print("FAIL", scenario, error)
        failures += 1
      }
    }
    if failures > 0 { exit(1) }
  }
}

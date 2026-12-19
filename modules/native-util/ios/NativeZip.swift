import Darwin
import Foundation
import ZIPFoundation

enum NativeZip {
  private struct Input {
    let name: String
    let source: URL
    let size: Int64

    init(_ file: URL) throws {
      guard file.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
      name = file.lastPathComponent
      guard !name.contains("\\") else {
        throw CocoaError(.fileWriteInvalidFileName, userInfo: [NSFilePathErrorKey: name])
      }
      source = file.resolvingSymlinksInPath()
      let info = try source.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
      guard info.isRegularFile == true, let length = info.fileSize else { throw POSIXError(.EINVAL) }
      size = Int64(length)
    }

    func add(to archive: Archive, advance: (Int64) -> Void) throws {
      let handle = try FileHandle(forReadingFrom: source)
      defer { try? handle.close() }
      guard try handle.seekToEnd() == UInt64(size) else { throw CocoaError(.fileReadCorruptFile) }
      try handle.seek(toOffset: 0)
      // ZIPFoundation chooses its local header before compression. Reserve 1% for deflate
      // overhead below the ZIP32 limit. Larger inputs already have a ZIP64 header.
      let zip64Limit = Int64(UInt32.max)
      let nearLimit = ((zip64Limit - zip64Limit / 100)..<zip64Limit).contains(size)
      let method: CompressionMethod = nearLimit ? .none : .deflate
      try archive.addEntry(with: name, type: .file, uncompressedSize: size,
                           compressionMethod: method, bufferSize: 256 * 1024) { _, count in
        try Task.checkCancellation()
        if count == 0 { return Data() }
        let chunk = try autoreleasepool { try handle.read(upToCount: count) }
        guard let chunk, chunk.count == count else { throw CocoaError(.fileReadCorruptFile) }
        advance(Int64(count))
        return chunk
      }
      if let extra = try handle.read(upToCount: 1), !extra.isEmpty {
        throw CocoaError(.fileReadCorruptFile)
      }
    }
  }

  static func write(_ files: [URL], to destination: URL, progress: (Int64, Int64) -> Void) throws {
    guard destination.isFileURL else { throw CocoaError(.fileWriteUnsupportedScheme) }
    var names = Set<String>()
    let inputs = try files.map { file in
      try Task.checkCancellation()
      let input = try Input(file)
      guard names.insert(input.name).inserted else {
        throw CocoaError(.fileWriteFileExists, userInfo: [NSFilePathErrorKey: input.name])
      }
      return input
    }
    let total = inputs.reduce(Int64(0)) { $0 + $1.size }
    let temporary = destination.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: temporary) }
    do {
      let archive = try Archive(url: temporary, accessMode: .create)
      var processed: Int64 = 0
      var nextReport: TimeInterval = 0
      for input in inputs {
        try Task.checkCancellation()
        try input.add(to: archive) { count in
          processed += count
          let now = ProcessInfo.processInfo.systemUptime
          if now >= nextReport && processed < total {
            progress(processed, total)
            nextReport = now + 0.5
          }
        }
      }
    }
    try Task.checkCancellation()
    try verifyDirectory(at: temporary, inputs: inputs)
    try Task.checkCancellation()
    guard rename(temporary.path, destination.path) == 0 else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
    progress(total, total)
  }

  private static func verifyDirectory(at temporary: URL, inputs: [Input]) throws {
    // Our archives have no comment. Reject a truncated flush before the reader scans for a footer.
    let handle = try FileHandle(forReadingFrom: temporary)
    defer { try? handle.close() }
    let size = try handle.seekToEnd()
    let footerSize: UInt64 = 22
    guard size >= footerSize else { throw CocoaError(.fileReadCorruptFile) }
    try handle.seek(toOffset: size - footerSize)
    guard try handle.read(upToCount: 4) == Data([0x50, 0x4b, 0x05, 0x06]) else {
      throw CocoaError(.fileReadCorruptFile)
    }
    let archive = try Archive(url: temporary, accessMode: .read)
    let entries = archive.makeIterator()
    for input in inputs {
      try Task.checkCancellation()
      guard let entry = entries.next(), entry.path == input.name, entry.uncompressedSize == UInt64(input.size) else {
        throw CocoaError(.fileReadCorruptFile)
      }
    }
    guard entries.next() == nil else { throw CocoaError(.fileReadCorruptFile) }
  }
}

import Darwin
import Foundation

enum NativeFile {
  static func copy(_ source: URL, to destination: URL, cancellable: Bool = false) throws {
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

    if cancellable {
      try Task.checkCancellation()
      if !cloneWritableFile(sourceFile, to: temporary) {
        _ = try stage(sourceFile, at: temporary) { _, _ in }
      }
    } else {
      try files.copyItem(at: sourceFile, to: temporary)
    }
    // Photos can supply a read-only original. The app opens its own copy for hashing.
    try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: temporary.path)
    if cancellable { try Task.checkCancellation() }
    guard rename(temporary.path, destination.path) == 0 else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
  }

  private static func cloneWritableFile(_ source: URL, to temporary: URL) -> Bool {
    // A clone inherits flags that can prevent chmod, rename, or cleanup of the temporary file.
    var info = stat()
    let restricted = UInt32(UF_IMMUTABLE | SF_IMMUTABLE | UF_APPEND | SF_APPEND | SF_NOUNLINK)
    guard stat(source.path, &info) == 0, info.st_flags & restricted == 0 else { return false }
    return clonefile(source.path, temporary.path, 0) == 0
  }

  static func copyToDirectory(_ source: URL, directory: URL, name: String, overwrite: Bool,
                              progress: (Int64, Int64) -> Void) async throws {
    guard source.isFileURL, directory.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
    let filename = name.isEmpty ? source.lastPathComponent : name
    guard !filename.isEmpty, filename != ".", filename != "..",
          !filename.utf8.contains(0), !filename.utf8.contains(0x2f) else { throw CocoaError(.fileWriteInvalidFileName) }

    try Task.checkCancellation()
    let scoped = directory.startAccessingSecurityScopedResource()
    defer { if scoped { directory.stopAccessingSecurityScopedResource() } }

    let files = FileManager.default
    let destination = directory.appendingPathComponent(filename, isDirectory: false)
    let staging = try files.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                appropriateFor: destination, create: true)
    defer { try? files.removeItem(at: staging) }
    let temporary = staging.appendingPathComponent("contents")
    let copied = try stage(source, at: temporary, progress: progress)

    // Coordinate only the final rename so a cancelled or failed copy leaves the old file intact.
    nonisolated(unsafe) let coordinator = NSFileCoordinator()
    try await withTaskCancellationHandler {
      try Task.checkCancellation()
      var coordinationError: NSError?
      var result: Result<Void, Error>?
      let options: NSFileCoordinator.WritingOptions = overwrite ? .forReplacing : []
      coordinator.coordinate(writingItemAt: destination, options: options, error: &coordinationError) { target in
        result = Result {
          try Task.checkCancellation()
          if !overwrite {
            try files.moveItem(at: temporary, to: target)
            return
          }
          guard rename(temporary.path, target.path) == 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
          }
        }
      }
      if let coordinationError {
        try Task.checkCancellation()
        throw coordinationError
      }
      guard let result else { throw CocoaError(.fileWriteUnknown) }
      try result.get()
    } onCancel: { coordinator.cancel() }
    progress(copied, copied)
  }

  private static func stage(_ source: URL, at temporary: URL, progress: (Int64, Int64) -> Void) throws -> Int64 {
    let sourceFile = source.resolvingSymlinksInPath()
    let info = try sourceFile.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
    guard info.isRegularFile == true else { throw POSIXError(.EINVAL) }
    // The source can grow or shrink during the copy. Its initial size only estimates progress.
    let estimatedSize = Int64(info.fileSize ?? 0)
    let reader = try FileHandle(forReadingFrom: sourceFile)
    defer { try? reader.close() }
    try Data().write(to: temporary, options: .withoutOverwriting)
    let writer = try FileHandle(forWritingTo: temporary)
    defer { try? writer.close() }

    var copied: Int64 = 0
    var nextReport: TimeInterval = 0
    while true {
      try Task.checkCancellation()
      let count: Int = try autoreleasepool {
        guard let chunk = try reader.read(upToCount: 256 * 1024) else { return 0 }
        try writer.write(contentsOf: chunk)
        return chunk.count
      }
      guard count > 0 else { break }
      copied += Int64(count)
      let now = ProcessInfo.processInfo.systemUptime
      if now >= nextReport && copied < estimatedSize {
        progress(copied, estimatedSize)
        nextReport = now + 0.5
      }
    }
    // A truncation behind the read offset can invalidate bytes already staged.
    let end = try reader.seekToEnd()
    if end < UInt64(copied) {
      try writer.truncate(atOffset: end)
      copied = Int64(end)
    }
    try writer.close()
    return copied
  }
}

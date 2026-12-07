import Darwin
import Foundation
import ZIPFoundation

enum NativeUnzip {
  /// Validate the sum before opening any output files, including for ZIP64 members.
  static func expandedSize(adding entryBytes: UInt64, to previous: Int64) throws -> Int64 {
    let limit: Int64 = 8 * 1024 * 1024 * 1024
    guard entryBytes <= UInt64(limit - previous) else {
      throw CocoaError(.fileReadTooLarge, userInfo: [
        NSLocalizedDescriptionKey: "The Group exceeds the 8 GiB uncompressed size limit."
      ])
    }
    return previous + Int64(entryBytes)
  }

  static func extract(_ source: URL, to destination: URL, progress: (Int64, Int64) -> Void) async throws {
    guard source.isFileURL, destination.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
    let scoped = destination.startAccessingSecurityScopedResource()
    defer { if scoped { destination.stopAccessingSecurityScopedResource() } }

    try Task.checkCancellation()
    // Bound the in-memory directory index and rollback journal independently of payload size.
    let metadataBudget = Int64(ProcessInfo.processInfo.physicalMemory / 8)
    let bytesPerComponent: Int64 = 4096
    let expectedCount = try ZipDirectoryCount.read(from: source, maximumEntries: UInt64(metadataBudget / bytesPerComponent))
    try Task.checkCancellation()
    let archive = try Archive(url: source, accessMode: .read)
    var count: UInt64 = 0
    var total: Int64 = 0
    var metadataBytes: Int64 = 0
    for entry in archive {
      try Task.checkCancellation()
      total = try expandedSize(adding: entry.uncompressedSize, to: total)
      guard entry.type != .symlink else { throw Archive.ArchiveError.invalidEntryPath }
      // Budget filesystem metadata for empty entries and implicit directory components too.
      let components = entry.path.utf8.reduce(1) { $1 == 0x2f ? $0 + 1 : $0 }
      let estimate = Int64(components) * bytesPerComponent + Int64(entry.path.utf8.count)
      guard estimate <= metadataBudget - metadataBytes else { throw CocoaError(.fileReadTooLarge) }
      metadataBytes += estimate
      count += 1
    }
    guard count == expectedCount else { throw Archive.ArchiveError.invalidCentralDirectoryEntryCount }

    let files = FileManager.default
    try checkSpace(for: total + metadataBytes, at: destination)
    // A same-volume replacement directory keeps unfinished data in system-managed temporary
    // storage. If the process is killed, a retry republishes the Group over complete files.
    let staging = try files.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                appropriateFor: destination, create: true)
    var needsRecovery = false
    defer { if !needsRecovery { try? files.removeItem(at: staging) } }
    let contents = staging.appendingPathComponent("contents", isDirectory: true)
    try files.createDirectory(at: contents, withIntermediateDirectories: false)

    var processed: Int64 = 0
    var nextReport: TimeInterval = 0
    var extractedCount: UInt64 = 0
    var directories = Set<Data>()
    for entry in archive {
      try Task.checkCancellation()
      extractedCount += 1
      let path = entry.path.utf8
      var components = path.split(separator: 0x2f, omittingEmptySubsequences: false).map { String(decoding: $0, as: UTF8.self) }
      if entry.type == .directory && components.last == "" { components.removeLast() }
      guard !components.isEmpty, !path.contains(0x5c), !path.contains(0),
            components.allSatisfy({ !$0.isEmpty && $0 != ".." }) else {
        throw Archive.ArchiveError.invalidEntryPath
      }
      guard entry.type == .directory || components.last != "." else { throw Archive.ArchiveError.invalidEntryPath }
      components.removeAll { $0 == "." }
      var parent = contents
      let directoryParts = components.dropLast(entry.type == .directory ? 0 : 1)
      for part in directoryParts {
        parent.appendPathComponent(part, isDirectory: true)
        if directories.insert(Data(parent.path.utf8)).inserted {
          // Let the volume reject a different archive spelling that aliases this directory.
          try files.createDirectory(at: parent, withIntermediateDirectories: false)
        }
      }
      if entry.type == .directory {
        guard entry.uncompressedSize == 0 else { throw Archive.ArchiveError.invalidEntrySize }
        continue
      }
      let output = parent.appendingPathComponent(components.last!, isDirectory: false)
      try Data().write(to: output, options: .withoutOverwriting)
      let writer = try FileHandle(forWritingTo: output)
      defer { try? writer.close() }
      var count: UInt64 = 0
      let crc = try archive.extract(entry, bufferSize: 256 * 1024) { data in
        try Task.checkCancellation()
        guard UInt64(data.count) <= entry.uncompressedSize - count, Int64(data.count) <= total - processed else {
          throw Archive.ArchiveError.invalidEntrySize
        }
        try writer.write(contentsOf: data)
        count += UInt64(data.count)
        processed += Int64(data.count)
        let now = ProcessInfo.processInfo.systemUptime
        if now >= nextReport && processed < total {
          progress(processed, total)
          nextReport = now + 0.5
        }
      }
      try writer.close()
      guard count == entry.uncompressedSize else { throw Archive.ArchiveError.invalidEntrySize }
      guard crc == entry.checksum else { throw Archive.ArchiveError.invalidCRC32 }
    }

    try Task.checkCancellation()
    guard extractedCount == expectedCount, processed == total else { throw CocoaError(.fileReadCorruptFile) }
    // Foundation permits cancel() from any thread; all coordinated I/O stays in the accessor.
    nonisolated(unsafe) let coordinator = NSFileCoordinator()
    try await withTaskCancellationHandler {
      try Task.checkCancellation()
      try publish(to: destination, staging: staging, needsRecovery: &needsRecovery, coordinator: coordinator)
    } onCancel: { coordinator.cancel() }
    progress(total, total)
  }

  /// Keep replaced items until the whole coordinated export succeeds.
  private static func publish(to destination: URL, staging: URL,
                              needsRecovery: inout Bool, coordinator: NSFileCoordinator) throws {
    var coordinationError: NSError?
    var result: Result<Void, Error>?
    // The commit moves children in and out of this tree. Request exclusive access
    // to descendants only for these moves, including any rollback.
    coordinator.coordinate(writingItemAt: destination, options: .forMoving, error: &coordinationError) { root in
      let contents = staging.appendingPathComponent("contents", isDirectory: true)
      let backups = staging.appendingPathComponent("originals", isDirectory: true)
      var undo: [() throws -> Void] = []
      result = Result {
        do {
          try merge(contents, into: root, backups: backups, undo: &undo)
        } catch {
          for restore in undo.reversed() {
            do { try restore() }
            catch { needsRecovery = true }
          }
          if needsRecovery {
            throw CocoaError(.fileWriteUnknown, userInfo: [
              NSFilePathErrorKey: staging.path,
              NSLocalizedDescriptionKey: "Could not restore all files. Recovery files are in " + staging.path,
              NSUnderlyingErrorKey: error
            ])
          }
          throw error
        }
      }
    }
    if let coordinationError {
      try Task.checkCancellation()
      throw coordinationError
    }
    guard let result else { throw CocoaError(.fileWriteUnknown) }
    try result.get()
  }

  private static func merge(_ directory: URL, into destination: URL, backups: URL,
                            undo: inout [() throws -> Void]) throws {
    let files = FileManager.default
    for name in try childNames(of: directory) {
      try Task.checkCancellation()
      let item = directory.appendingPathComponent(name)
      let target = destination.appendingPathComponent(name)
      let backup = backups.appendingPathComponent(name)
      do {
        try files.moveItem(at: item, to: target)
        undo.append { try files.moveItem(at: target, to: item) }
        continue
      } catch let error as CocoaError where error.code == .fileWriteFileExists {
        // Only combine ordinary directories and replace ordinary files. Do not follow links.
      }
      let existing = try files.attributesOfItem(atPath: target.path)[.type] as? FileAttributeType
      if try item.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true {
        guard existing == .typeDirectory else { throw CocoaError(.fileWriteFileExists) }
        try merge(item, into: target, backups: backup, undo: &undo)
      } else {
        guard existing == .typeRegular else { throw CocoaError(.fileWriteFileExists) }
        try files.createDirectory(at: backups, withIntermediateDirectories: true)
        do {
          try files.linkItem(at: target, to: backup)
        } catch {
          // Some Files volumes do not support hard links.
          let size = try target.resourceValues(forKeys: [.fileSizeKey]).fileSize
          guard let size else { throw CocoaError(.fileReadUnknown) }
          try checkSpace(for: Int64(size), at: backups)
          try copyBackup(target, to: backup)
        }
        try Task.checkCancellation()
        try replace(target, with: item)
        undo.append { try replace(target, with: backup) }
      }
    }
  }

  // Foundation directory enumeration can omit regular files with an AppleDouble-style name.
  private static func childNames(of directory: URL) throws -> [String] {
    guard let stream = opendir(directory.path) else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    defer { closedir(stream) }
    var names: [String] = []
    while true {
      try Task.checkCancellation()
      errno = 0
      guard let entry = readdir(stream) else {
        if errno != 0 { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        return names
      }
      let name = withUnsafeBytes(of: &entry.pointee.d_name) {
        String(decoding: $0.prefix(Int(entry.pointee.d_namlen)), as: UTF8.self)
      }
      if name != "." && name != ".." { names.append(name) }
    }
  }

  private static func copyBackup(_ source: URL, to backup: URL) throws {
    guard let state = copyfile_state_alloc() else { throw POSIXError(.ENOMEM) }
    defer { copyfile_state_free(state) }
    let callback: copyfile_callback_t = { _, stage, _, _, _, context in
      if stage == COPYFILE_ERR {
        context?.assumingMemoryBound(to: Int32.self).pointee = errno
        return COPYFILE_QUIT
      }
      return Task.isCancelled ? COPYFILE_QUIT : COPYFILE_CONTINUE
    }
    let pointer = unsafeBitCast(callback, to: UnsafeRawPointer.self)
    guard copyfile_state_set(state, UInt32(COPYFILE_STATE_STATUS_CB), pointer) == 0 else {
      throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
    }
    var writeError: Int32 = 0
    try withUnsafeMutablePointer(to: &writeError) { failure in
      guard copyfile_state_set(state, UInt32(COPYFILE_STATE_STATUS_CTX), failure) == 0 else {
        throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
      }
      if copyfile(source.path, backup.path, state, copyfile_flags_t(COPYFILE_ALL | COPYFILE_EXCL)) != 0 {
        let code = failure.pointee != 0 ? failure.pointee : errno
        try Task.checkCancellation()
        throw NSError(domain: NSPOSIXErrorDomain, code: Int(code), userInfo: [NSFilePathErrorKey: backup.path])
      }
    }
  }

  private static func checkSpace(for bytes: Int64, at directory: URL) throws {
    let attributes = try FileManager.default.attributesOfFileSystem(forPath: directory.path)
    guard let free = attributes[.systemFreeSize] as? NSNumber,
          bytes <= free.int64Value - min(free.int64Value / 10, 256 * 1024 * 1024) else {
      throw CocoaError(.fileWriteOutOfSpace)
    }
  }

  private static func replace(_ target: URL, with source: URL) throws {
    guard rename(source.path, target.path) == 0 else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno), userInfo: [NSFilePathErrorKey: target.path])
    }
  }
}

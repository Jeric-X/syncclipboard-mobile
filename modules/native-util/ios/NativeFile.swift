import Darwin
import Foundation

enum NativeFile {
  static func replace(_ source: URL, to destination: URL) throws {
    guard source.isFileURL, destination.isFileURL else {
      throw CocoaError(.fileWriteUnsupportedScheme)
    }
    guard rename(source.path, destination.path) == 0 else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
  }

  static func copy(_ source: URL, to destination: URL) throws {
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

    try files.copyItem(at: sourceFile, to: temporary)
    // Photos can supply a read-only original. The app opens its own copy for hashing.
    try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: temporary.path)
    try replace(temporary, to: destination)
  }
}

import Darwin
import ExpoModulesCore
import Foundation

public final class NativeUtilModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NativeUtilModule")

    AsyncFunction("copyFile") { (source: URL, destination: URL) in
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
      guard rename(temporary.path, destination.path) == 0 else {
        throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
      }
    }
  }
}

// macOS: swiftc modules/native-util/ios/MultipartBody.swift src/__tests__/client/MultipartBodyTests.swift -o /tmp/multipart-tests && /tmp/multipart-tests
import Darwin
import Foundation

@main
enum MultipartBodyTests {
  enum Failure: Error {
    case missingSocket, prematureClose, leakedSocket, incompleteBody
  }

  static func main() throws {
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let payload = Data(repeating: 0x61, count: 256 * 1024)
    try payload.write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    let body = try MultipartBody(fields: [:], file: file)

    // URLSession can replace a stream before opening it, or clean it up after the delegate.
    for opened in [true, false] {
      let fd = try autoreleasepool {
        let (stream, stop) = try body.makeStream { fatalError("File read failed: \($0)") }
        if opened { stream.open() }
        let key = Stream.PropertyKey(rawValue: CFStreamPropertyKey.socketNativeHandle.rawValue as String)
        guard let handle = stream.property(forKey: key) as? Data else { throw Failure.missingSocket }
        let socket = handle.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) }
        stop()
        guard stream.streamStatus != .closed, fcntl(socket, F_GETFD) != -1 else {
          throw Failure.prematureClose
        }
        if opened { stream.close() }
        return socket
      }
      guard fcntl(fd, F_GETFD) == -1, errno == EBADF else { throw Failure.leakedSocket }
    }

    // A replacement must still deliver the entire attachment from the beginning.
    let (stream, stop) = try body.makeStream { fatalError("File read failed: \($0)") }
    stream.open()
    defer {
      stream.close()
      stop()
    }
    var received = Data()
    var buffer = [UInt8](repeating: 0, count: 8192)
    while true {
      let count = stream.read(&buffer, maxLength: buffer.count)
      if count == 0 { break }
      guard count > 0 else { throw Failure.incompleteBody }
      received.append(contentsOf: buffer.prefix(count))
    }
    guard received.count == body.length, received.range(of: payload) != nil else {
      throw Failure.incompleteBody
    }
  }
}

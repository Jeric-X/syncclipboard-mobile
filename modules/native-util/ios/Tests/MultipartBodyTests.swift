import Darwin
import Foundation
import XCTest
@testable import NativeUtilCore

final class MultipartBodyTests: XCTestCase {
  func testReplacementAfterStoppingOpenedAndUnopenedStreams() throws {
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let payload = Data(repeating: 0x61, count: 256 * 1024)
    try payload.write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    let body = try MultipartBody(fields: [:], file: file)

    // URLSession can replace a stream before opening it, or clean it up after the delegate.
    for opened in [true, false] {
      let fd = try autoreleasepool {
        let (stream, stop) = try body.makeStream { XCTFail("File read failed: \($0)") }
        if opened { stream.open() }
        let key = Stream.PropertyKey(rawValue: CFStreamPropertyKey.socketNativeHandle.rawValue as String)
        let handle = try XCTUnwrap(stream.property(forKey: key) as? Data)
        let socket = handle.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) }
        stop()
        XCTAssertNotEqual(stream.streamStatus, .closed)
        XCTAssertNotEqual(fcntl(socket, F_GETFD), -1, "Socket closed before stream release (opened: \(opened))")
        if opened { stream.close() }
        return socket
      }
      let result = fcntl(fd, F_GETFD)
      let error = errno
      XCTAssertEqual(result, -1, "Socket leaked after stream release (opened: \(opened))")
      XCTAssertEqual(error, EBADF)
    }

    // A replacement must still deliver the entire attachment from the beginning.
    let (stream, stop) = try body.makeStream { XCTFail("File read failed: \($0)") }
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
      guard count > 0 else {
        XCTFail("Failed to read replacement stream: \(String(describing: stream.streamError))")
        return
      }
      received.append(contentsOf: buffer.prefix(count))
    }
    XCTAssertEqual(Int64(received.count), body.length)
    XCTAssertNotNil(received.range(of: payload))
  }
}

import Darwin
import Foundation
import ObjectiveC

struct MultipartBody {
  private static let bufferSize = 64 * 1024

  let contentType: String
  let length: Int64
  private let prefix: Data
  private let source: FileHandle?
  private let metadata: stat
  private let suffix: Data

  init(fields: [String: String], file: URL?) throws {
    let boundary = UUID().uuidString
    contentType = "multipart/form-data; boundary=\(boundary)"
    var header = Data()
    for (name, value) in fields {
      header.append(contentsOf: "--\(boundary)\r\nContent-Disposition: form-data; name=\"\(Self.quoted(name))\"\r\n\r\n\(value)\r\n".utf8)
    }

    var info = stat()
    if let file {
      guard file.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
      let fd = open(file.path, O_RDONLY | O_NONBLOCK | O_CLOEXEC)
      guard fd >= 0 else { throw Self.posixError() }
      source = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
      guard fstat(fd, &info) == 0 else { throw Self.posixError() }
      guard (info.st_mode & S_IFMT) == S_IFREG else { throw POSIXError(.EINVAL) }
      let filename = Self.quoted(file.lastPathComponent)
      header.append(contentsOf: "--\(boundary)\r\nContent-Disposition: form-data; name=\"data\"; filename=\"\(filename)\"\r\n".utf8)
      header.append(contentsOf: "Content-Type: application/octet-stream\r\n\r\n".utf8)
      suffix = Data("\r\n--\(boundary)--\r\n".utf8)
    } else {
      header.append(contentsOf: "--\(boundary)--\r\n".utf8)
      source = nil
      suffix = Data()
    }
    prefix = header
    metadata = info
    length = Int64(header.count) + info.st_size + Int64(suffix.count)
  }

  private static func posixError() -> POSIXError {
    POSIXError(.init(rawValue: errno) ?? .EIO)
  }

  private static func quoted(_ value: String) -> String {
    value.replacingOccurrences(of: "\\", with: "\\\\")
      .replacingOccurrences(of: "\"", with: "%22")
      .replacingOccurrences(of: "\r", with: "%0D")
      .replacingOccurrences(of: "\n", with: "%0A")
  }

  func makeStream(onFileError: @escaping (Error) -> Void) throws -> (stream: InputStream, stop: () -> Void) {
    guard let source else { return (InputStream(data: prefix), {}) }
    var sockets: [Int32] = [-1, -1]
    guard socketpair(AF_UNIX, SOCK_STREAM, 0, &sockets) == 0 else { throw Self.posixError() }
    let readSocket = FileHandle(fileDescriptor: sockets[0], closeOnDealloc: true)
    let writer = FileHandle(fileDescriptor: sockets[1], closeOnDealloc: true)
    var noSigPipe: Int32 = 1
    guard setsockopt(sockets[1], SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout.size(ofValue: noSigPipe))) == 0 else {
      throw Self.posixError()
    }
    var readStream: Unmanaged<CFReadStream>?
    CFStreamCreatePairWithSocket(nil, readSocket.fileDescriptor, &readStream, nil)
    guard let reader = readStream?.takeRetainedValue() else { throw POSIXError(.ENOMEM) }
    CFReadStreamSetProperty(reader, CFStreamPropertyKey(kCFStreamPropertyShouldCloseNativeSocket), kCFBooleanFalse)

    // CFNetwork may still be closing the stream after the task delegate finishes.
    // Keep the read socket alive exactly as long as the stream, even if it never opens.
    let stream = reader as InputStream
    let key = Unmanaged.passUnretained(readSocket).toOpaque()
    objc_setAssociatedObject(stream, key, readSocket, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)

    // The socket provides backpressure. shutdown also wakes a blocked write if URLSession
    // rejects the request before it opens the reader, or requests a replacement stream.
    DispatchQueue.global(qos: .utility).async {
      defer { shutdown(writer.fileDescriptor, SHUT_WR) }
      do {
        try writer.write(contentsOf: prefix)
        // Each replay reads the same open file with an independent offset.
        var offset: Int64 = 0
        var buffer = Data(count: Self.bufferSize)
        while offset < metadata.st_size {
          let limit = Int(min(Int64(Self.bufferSize), metadata.st_size - offset))
          let count = buffer.withUnsafeMutableBytes { bytes in
            pread(source.fileDescriptor, bytes.baseAddress, limit, offset)
          }
          if count < 0 && errno == EINTR { continue }
          guard count > 0 else {
            onFileError(count == 0 ? CocoaError(.fileReadCorruptFile) as Error : Self.posixError())
            return
          }
          try writer.write(contentsOf: buffer.prefix(count))
          offset += Int64(count)
        }
        var current = stat()
        guard fstat(source.fileDescriptor, &current) == 0 else {
          onFileError(Self.posixError())
          return
        }
        guard current.st_size == metadata.st_size,
              current.st_mtimespec.tv_sec == metadata.st_mtimespec.tv_sec,
              current.st_mtimespec.tv_nsec == metadata.st_mtimespec.tv_nsec else {
          onFileError(CocoaError(.fileReadCorruptFile))
          return
        }
        try writer.write(contentsOf: suffix)
      } catch {
        // The consumer may close its socket during cancellation or replay.
      }
    }
    return (stream, {
      shutdown(writer.fileDescriptor, SHUT_RDWR)
    })
  }
}

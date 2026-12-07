import Foundation
import ZIPFoundation

/// ZIPFoundation stops iterating on unreadable entries and trusts the footer's count.
enum ZipDirectoryCount {
  static func read(from source: URL, maximumEntries: UInt64) throws -> UInt64 {
    let file = try FileHandle(forReadingFrom: source)
    defer { try? file.close() }
    let end = try file.seekToEnd()
    // A 22-byte end record can be followed by a comment of up to 65535 bytes.
    let length = Int(min(end, 22 + UInt64(UInt16.max)))
    guard length >= 22 else { throw Archive.ArchiveError.missingEndOfCentralDirectoryRecord }
    let start = end - UInt64(length)
    let tail = try read(file, at: start, count: length)
    for offset in stride(from: length - 22, through: 0, by: -1) {
      guard tail[offset] == 0x50, tail.number(UInt32.self, at: offset) == 0x06054b50,
            Int(tail.number(UInt16.self, at: offset + 20)) == length - offset - 22 else { continue }
      let footer = start + UInt64(offset)
      if footer >= 20 {
        let locator = try read(file, at: footer - 20, count: 20)
        if locator.number(UInt32.self, at: 0) == 0x07064b50 {
          let position = locator.number(UInt64.self, at: 8)
          guard position <= footer - 20, footer - 20 - position >= 56 else {
            throw Archive.ArchiveError.invalidCentralDirectoryOffset
          }
          let record = try read(file, at: position, count: 56)
          guard record.number(UInt32.self, at: 0) == 0x06064b50 else {
            throw Archive.ArchiveError.invalidCentralDirectoryOffset
          }
          return try validate(file, count: record.number(UInt64.self, at: 32),
                              size: record.number(UInt64.self, at: 40), start: record.number(UInt64.self, at: 48),
                              footer: position, maximumEntries: maximumEntries)
        }
      }
      return try validate(file, count: UInt64(tail.number(UInt16.self, at: offset + 10)),
                          size: UInt64(tail.number(UInt32.self, at: offset + 12)),
                          start: UInt64(tail.number(UInt32.self, at: offset + 16)), footer: footer, maximumEntries: maximumEntries)
    }
    throw Archive.ArchiveError.missingEndOfCentralDirectoryRecord
  }

  private static func validate(_ file: FileHandle, count: UInt64, size: UInt64,
                               start: UInt64, footer: UInt64, maximumEntries: UInt64) throws -> UInt64 {
    guard count <= maximumEntries else { throw CocoaError(.fileReadTooLarge) }
    guard start <= footer, size == footer - start else { throw Archive.ArchiveError.invalidCentralDirectorySize }
    var offset = start
    for _ in 0..<count {
      try Task.checkCancellation()
      guard footer - offset >= 46 else { throw Archive.ArchiveError.invalidCentralDirectoryEntryCount }
      let record = try read(file, at: offset, count: 46)
      guard record.number(UInt32.self, at: 0) == 0x02014b50 else { throw CocoaError(.fileReadCorruptFile) }
      let name = UInt64(record.number(UInt16.self, at: 28))
      let extra = UInt64(record.number(UInt16.self, at: 30))
      let comment = UInt64(record.number(UInt16.self, at: 32))
      let length = 46 + name + extra + comment
      guard length <= footer - offset else { throw Archive.ArchiveError.invalidCentralDirectorySize }
      offset += length
    }
    if offset != footer {
      // A central-directory digital signature is not included in the entry count.
      guard footer - offset >= 6 else { throw Archive.ArchiveError.invalidCentralDirectoryEntryCount }
      let signature = try read(file, at: offset, count: 6)
      guard signature.number(UInt32.self, at: 0) == 0x05054b50,
            UInt64(signature.number(UInt16.self, at: 4)) == footer - offset - 6 else {
        throw Archive.ArchiveError.invalidCentralDirectoryEntryCount
      }
    }
    return count
  }

  private static func read(_ file: FileHandle, at offset: UInt64, count: Int) throws -> Data {
    try file.seek(toOffset: offset)
    guard let data = try file.read(upToCount: count), data.count == count else {
      throw CocoaError(.fileReadCorruptFile)
    }
    return data
  }
}

private extension Data {
  func number<T: FixedWidthInteger>(_ type: T.Type, at offset: Int) -> T {
    withUnsafeBytes { T(littleEndian: $0.loadUnaligned(fromByteOffset: offset, as: T.self)) }
  }
}

import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

enum NativeClipboardImage {
  @MainActor
  static func hasImage() -> Bool {
    UIPasteboard.general.contains(pasteboardTypes: [UTType.image.identifier], inItemSet: nil)
  }

  @MainActor
  static func save(to directory: URL) async throws -> [String: Any]? {
    guard directory.isFileURL else { throw CocoaError(.fileWriteUnsupportedScheme) }
    var readError: Error?
    for provider in UIPasteboard.general.itemProviders {
      for identifier in provider.registeredTypeIdentifiers {
        guard UTType(identifier)?.conforms(to: .image) == true else { continue }
        do {
          return try await saveRepresentation(identifier, from: provider, to: directory)
        } catch let failure as RepresentationError {
          readError = failure.cause
        }
      }
    }
    if let readError { throw readError }
    return nil
  }

  private struct RepresentationError: Error {
    let cause: Error
  }

  private static func saveRepresentation(_ identifier: String, from provider: NSItemProvider,
                                         to directory: URL) async throws -> [String: Any] {
    try await withCheckedThrowingContinuation { continuation in
      provider.loadFileRepresentation(forTypeIdentifier: identifier) { url, error in
        guard let url else {
          continuation.resume(throwing: RepresentationError(cause: error ?? CocoaError(.fileReadUnknown)))
          return
        }
        guard let (format, width, height) = imageMetadata(at: url, identifier: identifier) else {
          continuation.resume(throwing: RepresentationError(cause: CocoaError(.fileReadCorruptFile)))
          return
        }
        do {
          try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
          let ext = format.preferredFilenameExtension ?? "img"
          let mime = format.preferredMIMEType ?? "application/octet-stream"
          let file = directory.appendingPathComponent(UUID().uuidString).appendingPathExtension(ext)
          // The provider only guarantees its temporary URL during this callback.
          try NativeFile.copy(url, to: file)
          continuation.resume(returning: [
            "filePath": file.absoluteString, "mimeType": mime, "fileExtension": ext,
            "width": width, "height": height
          ])
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
  }

  private static func pixelDimensions(of source: CGImageSource) -> (Int, Int)? {
    guard let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = info[kCGImagePropertyPixelWidth] as? Int,
          let height = info[kCGImagePropertyPixelHeight] as? Int,
          width > 0, height > 0 else { return nil }
    return (width, height)
  }

  private static func imageMetadata(at url: URL, identifier: String) -> (UTType, Int, Int)? {
    if let source = CGImageSourceCreateWithURL(url as CFURL, nil),
       let sourceType = CGImageSourceGetType(source) as String?,
       let format = UTType(sourceType), format.conforms(to: .image), CGImageSourceGetCount(source) > 0,
       let (width, height) = pixelDimensions(of: source) {
      return (format, width, height)
    }
    // A vector need not specify pixel dimensions.
    if identifier == UTType.svg.identifier || identifier == UTType.image.identifier {
      guard let parser = XMLParser(contentsOf: url), isSVG(parser) else { return nil }
      return (.svg, -1, -1)
    }
    // Try the next representation if this one cannot be identified for copy-back.
    return nil
  }

  static func copy(from file: URL) async throws -> Bool {
    guard file.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
    let data = try Data(contentsOf: file, options: .mappedIfSafe)
    guard let type = imageType(of: data) else { return false }

    // Publish the file's original representation without decoding or re-encoding its pixels.
    await MainActor.run {
      UIPasteboard.general.setData(data, forPasteboardType: type.identifier)
    }
    return true
  }

  private static func imageType(of data: Data) -> UTType? {
    if let source = CGImageSourceCreateWithData(data as CFData, nil),
       let identifier = CGImageSourceGetType(source) as String?,
       let type = UTType(identifier) {
      guard type.conforms(to: .image), CGImageSourceGetCount(source) > 0 else { return nil }
      return type
    }
    // ImageIO does not identify SVG on every supported OS. Shared images may have no extension.
    return isSVG(XMLParser(data: data)) ? .svg : nil
  }

  private static func isSVG(_ parser: XMLParser) -> Bool {
    let svg = SVGRoot()
    parser.shouldProcessNamespaces = true
    parser.delegate = svg
    parser.parse()
    return svg.isSVG
  }
}

private final class SVGRoot: NSObject, XMLParserDelegate {
  private(set) var isSVG = false

  func parser(_ parser: XMLParser, didStartElement elementName: String, namespaceURI: String?,
              qualifiedName qName: String?, attributes attributeDict: [String: String]) {
    isSVG = elementName == "svg" && namespaceURI == "http://www.w3.org/2000/svg"
    parser.abortParsing()
  }
}

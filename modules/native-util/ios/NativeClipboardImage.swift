import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

enum NativeClipboardImage {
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
    let svg = SVGRoot()
    let parser = XMLParser(data: data)
    parser.shouldProcessNamespaces = true
    parser.delegate = svg
    parser.parse()
    return svg.isSVG ? .svg : nil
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

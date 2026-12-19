import SwiftUI
import UIKit
import WidgetKit

private struct Entry: TimelineEntry {
    let date = Date()
    let style: String

    private static var appGroup: String? {
        // 只移除扩展后缀，保留重签时插入的团队标识。
        let suffix = ".QuickWidgets"
        if let id = Bundle.main.bundleIdentifier, id.hasSuffix(suffix), id.count > suffix.count {
            let group = "group.\(id.dropLast(suffix.count))"
            if FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) != nil {
                return group
            }
        }
        return Bundle.main.object(forInfoDictionaryKey: "WidgetAppGroup") as? String
    }

    init() {
        let shared = Self.appGroup.flatMap { UserDefaults(suiteName: $0) }
        style = shared?.string(forKey: "quickWidgetStyle") ?? "classic"
    }
}

// 小组件只负责打开应用，不读取或缓存剪贴板。
private struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry { Entry() }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        completion(Entry())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        completion(Timeline(entries: [Entry()], policy: .never))
    }
}

private enum Action {
    case upload, download

    var url: URL {
        switch self {
        case .upload: URL(string: "syncclipboard://quick-upload?fg=1")!
        case .download: URL(string: "syncclipboard://quick-download?fg=1")!
        }
    }

    var title: LocalizedStringKey { self == .upload ? "Upload" : "Download" }
}

// 每张图前四行依次为中文双按钮、中文单按钮、英文双按钮、英文单按钮。
// 只将实际使用的一行交给 WidgetKit，保持扩展快照小于整个图集。
private struct Artwork {
    let image: UIImage?

    init(style: String, action: Action?) {
        let chinese = Bundle.main.preferredLocalizations.first == "zh-Hans"
        let y = (chinese ? 0 : 656) + (action == nil ? 0 : 328)
        let region = CGRect(x: action == .download ? 372 : 0, y: y,
                            width: action == nil ? 700 : 328, height: 328)
        let file = Bundle.main.url(forResource: style, withExtension: "webp", subdirectory: "QuickWidgetArt")
        let source = file.flatMap { UIImage(contentsOfFile: $0.path)?.cgImage }
        image = source?.cropping(to: region).map { UIImage(cgImage: $0) }
    }
}

private struct WidgetContent: View {
    let entry: Entry
    let action: Action?
    @Environment(\.widgetRenderingMode) private var renderingMode

    var body: some View {
        let artwork = Artwork(style: entry.style, action: action)
        let fullColor = renderingMode == .fullColor && artwork.image != nil
        Group {
            if let action {
                button(action, fullColor).widgetURL(action.url)
            } else {
                HStack(spacing: 0) {
                    Link(destination: Action.upload.url) { button(.upload, fullColor) }
                    Link(destination: Action.download.url) { button(.download, fullColor) }
                }
                .environment(\.layoutDirection, .leftToRight)
                .buttonStyle(.plain)
            }
        }
        .background {
            if fullColor, let image = artwork.image {
                Image(uiImage: image).resizable().accessibilityHidden(true)
            }
        }
    }

    // 保持左右两个链接的命中区域和辅助功能标签独立。系统着色时改用原生符号。
    private func button(_ direction: Action, _ fullColor: Bool) -> some View {
        ZStack {
            Color.clear
            if !fullColor {
                VStack(spacing: 10) {
                    Image(systemName: direction == .upload ? "square.and.arrow.up" : "square.and.arrow.down")
                        .font(.system(size: 36, weight: .medium))
                    Text(direction.title).font(.headline).lineLimit(1).minimumScaleFactor(0.65)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(direction.title))
    }
}

@MainActor
private struct QuickWidget {
    let kind: String
    let action: Action?

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: Provider()) { entry in
            let content = WidgetContent(entry: entry, action: action)
            if #available(iOS 17, *) {
                content.containerBackground(for: .widget) { Color.clear }
            } else {
                content
            }
        }
        .configurationDisplayName(Text(action?.title ?? "Upload & Download"))
        .description(Text(description))
        .supportedFamilies(action == nil ? [.systemMedium] : [.systemSmall])
        .contentMarginsDisabled()
    }

    private var description: LocalizedStringKey {
        switch action {
        case .upload: "Upload your clipboard."
        case .download: "Download the remote clipboard."
        case nil: "Upload or download your clipboard."
        }
    }
}

private struct ActionsWidget: Widget {
    var body: some WidgetConfiguration { QuickWidget(kind: "ClipboardActions", action: nil).body }
}

private struct UploadWidget: Widget {
    var body: some WidgetConfiguration { QuickWidget(kind: "ClipboardUpload", action: .upload).body }
}

private struct DownloadWidget: Widget {
    var body: some WidgetConfiguration { QuickWidget(kind: "ClipboardDownload", action: .download).body }
}

@main
struct QuickWidgets: WidgetBundle {
    var body: some Widget {
        ActionsWidget()
        UploadWidget()
        DownloadWidget()
    }
}

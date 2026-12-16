import Foundation

/// 兼容服务端的 camelCase 和 PascalCase 字段，按两端共用的 JS 事件格式输出。
struct ClipboardHubEvent: Decodable {
  let profile: [String: Any]
  let history: [String: Any]

  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Field.self)
    func value<T: Decodable>(_ name: String, _ type: T.Type) throws -> T? {
      let camel = Field(stringValue: name)
      let pascal = Field(stringValue: name.prefix(1).uppercased() + name.dropFirst())
      return try fields.decodeIfPresent(type, forKey: fields.contains(camel) ? camel : pascal)
    }

    let common: [String: Any] = [
      "type": try value("type", String.self) ?? "Text",
      "text": try value("text", String.self) ?? "",
      "hash": try value("hash", String.self) ?? "",
      "hasData": try value("hasData", Bool.self) ?? false,
      "size": try value("size", Int64.self) ?? 0
    ]
    var profile = common
    profile["dataName"] = try value("dataName", String.self)
    profile["transferDataHash"] = try value("transferDataHash", String.self)
    self.profile = profile
    var history = common
    history["title"] = try value("title", String.self)
    history["tags"] = try value("tags", [String].self)
    for flag in ["pinned", "starred", "isDeleted"] {
      history[flag] = try value(flag, Bool.self) ?? false
    }
    history["version"] = try value("version", Int.self) ?? 0
    for date in ["createTime", "lastModified", "lastAccessed"] {
      history[date] = try value(date, String.self)
    }
    self.history = history
  }

  private struct Field: CodingKey {
    let stringValue: String
    var intValue: Int? { nil }
    init(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
  }
}

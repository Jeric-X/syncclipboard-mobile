// swift-tools-version: 5.9
import Foundation
import PackageDescription

// 日志文件读写只依赖 Apple 系统库，可在 CI 的 macOS 主机上直接运行。
let ios = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("ios")
let excluded = try FileManager.default.contentsOfDirectory(atPath: ios.path).filter { $0 != "CrashLogFiles.swift" }

let package = Package(
  name: "CrashLogStorage",
  platforms: [.macOS(.v13), .iOS(.v16)],
  targets: [
    .target(name: "CrashLogStorage", path: "ios", exclude: excluded),
    .testTarget(name: "CrashLogStorageTests", dependencies: ["CrashLogStorage"], path: "ios/Tests")
  ]
)

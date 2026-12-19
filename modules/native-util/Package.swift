// swift-tools-version: 5.9
import Foundation
import PackageDescription

// 以下原生功能只依赖 Apple 系统库，可在 CI 的 macOS 主机上直接运行。
let ios = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("ios")
let sources = ["CrashLogFiles.swift", "MultipartBody.swift"]
let excluded = try FileManager.default.contentsOfDirectory(atPath: ios.path).filter { !sources.contains($0) }

let package = Package(
  name: "NativeUtilCore",
  platforms: [.macOS(.v13), .iOS(.v16)],
  targets: [
    .target(name: "NativeUtilCore", path: "ios", exclude: excluded),
    .testTarget(name: "NativeUtilCoreTests", dependencies: ["NativeUtilCore"], path: "ios/Tests")
  ]
)

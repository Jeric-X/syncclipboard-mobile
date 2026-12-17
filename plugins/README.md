# plugins

- 修改任意 ts 文件后使用`npm run plugin:build`重新生成 js 并提交到 git
- 新增 plugin：编译后添加到`app.json`

## iOS 本地签名

可由 Expo CLI 选择团队，或在 Xcode 的 Project 层设置 Development Team。如果 Expo 已配置 `ios.appleTeamId`，预构建时会将同一团队应用到主应用、分享扩展和 QuickWidgets。首次签名需要 Xcode 能访问对应的开发者账号和签名私钥，并为三个 App ID 授权同一 App Group。

### 首次真机部署

三个目标都已配置团队时，当前版本的 Expo CLI 会跳过自动申请描述文件和注册设备的步骤。如果缺少描述文件或设备尚未注册，请先在 Xcode 打开 `ios/SyncClipboard.xcworkspace`，选择 `SyncClipboard` 和目标真机，运行一次。之后即可使用 `npm run ios -- --device`。

远程构建时，先确认远程 Mac 上的 Xcode 已登录开发者账号，并能通过 USB 或无线配对访问目标真机。仅提供设备的 UDID 无法让远程 Mac 连接到真机。

在远程 Mac 的项目根目录执行以下命令，将 `设备UDID` 替换为目标真机的标识符。该命令允许 Xcode 更新签名资源，并在需要时向开发者团队注册该设备。

```bash
xcodebuild -workspace ios/SyncClipboard.xcworkspace -scheme SyncClipboard \
  -configuration Debug -destination 'platform=iOS,id=设备UDID' \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
```

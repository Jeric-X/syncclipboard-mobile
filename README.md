<h1 align="center">SyncClipboard</h1>

<p align="center">中文 | <a href="README_EN.md">English</a></p>

<p align="center"><strong>适用于 Android 和 iOS 的剪贴板同步与历史记录管理工具</strong></p>

<p align="center"><a href="https://syncclipboard.top/mobile/">使用文档</a> · <a href="https://github.com/Jeric-X/syncclipboard-mobile/releases/latest">下载最新版本</a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/zh-dark-home.webp">
    <img src="docs/screenshots/zh-light-home.webp" width="31%" alt="首页的远程和本地剪贴板">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/zh-dark-history.webp">
    <img src="docs/screenshots/zh-light-history.webp" width="31%" alt="剪贴板历史记录">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/zh-dark-settings.webp">
    <img src="docs/screenshots/zh-light-settings.webp" width="31%" alt="设置与服务器配置">
  </picture>
</p>

## 功能

- 跨设备复制粘贴文本、图片和文件
- 前台自动同步，也可通过分享菜单、桌面小组件或应用快捷方式手动同步
- 历史记录支持搜索、收藏和自定义分类，使用官方服务器时还可跨设备同步
- Android 还支持后台自动同步、快捷设置磁贴和自动上传短信验证码

支持 SyncClipboard 官方服务器、桌面客户端内置服务器、WebDAV 和 S3 兼容存储。

## 开发

### 安装依赖

```bash
npm install
```

### 生成原生项目

```bash
npm run prebuild:android  # 仅 Android
npm run prebuild:ios      # 仅 iOS
npm run prebuild          # 所有可用平台
```

### 调试运行

```bash
# Android
npm run android

# iOS
npm run ios
```

### 构建 APK

```bash
npm run build:apk
```

### 其他命令

```bash
# 类型检查
npm run type-check

# 代码检查
npm run lint

# 自动修复代码问题
npm run lint:fix

# 格式化文档（JSON/Markdown）
npm run format-docs

# 构建 Expo 原生插件
npm run plugin:build
```

## 开源依赖

### 跨平台

| 用途                            | 项目                                                                                                                                                                                                                                                                            |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 应用框架                        | [React](https://github.com/react/react)、[React Native](https://github.com/react/react-native)、[Expo](https://github.com/expo/expo)                                                                                                                                            |
| JavaScript 引擎                 | [Hermes](https://github.com/meta/hermes)                                                                                                                                                                                                                                        |
| 导航与分页                      | [React Navigation](https://github.com/react-navigation/react-navigation)、[Screens](https://github.com/software-mansion/react-native-screens)、[Pager View](https://github.com/callstack/react-native-pager-view)                                                               |
| 列表与布局                      | [FlashList](https://github.com/Shopify/flash-list)、[Safe Area Context](https://github.com/appandflow/react-native-safe-area-context)                                                                                                                                           |
| 动画与手势                      | [Reanimated](https://github.com/software-mansion/react-native-reanimated)、[Gesture Handler](https://github.com/software-mansion/react-native-gesture-handler)                                                                                                                  |
| 原生菜单与快捷操作              | [React Native Menu](https://github.com/react-native-menu/menu)、[Expo Quick Actions](https://github.com/EvanBacon/expo-quick-actions)                                                                                                                                           |
| 矢量绘图                        | [React Native SVG](https://github.com/software-mansion/react-native-svg)                                                                                                                                                                                                        |
| 图标                            | [Expo Vector Icons](https://github.com/expo/vector-icons)、[React Native Feather](https://github.com/yigithanyucedag/react-native-feather)、[Hugeicons](https://github.com/hugeicons/hugeicons) (Free Stroke Rounded, [MIT](https://hugeicons.com/docs/faqs/license-questions)) |
| 状态与本地存储                  | [Zustand](https://github.com/pmndrs/zustand)、[Async Storage](https://github.com/react-native-async-storage/async-storage)                                                                                                                                                      |
| 网络状态与 HTTP 请求            | [NetInfo](https://github.com/react-native-netinfo/react-native-netinfo)、[Axios](https://github.com/axios/axios)                                                                                                                                                                |
| 实时同步（JavaScript、Android） | [SignalR](https://github.com/dotnet/aspnetcore)                                                                                                                                                                                                                                 |
| WebDAV 和 S3 响应解析           | [xmldom](https://github.com/xmldom/xmldom)                                                                                                                                                                                                                                      |
| 内容哈希与 S3 签名              | [js-sha256](https://github.com/emn178/js-sha256)                                                                                                                                                                                                                                |
| 多语言支持                      | [i18next](https://github.com/i18next/i18next)、[react-i18next](https://github.com/i18next/react-i18next)                                                                                                                                                                        |
| 中文分词                        | [segmentit](https://github.com/linonetwo/segmentit)                                                                                                                                                                                                                             |
| 长文本预览的字素切分            | [unicode-segmenter](https://github.com/cometkim/unicode-segmenter)                                                                                                                                                                                                              |
| 日志                            | [React Native Logs](https://github.com/mowispace/react-native-logs)                                                                                                                                                                                                             |

### 原生模块

| 用途                         | 项目                                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| Android 后台读取剪贴板       | [Shizuku](https://github.com/RikkaApps/Shizuku)、[Shizuku API](https://github.com/RikkaApps/Shizuku-API) |
| Android 通知与文件访问       | [AndroidX](https://github.com/androidx/androidx)                                                         |
| Android 文件传输             | [OkHttp](https://github.com/lysine-dev/okhttp)、[Okio](https://github.com/lysine-dev/okio)               |
| Android 连接管理与消息解析   | [RxJava](https://github.com/ReactiveX/RxJava)、[Gson](https://github.com/google/gson)                    |
| Android 备用 JavaScript 引擎 | [JavaScriptCore](https://github.com/react-native-community/jsc-android-buildscripts)                     |
| iOS 实时同步                 | [SignalR Client for Swift](https://github.com/dotnet/signalr-client-swift)                               |
| iOS 文件压缩与解压           | [ZIPFoundation](https://github.com/weichsel/ZIPFoundation)                                               |

### 开发与测试

| 用途                           | 项目                                                                                                                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 类型检查与类型定义             | [TypeScript](https://github.com/microsoft/TypeScript)、[DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped)                                                                                 |
| 模块解析与补丁                 | [Babel Module Resolver](https://github.com/tleunen/babel-plugin-module-resolver)、[patch-package](https://github.com/ds300/patch-package)                                                                    |
| 代码检查                       | [ESLint](https://github.com/eslint/eslint)、[typescript-eslint](https://github.com/typescript-eslint/typescript-eslint)                                                                                      |
| React 与 React Native 检查规则 | [eslint-plugin-react](https://github.com/jsx-eslint/eslint-plugin-react)、[eslint-plugin-react-native](https://github.com/intellicode/eslint-plugin-react-native)                                            |
| 代码格式化                     | [Prettier](https://github.com/prettier/prettier)、[eslint-config-prettier](https://github.com/prettier/eslint-config-prettier)、[eslint-plugin-prettier](https://github.com/prettier/eslint-plugin-prettier) |
| 单元测试                       | [Jest](https://github.com/jestjs/jest)、[JUnit](https://github.com/junit-team/junit4)                                                                                                                        |
| 组件测试                       | [React Native Testing Library](https://github.com/callstack/react-native-testing-library)、[Test Renderer](https://github.com/mdjastrzebski/test-renderer)                                                   |
| 数据库测试                     | [sql.js](https://github.com/sql-js/sql.js)                                                                                                                                                                   |

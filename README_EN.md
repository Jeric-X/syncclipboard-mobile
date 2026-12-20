<h1 align="center">SyncClipboard</h1>

<p align="center"><a href="README.md">中文</a> | English</p>

<p align="center"><strong>Clipboard sync and history for Android and iOS</strong></p>

<p align="center"><a href="https://syncclipboard.top/en/mobile/">Documentation</a> · <a href="https://github.com/Jeric-X/syncclipboard-mobile/releases/latest">Download the latest release</a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/en-dark-home.webp">
    <img src="docs/screenshots/en-light-home.webp" width="31%" alt="Remote and local clipboards">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/en-dark-history.webp">
    <img src="docs/screenshots/en-light-history.webp" width="31%" alt="Clipboard history">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/en-dark-settings.webp">
    <img src="docs/screenshots/en-light-settings.webp" width="31%" alt="Settings and server configuration">
  </picture>
</p>

## Features

- Copy and paste text, images, and files across devices.
- Sync automatically in the foreground or manually using the share menu, home screen widgets, or app shortcuts.
- Search clipboard history, mark favorites, and create custom categories. Sync history across devices with the official server.
- On Android, sync in the background, use Quick Settings tiles, and automatically upload verification codes from SMS messages.

Use the official SyncClipboard server, the desktop app’s built-in server, WebDAV, or S3-compatible storage.

## Development

### Install Dependencies

```bash
npm install
```

### Generate Native Projects

```bash
npm run prebuild:android  # Android only
npm run prebuild:ios      # iOS only
npm run prebuild          # All available platforms
```

### Debug Run

```bash
# Android
npm run android

# iOS
npm run ios
```

### Build APK

```bash
npm run build:apk
```

### Other Commands

```bash
# Type check
npm run type-check

# Lint
npm run lint

# Auto-fix linting issues
npm run lint:fix

# Format documents (JSON/Markdown)
npm run format-docs

# Build Expo native plugins
npm run plugin:build
```

## Open Source Dependencies

### Cross-platform

| Purpose                                 | Projects                                                                                                                                                                                                                                                                        |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App frameworks                          | [React](https://github.com/react/react), [React Native](https://github.com/react/react-native), [Expo](https://github.com/expo/expo)                                                                                                                                            |
| JavaScript engine                       | [Hermes](https://github.com/meta/hermes)                                                                                                                                                                                                                                        |
| Navigation and paging                   | [React Navigation](https://github.com/react-navigation/react-navigation), [Screens](https://github.com/software-mansion/react-native-screens), [Pager View](https://github.com/callstack/react-native-pager-view)                                                               |
| Lists and layout                        | [FlashList](https://github.com/Shopify/flash-list), [Safe Area Context](https://github.com/appandflow/react-native-safe-area-context)                                                                                                                                           |
| Animations and gestures                 | [Reanimated](https://github.com/software-mansion/react-native-reanimated), [Gesture Handler](https://github.com/software-mansion/react-native-gesture-handler)                                                                                                                  |
| Native menus and shortcuts              | [React Native Menu](https://github.com/react-native-menu/menu), [Expo Quick Actions](https://github.com/EvanBacon/expo-quick-actions)                                                                                                                                           |
| Vector graphics                         | [React Native SVG](https://github.com/software-mansion/react-native-svg)                                                                                                                                                                                                        |
| Icons                                   | [Expo Vector Icons](https://github.com/expo/vector-icons), [React Native Feather](https://github.com/yigithanyucedag/react-native-feather), [Hugeicons](https://github.com/hugeicons/hugeicons) (Free Stroke Rounded, [MIT](https://hugeicons.com/docs/faqs/license-questions)) |
| State and storage                       | [Zustand](https://github.com/pmndrs/zustand), [Async Storage](https://github.com/react-native-async-storage/async-storage)                                                                                                                                                      |
| Network status and HTTP                 | [NetInfo](https://github.com/react-native-netinfo/react-native-netinfo), [Axios](https://github.com/axios/axios)                                                                                                                                                                |
| Real-time sync (JavaScript and Android) | [SignalR](https://github.com/dotnet/aspnetcore)                                                                                                                                                                                                                                 |
| WebDAV and S3 response parsing          | [xmldom](https://github.com/xmldom/xmldom)                                                                                                                                                                                                                                      |
| Content hashing and S3 signing          | [js-sha256](https://github.com/emn178/js-sha256)                                                                                                                                                                                                                                |
| Localization                            | [i18next](https://github.com/i18next/i18next), [react-i18next](https://github.com/i18next/react-i18next)                                                                                                                                                                        |
| Chinese word segmentation               | [segmentit](https://github.com/linonetwo/segmentit)                                                                                                                                                                                                                             |
| Grapheme boundaries in text previews    | [unicode-segmenter](https://github.com/cometkim/unicode-segmenter)                                                                                                                                                                                                              |
| Logging                                 | [React Native Logs](https://github.com/mowispace/react-native-logs)                                                                                                                                                                                                             |

### Native modules

| Purpose                                         | Projects                                                                                                 |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Android background clipboard access             | [Shizuku](https://github.com/RikkaApps/Shizuku), [Shizuku API](https://github.com/RikkaApps/Shizuku-API) |
| Android notifications and file access           | [AndroidX](https://github.com/androidx/androidx)                                                         |
| Android file transfers                          | [OkHttp](https://github.com/lysine-dev/okhttp), [Okio](https://github.com/lysine-dev/okio)               |
| Android connection handling and message parsing | [RxJava](https://github.com/ReactiveX/RxJava), [Gson](https://github.com/google/gson)                    |
| Alternative JavaScript engine for Android       | [JavaScriptCore](https://github.com/react-native-community/jsc-android-buildscripts)                     |
| Real-time sync on iOS                           | [SignalR Client for Swift](https://github.com/dotnet/signalr-client-swift)                               |
| ZIP archives on iOS                             | [ZIPFoundation](https://github.com/weichsel/ZIPFoundation)                                               |

### Development and testing

| Purpose                           | Projects                                                                                                                                                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Type checking and definitions     | [TypeScript](https://github.com/microsoft/TypeScript), [DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped)                                                                                 |
| Module resolution and patches     | [Babel Module Resolver](https://github.com/tleunen/babel-plugin-module-resolver), [patch-package](https://github.com/ds300/patch-package)                                                                    |
| Linting                           | [ESLint](https://github.com/eslint/eslint), [typescript-eslint](https://github.com/typescript-eslint/typescript-eslint)                                                                                      |
| React and React Native lint rules | [eslint-plugin-react](https://github.com/jsx-eslint/eslint-plugin-react), [eslint-plugin-react-native](https://github.com/intellicode/eslint-plugin-react-native)                                            |
| Formatting                        | [Prettier](https://github.com/prettier/prettier), [eslint-config-prettier](https://github.com/prettier/eslint-config-prettier), [eslint-plugin-prettier](https://github.com/prettier/eslint-plugin-prettier) |
| Unit tests                        | [Jest](https://github.com/jestjs/jest), [JUnit](https://github.com/junit-team/junit4)                                                                                                                        |
| Component tests                   | [React Native Testing Library](https://github.com/callstack/react-native-testing-library), [Test Renderer](https://github.com/mdjastrzebski/test-renderer)                                                   |
| Database tests                    | [sql.js](https://github.com/sql-js/sql.js)                                                                                                                                                                   |

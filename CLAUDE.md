# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Instruction File Synchronization

`CLAUDE.md` and `AGENTS.md` describe the same repository-level rules for different coding
agents. Any change to repository guidance must update both files in the same change and keep
their instructions semantically equivalent. Do not modify only one of these files.

## Code Review Rules

When reviewing pull requests on GitHub, write each review summary and inline comment in Simplified Chinese first, followed by an equivalent English version in the same comment. Include code snippets and suggested patches only once.

## Common Commands

```bash
npm install                        # Install dependencies
npm run prebuild:android           # Regenerate only the Android project
npm run prebuild:ios               # Regenerate only the iOS project
npm run prebuild                   # Regenerate projects for all available platforms
npm run android                    # Build and run on Android
npm run ios                        # Build and run on iOS
npm run build:apk                  # Build release APK (android/gradlew assembleRelease)
npm run plugin:build               # Compile Expo config plugins (TypeScript in plugins/)
npm run type-check                 # tsc --noEmit
npm run lint                       # ESLint (TS/TSX/JS/JSX)
npm run lint:fix                   # ESLint auto-fix
npm run format-docs                # Prettier for JSON/Markdown
npm run test                       # Run all Jest tests
npm run test:watch                 # Jest watch mode
npm run test:coverage              # Jest with coverage
npx jest <file> --no-coverage      # Run a single test file (e.g., src/__tests__/history/HistorySyncBinding.test.ts)
```

## Required Validation

Before considering a task complete, run every validation command that applies to the files
changed in the task:

- After modifying TypeScript or JavaScript files (`.ts`, `.tsx`, `.js`, or `.jsx`), run
  `npm run lint:fix` and then `npm run type-check`. Run the type check after lint fixes so it
  validates the final code.
- After modifying Expo config plugin implementation files under `plugins/`, or their TypeScript
  build configuration, run `npm run plugin:build` after linting.
- After modifying application/runtime behavior or tests, run `npm run test`. This includes changes
  to screens, hooks, services, stores, tasks, utilities, native-module JavaScript/TypeScript APIs,
  and test files. Documentation-only, comment-only, and formatting-only changes do not require the
  test suite.
- After modifying Markdown or JSON files, run `npm run format-docs`.
- If multiple rules apply, run all applicable commands. After any auto-fix, build, or formatting
  command, inspect the diff and do not include unrelated generated or formatting changes.

## Project Layout

SyncClipboard is a React Native app for Android and iOS built with Expo.

- `src/` contains application code and feature tests.
- `modules/` contains local Expo modules and their native tests.
- `plugins/` contains Expo config plugins. Edit the TypeScript sources and rebuild `plugins/build/` with `npm run plugin:build`.

Prebuild recreates the selected native directories by default. Keep lasting changes in the
tracked sources, config plugins or app configuration. Manual edits in the generated root
`android/` and `ios/` directories can be lost.

## Cross-Platform Design Principles

- Keep platform changes within the current milestone and preserve existing behavior on the other platform.
- Keep shared behavior in shared code. When implementations differ by platform, use a common interface and inject the platform-specific implementation.
- Guard platform-specific API calls with `Platform.OS`. If using `Platform.select`, provide a safe default for other platforms.
- Keep module entry points safe to import on both platforms. For unsupported features, provide a no-op, an unavailable state or a descriptive error as appropriate.
- Declare supported platforms in each module’s `expo-module.config.json`. Scope native permissions, dependencies and build settings to the relevant platform using Expo config plugin APIs.

## Bug Fixes

1. Reproduce the issue and identify the root cause.
2. When extraction is needed, keep feature-specific logic with its owning feature or service and use dependency injection. Reserve `src/utils/` for broadly reusable utilities.
3. Fix the root cause and update affected callers.
4. Verify the fix and run the applicable [required validation](#required-validation). New regression tests are optional.
5. Commit.

## Code Style and Conventions

- **Test scope** Do not add tests that merely restate simple feature behavior. Focus on specific risks such as edge cases, failure handling, interactions between features, and regressions.

- **Tests for removed features** When removing a feature, delete only the positive tests that verify that feature works. Do not add tests that assert the feature has been removed. If only the entry points are disabled, keep the positive tests.

- **Test placement** applies to new tests and existing tests you edit. Move misplaced tests to the correct directory in the same change.

  - Keep tests for native code inside the owning native module. Use `modules/<module>/android/src/test/` for Android unit tests, `modules/<module>/android/src/androidTest/` for instrumented tests, and `modules/<module>/ios/Tests/` for iOS tests.
  - Put JavaScript and TypeScript tests in the owning feature’s subdirectory under `src/__tests__/` (for example, `src/__tests__/history/`). Do not put tests directly in `src/__tests__/`.

- **Utility scope**: `src/utils/` is for broadly reusable, feature-independent utilities. Keep service- or feature-specific helpers with their owning module. Do not split trivial logic into separate files solely for testing.

- **Conditional statements**: Always use braces for newly added `if`, `else if`, and `else` bodies, even when the body contains only one statement.
- Keep conditions in `if`, `else if`, loops, and ternaries simple. When a condition requires a complex expression, extract it into a named boolean or predicate function, or split the decision into successive `if` checks. Preserve evaluation order and short-circuit behavior.
- Follow `eslint.config.mjs`. Avoid inline styles, color literals and explicit `any`. Prefix intentionally unused parameters with `_`.
- Keep import aliases in sync between `tsconfig.json` and `babel.config.js`.
- **File naming**: PascalCase for components/screens, camelCase for stores/services/utils
- **临时 import 禁止**: 严禁使用临时 import（即在函数体内或代码块中使用 `require()` 或 `await import()` 动态导入模块）。所有 import 必须放在文件顶部、模块作用域中。临时 import 会导致模块加载不可预测、破坏 tree-shaking、增加运行时开销，并且通常是调试遗留代码。如需条件加载，应使用模块顶层的静态 import 配合 `Platform.OS` 守卫或依赖注入模式。
- **Comments**: JSDoc block comments used on classes, interfaces, and exported functions; comments written in Chinese on architecture-level files

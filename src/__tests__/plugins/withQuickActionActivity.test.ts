import { configureHomeShortcutLaunch } from '../../../plugins/withQuickActionActivity';

it('iOS 原生冷启动先交付给 Expo，然后阻止 UIKit 重发已注册的快捷操作', () => {
  const forward = 'super.application(application, didFinishLaunchingWithOptions: launchOptions)';
  const result = configureHomeShortcutLaunch('return ' + forward);
  expect(result).toContain('let handled = ' + forward);
  expect(result).toContain('launchOptions?[.shortcutItem]');
  expect(result).toContain('UIApplicationShortcutItems');
  expect(result).toMatch(/== item.type.*\{\s*return false\s*\}\s*return handled/s);
  expect(configureHomeShortcutLaunch(result)).toBe(result);
});

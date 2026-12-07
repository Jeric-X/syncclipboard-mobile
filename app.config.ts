import type { ConfigContext, ExpoConfig } from 'expo/config';
import { withAppDelegate } from 'expo/config-plugins';

const homeShortcuts = [
  {
    UIApplicationShortcutItemType: 'syncclipboard://quick-upload',
    UIApplicationShortcutItemTitle: 'Upload',
    UIApplicationShortcutItemIconSymbolName: 'arrow.up.circle',
  },
  {
    UIApplicationShortcutItemType: 'syncclipboard://quick-download',
    UIApplicationShortcutItemTitle: 'Download',
    UIApplicationShortcutItemIconSymbolName: 'arrow.down.circle',
  },
];

const launchResult =
  'return super.application(application, didFinishLaunchingWithOptions: launchOptions)';

/** 保留 Expo 的启动通知；已交给 initial 的主屏操作无需 UIKit 再次回调。 */
export function configureHomeShortcutLaunch(delegate: string): string {
  const replacement = `let handled = super.application(application, didFinishLaunchingWithOptions: launchOptions)
    if let item = launchOptions?[.shortcutItem] as? UIApplicationShortcutItem,
       let shortcuts = Bundle.main.object(forInfoDictionaryKey: "UIApplicationShortcutItems") as? [[String: Any]],
       shortcuts.contains(where: { ($0["UIApplicationShortcutItemType"] as? String) == item.type }) {
      return false
    }
    return handled`;
  if (delegate.includes(replacement)) {
    return delegate;
  }
  if (!delegate.includes(launchResult)) {
    throw new Error('Cannot configure home screen shortcuts in the generated iOS AppDelegate');
  }
  return delegate.replace(launchResult, replacement);
}

/** 注册静态主屏菜单，并让 expo-quick-actions 对每次点选只交付一次。 */
export default function appConfig({ config }: ConfigContext): ExpoConfig {
  const { name, slug, ios } = config;
  if (!name || !slug) {
    throw new Error('Expected expo.name and expo.slug in app.json');
  }
  return withAppDelegate(
    {
      ...config,
      name,
      slug,
      ios: {
        ...ios,
        infoPlist: { ...ios?.infoPlist, UIApplicationShortcutItems: homeShortcuts },
      },
    },
    (mod) => {
      mod.modResults.contents = configureHomeShortcutLaunch(mod.modResults.contents);
      return mod;
    }
  );
}

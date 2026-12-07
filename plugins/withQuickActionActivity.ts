import {
  AndroidConfig,
  ConfigPlugin,
  withAndroidManifest,
  withAppDelegate,
  createRunOncePlugin,
} from 'expo/config-plugins';

/**
 * Adds QuickActionActivity to AndroidManifest.xml.
 * This transparent Activity handles quick clipboard download/upload
 * without showing the main app UI.
 */
function addQuickActionActivity(
  androidManifest: AndroidConfig.Manifest.AndroidManifest
): AndroidConfig.Manifest.AndroidManifest {
  const { manifest } = androidManifest;

  if (!Array.isArray(manifest.application)) {
    console.warn('withQuickActionActivity: No application array in manifest?');
    return androidManifest;
  }

  const application = manifest.application[0];

  if (!application.activity) {
    application.activity = [];
  }

  const activityName = '.quickaction.QuickActionActivity';

  type ManifestActivity = (typeof application.activity)[0];

  const existingIndex = application.activity.findIndex(
    (a) => (a as { $: { 'android:name': string } }).$['android:name'] === activityName
  );

  const activityEntry = {
    $: {
      'android:name': activityName,
      'android:exported': 'true',
      'android:theme': '@style/Theme.QuickAction.Transparent',
      'android:taskAffinity': '',
      'android:excludeFromRecents': 'true',
      'android:launchMode': 'singleTask',
      'android:screenOrientation': 'portrait',
      'android:configChanges':
        'keyboard|keyboardHidden|orientation|screenSize|screenLayout|uiMode|smallestScreenSize',
    },
  };

  if (existingIndex >= 0) {
    application.activity[existingIndex] = activityEntry as unknown as ManifestActivity;
  } else {
    application.activity.push(activityEntry as unknown as ManifestActivity);
  }

  return androidManifest;
}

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

const withQuickActionActivity: ConfigPlugin = (config) => {
  config = withAndroidManifest(config, (config) => {
    config.modResults = addQuickActionActivity(config.modResults);
    return config;
  });
  return withAppDelegate(config, (config) => {
    config.modResults.contents = configureHomeShortcutLaunch(config.modResults.contents);
    return config;
  });
};

export default createRunOncePlugin(withQuickActionActivity, 'withQuickActionActivity', '1.0.0');

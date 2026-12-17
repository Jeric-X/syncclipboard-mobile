import {
  AndroidConfig,
  ConfigPlugin,
  IOSConfig,
  withAndroidManifest,
  withXcodeProject,
  createRunOncePlugin,
} from 'expo/config-plugins';

/**
 * Adds ShareActivity to AndroidManifest.xml.
 * This transparent Activity handles shared content (text, files, images)
 * without showing the main app UI.
 */
function addShareActivity(
  androidManifest: AndroidConfig.Manifest.AndroidManifest
): AndroidConfig.Manifest.AndroidManifest {
  const application = androidManifest.manifest.application?.[0];
  if (!application) {
    console.warn('withShareActivity: No application element in AndroidManifest.xml');
    return androidManifest;
  }

  if (!application.activity) {
    application.activity = [];
  }

  const activityName = '.share.ShareActivity';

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
    'intent-filter': [
      {
        action: [{ $: { 'android:name': 'android.intent.action.SEND' } }],
        category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
        data: [{ $: { 'android:mimeType': '*/*' } }],
      },
      {
        action: [{ $: { 'android:name': 'android.intent.action.SEND_MULTIPLE' } }],
        category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
        data: [{ $: { 'android:mimeType': '*/*' } }],
      },
    ],
  };

  if (existingIndex >= 0) {
    application.activity[existingIndex] = activityEntry as unknown as ManifestActivity;
  } else {
    application.activity.push(activityEntry as unknown as ManifestActivity);
  }

  return androidManifest;
}

/** 分享扩展通过共享偏好传递批次，并按创建时间清理应用组内的缓存。 */
const withShareExtensionPrivacy: ConfigPlugin = (config) =>
  withXcodeProject(config, (mod) => {
    const project = mod.modResults;
    const name = 'expo-sharing-extension';
    const targetUuid = project.findTargetKey(name) ?? project.findTargetKey(`"${name}"`);
    if (!targetUuid) {
      throw new Error('Cannot find the expo-sharing extension target');
    }

    // expo-sharing 首次生成的各构建阶段同名，按目标和阶段类型定位，避免写入主应用。
    const phases = project.hash.project.objects.PBXResourcesBuildPhase;
    const target = project.pbxNativeTargetSection()[targetUuid];
    const resources = target.buildPhases.find(({ value }: { value: string }) => phases[value]);
    if (!resources) {
      throw new Error('Cannot find the expo-sharing extension resources');
    }
    IOSConfig.XcodeUtils.addFileToGroupAndLink({
      project,
      groupName: name,
      targetUuid,
      filepath: '../../src/sharing/ios/PrivacyInfo.xcprivacy',
      addFileToProject: ({ file }) => {
        file.lastKnownFileType = 'text.xml';
        project.addToPbxFileReferenceSection(file);
        project.addToPbxBuildFileSection(file);
        phases[resources.value].files.push({
          value: file.uuid,
          comment: 'PrivacyInfo.xcprivacy in Resources',
        });
      },
    });
    return mod;
  });

const withShareActivity: ConfigPlugin = (config) => {
  return withAndroidManifest(withShareExtensionPrivacy(config), (config) => {
    config.modResults = addShareActivity(config.modResults);
    return config;
  });
};

export default createRunOncePlugin(withShareActivity, 'withShareActivity', '1.0.0');

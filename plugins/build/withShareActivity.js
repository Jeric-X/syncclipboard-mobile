"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const config_plugins_1 = require("expo/config-plugins");
/**
 * Adds ShareActivity to AndroidManifest.xml.
 * This transparent Activity handles shared content (text, files, images)
 * without showing the main app UI.
 */
function addShareActivity(androidManifest) {
    const application = androidManifest.manifest.application?.[0];
    if (!application) {
        console.warn('withShareActivity: No application element in AndroidManifest.xml');
        return androidManifest;
    }
    if (!application.activity) {
        application.activity = [];
    }
    const activityName = '.share.ShareActivity';
    const existingIndex = application.activity.findIndex((a) => a.$['android:name'] === activityName);
    const activityEntry = {
        $: {
            'android:name': activityName,
            'android:exported': 'true',
            'android:theme': '@style/Theme.QuickAction.Transparent',
            'android:taskAffinity': '',
            'android:excludeFromRecents': 'true',
            'android:launchMode': 'singleTask',
            'android:screenOrientation': 'portrait',
            'android:configChanges': 'keyboard|keyboardHidden|orientation|screenSize|screenLayout|uiMode|smallestScreenSize',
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
        application.activity[existingIndex] = activityEntry;
    }
    else {
        application.activity.push(activityEntry);
    }
    return androidManifest;
}
/** 分享扩展通过共享偏好传递批次，并按创建时间清理应用组内的缓存。 */
const withShareExtensionPrivacy = (config) => (0, config_plugins_1.withXcodeProject)(config, (mod) => {
    const project = mod.modResults;
    const name = 'expo-sharing-extension';
    const targetUuid = project.findTargetKey(name) ?? project.findTargetKey(`"${name}"`);
    if (!targetUuid) {
        throw new Error('Cannot find the expo-sharing extension target');
    }
    // expo-sharing 首次生成的各构建阶段同名，按目标和阶段类型定位，避免写入主应用。
    const phases = project.hash.project.objects.PBXResourcesBuildPhase;
    const target = project.pbxNativeTargetSection()[targetUuid];
    const resources = target.buildPhases.find(({ value }) => phases[value]);
    if (!resources) {
        throw new Error('Cannot find the expo-sharing extension resources');
    }
    config_plugins_1.IOSConfig.XcodeUtils.addFileToGroupAndLink({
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
const withShareActivity = (config) => {
    return (0, config_plugins_1.withAndroidManifest)(withShareExtensionPrivacy(config), (config) => {
        config.modResults = addShareActivity(config.modResults);
        return config;
    });
};
exports.default = (0, config_plugins_1.createRunOncePlugin)(withShareActivity, 'withShareActivity', '1.0.0');

"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const config_plugins_1 = require("expo/config-plugins");
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const targetName = 'QuickWidgets';
const widgetPath = '../src/widgets/ios';
const entitlements = 'QuickWidgets.entitlements';
/** 注册三个独立的桌面入口，复用已有的透明快捷操作界面。 */
const withAndroidWidgets = (config) => (0, config_plugins_1.withAndroidManifest)(config, (mod) => {
    const app = config_plugins_1.AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.receiver ??= [];
    for (const kind of ['Actions', 'Upload', 'Download']) {
        const name = `.widgets.${kind}Widget`;
        const resource = `widget_${kind.toLowerCase()}`;
        const receiver = {
            $: {
                'android:name': name,
                'android:exported': 'false',
                'android:label': `@string/${resource}`,
            },
            'intent-filter': [
                { action: [{ $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } }] },
            ],
            'meta-data': [
                {
                    $: {
                        'android:name': 'android.appwidget.provider',
                        'android:resource': `@xml/${resource}`,
                    },
                },
            ],
        };
        app.receiver = app.receiver.filter((entry) => entry.$['android:name'] !== name);
        app.receiver.push(receiver);
    }
    return mod;
});
/** 扩展复用分享功能的 App Group，只共享样式名。图稿随扩展打包，主应用读取同一份预览。 */
const withIosWidgets = (config) => (0, config_plugins_1.withXcodeProject)(config, async (mod) => {
    const project = mod.modResults;
    let key = project.findTargetKey(targetName) ?? project.findTargetKey(`"${targetName}"`);
    if (!key) {
        // node-xcode 仅在两个表都已存在时才会写入主应用的扩展依赖。
        project.hash.project.objects.PBXContainerItemProxy ??= {};
        project.hash.project.objects.PBXTargetDependency ??= {};
        const { uuid } = project.addTarget(targetName, 'app_extension', targetName);
        key = String(uuid);
        const source = 'QuickWidgets.swift';
        const strings = 'Localizable.xcstrings';
        const artwork = '../assets/QuickWidgetArt';
        const privacy = 'PrivacyInfo.xcprivacy';
        project.addBuildPhase([source], 'PBXSourcesBuildPhase', 'Sources', uuid);
        project.addBuildPhase([strings, artwork, privacy], 'PBXResourcesBuildPhase', 'Resources', uuid);
        const group = project.addPbxGroup([source, strings, artwork, privacy, 'QuickWidgets.plist', entitlements], targetName, widgetPath);
        project.addToPbxGroupType(group.uuid, project.getFirstProject().firstProject.mainGroup, 'PBXGroup');
        // node-xcode 尚未识别 Xcode 字符串目录，显式声明以便编译为各语言的 .strings。
        const catalog = project.pbxFileReferenceSection()[group.pbxGroup.children[1].value];
        catalog.lastKnownFileType = 'text.json.xcstrings';
        const folder = project.pbxFileReferenceSection()[group.pbxGroup.children[2].value];
        folder.lastKnownFileType = 'folder';
        const manifest = project.pbxFileReferenceSection()[group.pbxGroup.children[3].value];
        manifest.lastKnownFileType = 'text.xml';
    }
    const target = project.pbxNativeTargetSection()[key];
    if (!target || !mod.ios?.bundleIdentifier) {
        throw new Error('Cannot configure the QuickWidgets extension');
    }
    // Xcode mod 早于 Info.plist mod 执行，直接读取 expo-sharing 的配置及其默认规则。
    const sharing = mod.plugins?.find((entry) => Array.isArray(entry) && entry[0] === 'expo-sharing');
    const options = Array.isArray(sharing)
        ? sharing[1]
        : undefined;
    const appGroup = options?.ios?.appGroupId ?? `group.${mod.ios.bundleIdentifier}`;
    // 首次自动签名时就让 Xcode 读到具体应用组，避免依赖构建阶段才展开的变量。
    const root = mod.modRequest.platformProjectRoot;
    const template = await (0, promises_1.readFile)((0, node_path_1.join)(root, widgetPath, entitlements), 'utf8');
    await (0, promises_1.writeFile)((0, node_path_1.join)(root, entitlements), template.replace('$(WIDGET_APP_GROUP)', appGroup));
    const reference = project
        .pbxGroupByName(targetName)
        ?.children.find((child) => child.comment === entitlements);
    if (reference) {
        const file = project.pbxFileReferenceSection()[reference.value];
        file.sourceTree = 'SOURCE_ROOT';
        file.lastKnownFileType = 'text.plist.entitlements';
    }
    const { attributes } = project.getFirstProject().firstProject;
    attributes.TargetAttributes ??= {};
    const signing = (attributes.TargetAttributes[key] ??= {});
    signing.ProvisioningStyle ??= 'Automatic';
    signing.SystemCapabilities ??= {};
    signing.SystemCapabilities['com.apple.ApplicationGroups.iOS'] = { enabled: 1 };
    // Expo 默认配置团队时两个扩展尚未创建。未指定团队时保留项目继承和 CLI 自动签名。
    if (mod.ios.appleTeamId) {
        config_plugins_1.IOSConfig.DevelopmentTeam.updateDevelopmentTeamForPbxproj(project, mod.ios.appleTeamId);
    }
    const configurations = config_plugins_1.IOSConfig.XcodeUtils.getBuildConfigurationsForListId(project, target.buildConfigurationList);
    for (const [, configuration] of configurations) {
        configuration.buildSettings.CODE_SIGN_STYLE ??= signing.ProvisioningStyle;
        Object.assign(configuration.buildSettings, {
            PRODUCT_BUNDLE_IDENTIFIER: `"${mod.ios.bundleIdentifier}.QuickWidgets"`,
            INFOPLIST_FILE: `"${widgetPath}/QuickWidgets.plist"`,
            CODE_SIGN_ENTITLEMENTS: entitlements,
            WIDGET_APP_GROUP: `"${appGroup}"`,
            IPHONEOS_DEPLOYMENT_TARGET: mod.ios.deploymentTarget,
            CURRENT_PROJECT_VERSION: mod.ios.buildNumber ?? '1',
            MARKETING_VERSION: mod.version ?? '1.0',
            APPLICATION_EXTENSION_API_ONLY: 'YES',
            SWIFT_VERSION: '5.0',
            TARGETED_DEVICE_FAMILY: '"1,2"',
        });
    }
    return mod;
});
const withQuickWidgets = (config) => {
    const widgets = withIosWidgets(withAndroidWidgets(config));
    return (0, config_plugins_1.withAppBuildGradle)(widgets, (mod) => {
        const source = "android.sourceSets.main.assets.srcDir '../../src/widgets/assets'";
        if (!mod.modResults.contents.includes(source)) {
            mod.modResults.contents += `\n${source}\n`;
        }
        return mod;
    });
};
exports.default = withQuickWidgets;

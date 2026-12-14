import { type AndroidManifest, type ExportedConfig, withPlugins } from 'expo/config-plugins';
import withNetworkSecurityConfig from '../../../plugins/withNetworkSecurityConfig';
import withProcessTextManifest from '../../../plugins/withProcessTextManifest';
import withQuickActionActivity from '../../../plugins/withQuickActionActivity';
import withQuickSettingsTileManifest from '../../../plugins/withQuickSettingsTileManifest';
import withServiceRestartActivity from '../../../plugins/withServiceRestartActivity';
import withShareActivity from '../../../plugins/withShareActivity';

async function applyManifestPlugins(application: AndroidManifest['manifest']['application']) {
  const config: ExportedConfig = withPlugins(
    { name: 'SyncClipboard', slug: 'syncclipboard', _internal: { projectRoot: process.cwd() } },
    [
      withNetworkSecurityConfig,
      withQuickSettingsTileManifest,
      withProcessTextManifest,
      withQuickActionActivity,
      withShareActivity,
      withServiceRestartActivity,
    ]
  );
  const mod = config.mods?.android?.manifest;
  if (!mod) {
    throw new Error('Android manifest mod was not registered');
  }

  const result = await mod({
    ...config,
    modRawConfig: config,
    modRequest: {
      projectRoot: process.cwd(),
      platformProjectRoot: 'android',
      platform: 'android',
      modName: 'manifest',
      introspect: true,
    },
    modResults: {
      manifest: {
        $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
        queries: [],
        application,
      },
    },
  });
  return result.modResults.manifest.application;
}

it.each([{ application: undefined }, { application: [] }])(
  '清单无可用 application 时保留原值 $application',
  async ({ application }) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await applyManifestPlugins(application)).toEqual(application);
      expect(warn).toHaveBeenCalledTimes(6);
    } finally {
      warn.mockRestore();
    }
  }
);

it('重复注入保留已有 Activity，且网络配置、四个入口和两个磁贴均生效', async () => {
  const initial = await applyManifestPlugins([
    {
      $: { 'android:name': '.MainApplication' },
      activity: [{ $: { 'android:name': '.MainActivity' } }],
    },
  ]);
  const application = (await applyManifestPlugins(initial))?.[0];
  expect(application?.$['android:networkSecurityConfig']).toBe('@xml/network_security_config');
  expect(application?.activity?.map((item) => item.$['android:name']).sort()).toEqual([
    '.MainActivity',
    '.processtext.ProcessTextActivity',
    '.quickaction.QuickActionActivity',
    '.servicerestart.ServiceRestartActivity',
    '.share.ShareActivity',
  ]);
  expect(application?.service?.map((item) => item.$['android:name']).sort()).toEqual([
    '.quicksettings.DownloadTileService',
    '.quicksettings.UploadTileService',
  ]);
});

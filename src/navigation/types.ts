export type SettingsDetailSection =
  | 'syncAndHistorySection'
  | 'backgroundTasksSection'
  | 'permissionsSection'
  | 'storageSection'
  | 'logsAndDebugSection';

export type SettingsStackParamList = {
  SettingsMain: { serverSaved?: 'added' | 'updated' } | undefined;
  ServerEditor: { serverId: string } | undefined;
  SettingsDetail: { section: SettingsDetailSection };
  NetworkAutoSwitch: undefined;
  NetworkRuleEditor: { ruleId?: string; duplicateFromId?: string } | undefined;
  ColorThemes: undefined;
  WidgetStyle: undefined;
  CustomAccent: { kind: 'new' } | { kind: 'copy' | 'edit'; id: string };
  CurrentNetwork: undefined;
};

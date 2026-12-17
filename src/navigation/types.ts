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
  CustomAccent: undefined;
  CurrentNetwork: undefined;
};

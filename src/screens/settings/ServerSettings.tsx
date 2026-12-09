import { ServerListItem } from '@/components';
import { useTheme } from '@/hooks/useTheme';
import { networkAutoSwitchService } from '@/services/NetworkAutoSwitchService';
import { useSettingsStore } from '@/stores';
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { ChevronDown, ChevronUp, Plus } from 'react-native-feather';
import type { SettingsModuleProps } from './types';

interface Props extends SettingsModuleProps {
  onAdd: () => void;
  onEdit: (serverId: string) => void;
}

/** 设置首页的服务器列表。 */
export const ServerSettings = ({ showMessage, onAdd, onEdit }: Props) => {
  const { theme } = useTheme();

  const { t } = useTranslation();

  const { config, deleteServer, setActiveServer, updateModule } = useSettingsStore();

  const [serversCollapsed, setServersCollapsed] = useState(true);

  // 获取服务器列表
  const servers = config?.servers || [];

  const activeServerIndex = config?.activeServerIndex ?? -1;

  const activeServer = activeServerIndex >= 0 ? servers[activeServerIndex] : null;

  const handleEdit = (id?: string) => {
    if (id) {
      onEdit(id);
    } else {
      showMessage(t('networkAutoSwitch.missingTarget'), 'error');
    }
  };

  // 处理删除服务器
  const handleDeleteServer = async (index: number) => {
    try {
      await deleteServer(index);
      showMessage(t('settings.serverDeleted'), 'success');
    } catch (error: unknown) {
      showMessage(error instanceof Error ? error.message : t('common.operationFailed'), 'error');
    }
  };

  // 处理切换激活服务器
  const handleSetActiveServer = async (index: number) => {
    if (index === activeServerIndex) {
      if (servers.length > 1) {
        setServersCollapsed(true);
      }
      return;
    }

    if (servers.length > 1) {
      setServersCollapsed(true);
    }

    if (config?.networkAutoSwitch.enabled) {
      networkAutoSwitchService.beginManualOverride();
    }

    try {
      await setActiveServer(index);
      await updateModule('history', { needsHistoryReorganize: true });
      showMessage(t('settings.serverSwitched'), 'success');
    } catch (error: unknown) {
      showMessage(error instanceof Error ? error.message : t('common.operationFailed'), 'error');
    }
  };

  return (
    <View style={styles.section}>
      <View style={[styles.sectionHeaderBase, styles.sectionHeaderRow]}>
        <TouchableOpacity
          style={styles.sectionTitleContainer}
          onPress={() => servers.length > 1 && setServersCollapsed(!serversCollapsed)}
          disabled={servers.length <= 1}
        >
          <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
            {t('settings.serverSection')}
          </Text>
          {servers.length > 1 && (
            <View style={styles.collapseIcon}>
              {serversCollapsed ? (
                <ChevronDown color={theme.colors.textSecondary} width={18} height={18} />
              ) : (
                <ChevronUp color={theme.colors.textSecondary} width={18} height={18} />
              )}
            </View>
          )}
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel={t('server.addTitle')}
          onPress={onAdd}
        >
          <Plus color={theme.colors.primary} width={20} height={20} />
        </TouchableOpacity>
      </View>

      {servers.length === 0 ? (
        <View style={[styles.emptyCard, { backgroundColor: theme.colors.surface }]}>
          <Text style={[styles.emptyText, { color: theme.colors.textSecondary }]}>
            {t('settings.noServers')}
          </Text>
          <Text style={[styles.emptyHint, { color: theme.colors.textTertiary }]}>
            {t('settings.noServersHint')}
          </Text>
        </View>
      ) : serversCollapsed && servers.length > 1 ? (
        activeServer && (
          <ServerListItem
            config={activeServer}
            isActive={true}
            onPress={() => {}}
            onEdit={() => handleEdit(activeServer.id)}
            onDelete={() => handleDeleteServer(activeServerIndex)}
            affectedRuleCount={
              config?.networkAutoSwitch.rules.filter(
                (rule) => rule.targetServerId === activeServer.id
              ).length
            }
          />
        )
      ) : (
        <View style={styles.serverList}>
          {servers.map((server, index) => (
            <ServerListItem
              key={server.id ?? index}
              config={server}
              isActive={index === activeServerIndex}
              onPress={() => handleSetActiveServer(index)}
              onEdit={() => handleEdit(server.id)}
              onDelete={() => handleDeleteServer(index)}
              affectedRuleCount={
                config?.networkAutoSwitch.rules.filter((rule) => rule.targetServerId === server.id)
                  .length
              }
            />
          ))}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  section: {
    marginTop: 20,
  },
  sectionHeaderBase: {
    marginHorizontal: 16,
    marginBottom: 8,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  sectionTitleContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  collapseIcon: {
    marginTop: 1,
  },
  iconButton: {
    width: 34,
    height: 34,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  serverList: { gap: 12 },
  emptyCard: {
    marginHorizontal: 16,
    borderRadius: 12,
    padding: 32,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 16,
    fontWeight: '500',
    marginBottom: 8,
  },
  emptyHint: {
    fontSize: 14,
    textAlign: 'center',
  },
});

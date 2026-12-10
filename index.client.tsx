import type { PluginClientContext } from '@getpaseo/plugin/client';
import { ChannelSettings, ChannelWorkspacePanel } from './client/settings.tsx';
import { PLUGIN_NAME } from './shared/identity.ts';

export default function contribute(client: PluginClientContext) {
  const removeSettings = client.addSettingsScreen({
    id: 'settings',
    title: PLUGIN_NAME,
    icon: 'MessagesSquare',
    Component: ChannelSettings,
  });
  const removePanel = client.addWorkspacePanel({
    id: 'channels',
    title: PLUGIN_NAME,
    icon: 'MessagesSquare',
    locations: ['workspace', 'explorer'],
    Component: ChannelWorkspacePanel,
  });
  return () => {
    removePanel();
    removeSettings();
  };
}

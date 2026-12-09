import type { PluginClientContext } from '@getpaseo/plugin/client';
import { ChannelSettings } from './client/settings.tsx';
import { PLUGIN_NAME } from './shared/identity.ts';

export default function contribute(client: PluginClientContext) {
  return client.addSettingsScreen({
    id: 'settings',
    title: PLUGIN_NAME,
    icon: 'MessagesSquare',
    Component: ChannelSettings,
  });
}

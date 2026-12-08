import type { PluginClientContext } from '@getpaseo/plugin/client';
import { ChannelSettings } from './client/settings.tsx';

export default function contribute(client: PluginClientContext) {
  return client.addSettingsScreen({
    id: 'settings',
    title: 'Paseo Channel',
    icon: 'MessagesSquare',
    Component: ChannelSettings,
  });
}

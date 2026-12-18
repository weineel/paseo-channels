export const messageScopes = [
  'im:message.p2p_msg:readonly',
  'im:message.group_msg',
  'im:message:send_as_bot',
  'im:message:readonly',
];

export function feishuPermissionUrl(appId: string): string {
  const url = new URL('https://open.feishu.cn/page/scope-apply');
  url.searchParams.set('clientID', appId);
  url.searchParams.set('scopes', messageScopes.join(','));
  return url.toString();
}

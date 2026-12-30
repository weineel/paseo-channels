Connect Feishu, DingTalk, Discord, or Telegram bots to Paseo for instant messaging (IM). Each bot connection has its own owner, group access rules, and message routes. Continue an existing Paseo chat, start a separate agent for each conversation in a workspace, or let a project create a workspace and agent on the first allowed message. Git projects can use a separate worktree. Feishu group topics can keep separate agent histories and receive replies in the original topic.

### Create new bots

New and copied connection drafts can create bots from the connection form. Feishu supports QR authorization and fills the App ID and App Secret after confirmation. Telegram links to BotFather. DingTalk and Discord provide their official creation links and require manual credential entry.

### Images and files

All four channels accept images and files with a message. Attachment handling is enabled by default for each connection. Upgrades preserve an explicit opt-out. Mention the bot in the message or album caption when sending to a group. Feishu also supports files in directly quoted messages and can fetch attachments from the first post of a topic on demand. Each request allows up to 10 attachments, 20 MiB each and 50 MiB total. Lower platform limits apply. Files may remain on the Paseo host and their contents may be sent to your model provider.

### Progress and replies

Each connection can post progress as the agent works. Choose between stages alone and stages with tool names, and place the final answer in the progress message or send it separately. Feishu cards stream reply text alongside tool calls and collapse the completed execution details above the final answer. DingTalk supports an optional interactive card template and falls back to text.

### Setup

Use Paseo 0.19.3 or later. In **Settings → Plugins → Paseo Channels** or the **Paseo Channels** workspace tab, add a connection with credentials from your messaging platform and choose where its messages should go. Send the one-time pairing code to that bot in a direct message. Connection errors show the failed stage and any available error code. To use a group or channel, add the bot there and configure the group's allowlist or blocklist in Paseo. An allowed member triggers the bot with a mention. Feishu direct messages can use the app's availability scope, with separate routes for selected senders. Check existing direct-message routes before enabling that scope on an upgraded connection.

### Data and permissions

The plugin runs on your Paseo daemon. It keeps bot credentials, routes, conversation bindings, and queued messages in a local SQLite database restricted to the daemon user by filesystem permissions. Credentials are stored without application-level encryption and are sent to the corresponding messaging platform for authentication. The plugin uses the local Paseo API to look up agents, workspaces, projects and providers, and to dispatch authorized messages. With Feishu history enabled and the required app permissions, the plugin can add messages from the originating direct chat, group, or topic to the agent conversation. On-demand history reads follow Paseo's tool approval settings. Prompt and history content may be sent to your configured agent provider. Replies go back to the originating messaging platform. A configured project route can create a Git worktree.

Feishu has been verified with two live bots, including private chats, group mentions, topic replies, and conversation continuity after a daemon restart. DingTalk, Discord, and Telegram have automated protocol and routing coverage. Live account messaging for those three and attachment downloads on all four channels still need verification.

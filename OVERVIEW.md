Connect Feishu, DingTalk, Discord, or Telegram bots to Paseo for instant messaging (IM). Each bot connection has its own owner, group access rules, and message routes. Continue an existing Paseo chat, start a separate agent for each conversation in a workspace, or let a project create a workspace and agent on the first allowed message. Git projects can use a separate worktree. Feishu group topics can keep separate agent histories and receive replies in the original topic.

### Progress and replies

Each connection can post progress as the agent works. Choose between stages alone and stages with tool names, and place the final answer in the progress message or send it separately. DingTalk supports an optional interactive card template and falls back to text. Connection errors identify the failed stage and show available error codes in Paseo.

### Setup

In **Settings → Plugins → Paseo Channels**, add a connection with credentials from your messaging platform and choose where its messages should go. Send the one-time pairing code to that bot in a direct message. To use a group or channel, add the bot there and configure the group's allowlist or blocklist in Paseo. An allowed member triggers the bot with a mention. Agent tool approvals are handled in Paseo.

### Data and permissions

The plugin runs on your Paseo daemon. It keeps bot credentials, routes, conversation bindings, and queued messages in a local SQLite database restricted to the daemon user by filesystem permissions. Credentials are stored without application-level encryption and are sent to the corresponding messaging platform for authentication. The plugin uses the local Paseo API to look up agents, workspaces, projects and providers, and to dispatch authorized messages. Those messages may be sent to your configured agent provider. Replies go back to the originating messaging platform. A configured project route can create a Git worktree.

Feishu has been verified with two live bots, including private chats, group mentions, topic replies, and conversation continuity after a daemon restart. DingTalk, Discord, and Telegram have automated protocol and routing coverage. Live account messaging for those three is awaiting verification.

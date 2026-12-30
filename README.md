# Paseo Channels

通过飞书（Feishu，使用 Lark SDK）、钉钉（DingTalk，也称 DingDing）、Discord 和 Telegram 与 Paseo agent 对话。每个机器人有独立的连接、授权成员和即时消息去向。可以接续已有聊天、在指定工作区为每个会话创建 agent，或在项目下自动创建专属工作区。

## 渠道支持情况

四个渠道均支持文字对话和[随消息发送的图片与文件](#图片和文件)。群聊或频道需先配置访问规则，获准成员通过 @ 机器人发起请求。

| 渠道 | 人工实测 | 私聊范围 | 群聊或频道回复 | 执行进度 | 读取平台会话历史 | 接收图片和文件 |
| --- | --- | --- | --- | --- | --- | --- |
| 飞书 | 已实测 | 所有者或应用使用范围内的用户 | 原群或原话题，可按话题独立会话 | 动态卡片，可展开工具明细 | 支持 | 随消息、直接引用、话题首帖按需读取 |
| 钉钉 | 未实测 | 仅所有者 | 原群 | 文字，配置模板后可用互动卡片 | 不支持 | 随消息 |
| Discord | 未实测 | 仅所有者 | 原频道或线程，引用原消息 | 按钮查看私密详情 | 不支持 | 随消息 |
| Telegram | 未实测 | 仅所有者 | 原群或原论坛话题 | 点击标题展开详情 | 不支持 | 随消息 |

人工实测指使用真实账号与机器人收发消息。飞书已验证私聊、群内 @、原话题回复和重启后续聊。其余三个渠道已通过协议与路由自动化测试，仍待真实账号验证。**四个渠道的附件接收均待人工实测**。详见[验收记录](docs/verification/acceptance.md)。

## 本地安装

在运行 Paseo daemon 的机器上，进入本项目目录或已解包的插件目录。需要 Paseo 0.19.3 或更新版本，并已在该宿主启用插件。

```sh
npm ci --omit=dev --ignore-scripts
paseo plugin install "$PWD"
paseo plugin ls paseo-channels
```

最后一条命令应显示 `running`。目录源会从这个路径加载插件，请保留安装目录。修改本地源码后，运行 `paseo plugin reload paseo-channels`。

## 迁移本项目的旧开发版

如果此前以 `paseo-channel` 安装了本项目的开发版，可从最初安装时使用的源码 checkout 迁移。保持 daemon 运行，并在运行迁移命令前先确认 `plugin ls` 显示的旧插件来自这个 checkout 的目录或本机 Git URL。新装用户可跳过迁移。

```sh
channels_daemon_home="${PASEO_HOME:-$HOME/.paseo}"
paseo plugin ls paseo-channel --home "$channels_daemon_home" --json
```

确认是本项目的旧插件后，停用它，再用 Node.js 24 或更新版本运行迁移脚本。迁移成功后，安装新插件并确认连接和消息去向。让旧版保持停用，避免两个进程同时使用同一个机器人。

```sh
paseo plugin disable paseo-channel --home "$channels_daemon_home"
node scripts/migrate-paseo-channels.ts --home "$channels_daemon_home"
paseo plugin install git:weineel/paseo-channels --ref v0.2.0 --home "$channels_daemon_home"
paseo plugin ls paseo-channels --home "$channels_daemon_home"
```

脚本验证旧安装来源并复制 SQLite 数据库，保留原库、机器人凭据、配对、会话绑定和队列。发现已安装的新插件或新目录中已有数据库时会停止并提示核对。

## 配置飞书

1. 打开 **Settings → Plugins → Paseo Channels**。首次使用时，在该设备上选择 **Allow on this device**。
2. 点击 **新建连接**，选择 **飞书**，填写连接名称并选择消息去向。把测试应用的 App ID 和 App Secret 填入插件设置页，启用并保存。凭据由 daemon 保存，重新打开表单只显示凭据状态。
3. 在飞书自建应用中启用机器人能力。在连接设置里点击「申请权限」，一次选择基础消息收发和历史读取所需的四项权限，在飞书确认申请。长连接在线后，在开发者后台保存「使用长连接接收事件」，添加「接收消息 v2.0」事件 `im.message.receive_v1` 并发布版本。[飞书长连接文档](https://open.feishu.cn/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/event-subscription-configure-)
4. 在插件设置页为该连接生成配对码，使用自己的飞书账号私聊机器人发送配对码，然后发一条文字测试。群聊需先把机器人加入指定测试群，在插件设置页启用该群和获准成员，再在群内 @ 对应机器人。
5. 接入第二个机器人时新建另一份连接，单独录入凭据和配对。话题内的提示和答复会发回原话题。在工作区或项目模式下可开启「每个话题独立会话」。

完成配对后，飞书应用的使用范围管理谁可以私聊机器人。Paseo 先匹配发件人的个人规则，再使用连接的默认消息去向。多人使用同一机器人时，默认去向可选工作区或项目，为每个发件人自动创建独立的 Paseo 聊天。添加个人规则时，可以搜索最近私聊过机器人或在群里 @ 过机器人的人，也可以手填飞书发件人 ID。已有飞书连接升级后，在设置页核对默认去向和已有私聊规则，再启用飞书应用的使用范围并保存。

每条群规则可选白名单或黑名单。白名单默认只开放给所有者和名单中的成员。黑名单开放给名单以外的群成员，留空时全群都可通过 @ 调用。钉钉、Discord 和 Telegram 也使用同样的群规则。

飞书历史读取默认开启。群主线和私聊在请求依赖前文时读取当前会话。话题内 @ 机器人时，会带上首帖和请求前最多 10 条回复，较早消息可按需补查。按需读取遵循 Paseo 的工具审批策略。要使用飞书历史，请让不同群或私聊分别使用自己的 Paseo 聊天。已有连接可从「申请权限」补齐历史权限。[飞书会话历史](docs/design.md#飞书会话历史设计已确认)

每条飞书连接都可在「处理提示」选择表情回应、文字回复或关闭提示。表情默认使用 `Typing`（打字），也可选择 👌 或 🤔。「完成后撤下开始回执」和「完成后添加 DONE 表情」默认开启，可分别关闭。成功回合的最终答复送达后，机器人在原请求上添加 DONE。表情回应使用应用权限 `im:message.reactions:write_only` 或 `im:message`。[飞书表情回应接口](https://open.feishu.cn/document/server-docs/im-v1/message-reaction/create.md)

源码仓库提供 `./scripts/save-feishu-test-config.command`，用于联调前在**本机终端**暂存两个飞书测试应用的配置。App Secret 隐藏输入，文件保存在权限受限、Git 忽略的 `.local/` 目录。只在本机联调程序中使用这些文件。日常配置使用插件设置页。

工作区按「机器人名 · 群名或私聊名」命名。要让飞书返回群名，应用可申请 `im:chat:read`。读取私聊用户姓名可使用 `contact:contact.base:readonly` 加姓名字段权限 `contact:user.base:readonly`，并将测试用户纳入通讯录可见范围。平台未提供可读名称时，插件使用会话 ID。[群信息权限](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat/get.md) · [用户姓名字段权限](https://open.feishu.cn/document/server-docs/contact-v3/user/get.md)

## 图片和文件

每个连接都可单独设置「接收图片和文件」。新连接和未设置过此项的已有连接默认开启，升级后保留已关闭的选择。获准用户可以在私聊中直接发图或文件。在群聊、频道或话题中，请在同一条消息或相册说明中 @ 机器人并写上问题。

- **飞书**支持图文混排、单图和文件。还可以直接引用文件提问，或在话题内随时 @ 机器人询问首帖附件。首帖无需 @，只在任务需要时下载，原消息及文件须仍可读。
- **钉钉**支持单图、普通文件和富文本中的多张图片。机器人使用[回调中的下载码](https://open.dingtalk.com/document/orgapp/receive-message)换取临时链接。下载码过期时请重新发送。
- **Discord** 支持一条消息中的多个附件。排队时[下载链接过期](https://docs.discord.com/developers/reference#signed-attachment-cdn-urls)会尝试从原消息刷新，需要机器人仍可读取该消息。
- **Telegram** 支持照片、文档和相册。收到相册后等待 800 毫秒合并同一聊天、话题和发送者的同组附件。迟到的图片可能分开处理，群内未带 @ 的部分不会单独触发。官方 [Bot API](https://core.telegram.org/bots/api#getfile) 的单文件下载上限为 20 MB。

每次请求最多 10 个附件，单个最多 20 MiB，合计最多 50 MiB。平台限制更低时以平台为准。部分附件无法取得时，机器人会提示缺失项。文件解析和看图能力取决于模型、工具及其访问权限。机器人只接收附件，答复不回传文件。

上传的文件可能长期保存在 Paseo 主机上，内容可能发送给配置的模型服务。关闭开关不会删除已经上传的文件。

## 配置执行进度

在每条连接的「进度与答复」中，「更新进度消息」默认开启。每条请求轮到处理时都会发出进度消息，默认展示本轮阶段与工具名称，最终答案显示在进度消息中。可将详细程度改为「仅阶段」，也可选择另发最终答复。关闭进度后，机器人只发送最终答复和必要的审批提示，飞书原消息上的表情回执仍按连接设置生效。

飞书选择在进度卡片内显示答复时，助手文字会在生成过程中逐步更新，并与工具调用按发生顺序交替显示。工具完成时在原位置更新状态，有公开明细或网页来源的调用可展开查看。回合结束后，过程说明和工具调用收进「已完成」折叠区，最终答复显示在下方。选择「仅阶段」时显示阶段和正文。卡片装不下完整内容时，最终答复会另发。

Telegram 可点击进度标题查看详情。Discord 的「查看进度」按钮向点击者展示详情。钉钉可填写进度卡片模板 ID 来启用互动卡片，留空时发送文字进度和单独的最终答复。[钉钉卡片模板配置](docs/dingtalk-progress.md)

## 创建新机器人

新建或复制连接时点击「创建新机器人」。已保存的连接可先复制再创建新机器人。创建后回到设置页核对凭据，点击保存。

| 官方入口 | 创建方式 | 凭据 |
| --- | --- | --- |
| [飞书开放平台](https://open.feishu.cn/app) | 在插件内扫码或点击授权链接，确认后核对实际批准的权限和事件订阅。也可在开放平台手动创建。 | 授权后自动填入，手动创建时复制 App ID 和 App Secret |
| [钉钉开放平台](https://open-dev.dingtalk.com/) | 尚未确认第三方可使用官方扫码注册，本版通过链接创建企业内部应用。 | 手动粘贴 Client ID 和 Client Secret |
| [Telegram BotFather](https://t.me/BotFather) | 手机扫码或点击链接，发送 `/newbot` 并按提示创建。 | 手动粘贴 Bot Token |
| [Discord Developer Portal](https://discord.com/developers/applications) | 通过链接创建应用，在 Bot 页面获取令牌。 | 手动粘贴 Bot Token |

飞书和 Telegram 提供手机扫码入口，钉钉和 Discord 仅提供链接。各平台的手机创建流程尚未真机验收。

## 配置其他渠道

每个机器人在插件设置页各建一条连接。启用后先私聊发送该连接的配对码，再添加要使用的群或频道。

| 渠道 | 平台配置 |
| --- | --- |
| 钉钉 | 为企业内部应用添加机器人能力，选择 Stream 模式，发布到测试用户可用的范围。在插件中填写 Client ID 与 Client Secret。把机器人添加到目标群。使用长期会话或过期会话链接时，应用需具备相应的机器人发消息权限。[机器人文档](https://open.dingtalk.com/document/development/robot-overview) |
| Discord | 在 Developer Portal 创建应用和 Bot，取得 Bot Token。把机器人安装到服务器，授予目标频道的查看、发送消息、读取消息历史权限。需要在线程中使用时，还需允许在线程内发送消息。私聊与显式 @ 的消息可通过标准 Gateway intents 接收。[Gateway 文档](https://docs.discord.com/developers/events/gateway#message-content-intent) |
| Telegram | 通过 BotFather 创建机器人，复制 Bot Token。插件使用长轮询，接入前请确认该机器人没有正在使用的 webhook 或另一套轮询程序。群里用普通文字 @ 触发时，在 BotFather 关闭该机器人的群隐私模式并按提示重新入群，或使用已有群管理权限的机器人。插件只接纳指定群中获准成员对它的 @。[Telegram Bot FAQ](https://core.telegram.org/bots/faq) |

## 开发

[新增渠道开发指引](docs/adding-a-channel.md)

发布 Git 标签或提交插件市场更新前，运行 `npm run release:verify-hosts`。检查会在隔离目录中分别启动插件声明的最低 Paseo 版本和 npm 当前稳定版，验证话题新建 Agent、原话题回复，以及宿主重启后继续处理队列并去重。运行环境需要可用的 Codex 登录。两轮都通过后再发布。

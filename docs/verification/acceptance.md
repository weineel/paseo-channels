# 首版验收记录

验收环境为 macOS，Node.js 24.22.1，npm 11.19.1。2026-12-08 首轮使用 Paseo 0.19.3，两台真实飞书机器人完成长连接和重启重连验证。2026-12-09 09:43 复查时隔离 daemon 仍为 0.19.3；重启后的 worker 及本机 CLI 复查均为 0.20.2。插件继续使用 0.19.3 SDK。

2026-12-09 两台机器人均已完成真人配对。飞书的机器人群列表分别返回用户指定的同一测试群。已通过验收 daemon 的插件接口为两条连接各启用该群（群摘要 `f3d14297bcec`），仅已配对所有者可调用。两条群规则使用同一验收工作区，每条连接内的会话各建自己的 agent。私聊继续使用各自预选的 agent。

第一台飞书机器人已完成真实私聊和续接。两轮都在 agent `5db5cbe2aeaa` 和工作区 `cbc5227855b7`，Paseo 时间线与飞书回执交叉核对通过。两轮的处理提示和最终答复均回到同一私聊，各自引用原消息。下面的消息和回合 ID 均为摘要。

| 会话 | 原消息 | Paseo 回合 | 处理提示 | 最终答复 | 结果 |
| --- | --- | --- | --- | --- | --- |
| 第一台私聊，首轮 | `2187a5e39552` | `017366478819` | `307f0e1d1a2f` | `7b1f8a2b7bca` | 答出专用标记 `CHANNEL-DM-42` |
| 第一台私聊，追问 | `677e3bdd093a` | `6436a24a521b` | `1749dc18b709` | `d4157b415077` | 输入未带标记，答复包含 `CHANNEL-DM-42` |
| 第一台私聊，重启后追问 | `183d882164b5` | `6144c7495a15` | 👌，表情回执 `d8a480737c3e` | `0e29bcf78336` | 同一私聊、工作区和 agent，输入未带标记，答复包含 `CHANNEL-DM-42` |

同群初次登记时，两条真实 @ 分别进入不同的 agent。处理提示、审批提示和最终答复都引用各自的原群消息。登记措辞触发了工具审批，验收时中止这两个回合。

| 机器人 | 原消息 | 目标 agent | Paseo 回合 | 处理提示 | 最终答复 |
| --- | --- | --- | --- | --- | --- |
| 第一台 | `bf1627334021` | `782faee50345` | `a4fd740cd07e` | `c8360290a247` | `c5edc963ea5e` |
| 第二台 | `8cffb1871be0` | `2cabdaf4fb6a` | `b9e673cae091` | `76b8c27b40a0` | `f2b04f1762b1` |

09:45（Asia/Shanghai），在验收实例没有 Paseo 客户端连接时执行 `paseo daemon restart --home "$PWD/.local/acceptance-home" --timeout 30`。worker 从 `98597` 切换到 `37634`。两台机器人均恢复在线，配对和群授权保留。停用探针在重启后仍停用。随后为第一台的验收群开启「每个话题独立会话」，并给新话题 agent 配置纯文本验收提示词。09:56 的真实私聊追问复用重启前的工作区和 agent，正确答出历史标记。独立话题执行重叠待实测。

第一台在测试群的两个真实话题接收了不同标记。两条消息各自触发独立的 Paseo agent，当时的文字提示和最终答复均匹配原群、原话题及原消息。第二批仍各自复用原 agent。两批的宿主执行窗口均未重叠，第二批前后间隔 712 毫秒。

| 标记 | 话题 | Agent | 回合 | 原消息 | 处理提示 | 最终答复 | 宿主执行时间（上海） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `CHANNEL-TOPIC-B` | `cb15e28ae723` | `8ca4bf30f6d7` | `2ec4fa10a140` | `a5132810882e` | `4ba40a74010b` | `ae8636eda6bc` | 09:48:03.630 至 09:48:18.382 |
| `CHANNEL-TOPIC-A` | `940dde65e6ea` | `c94c45f65772` | `6cc4cdf4d363` | `5331bd155fa6` | `395b8cec13f2` | `60e3b9591aeb` | 09:48:41.208 至 09:48:55.735 |

用户随后要求把开始处理时的文字提示默认改为表情，并按机器人连接设置。两条话题回执来自改动前。变更至新版后，飞书已为 09:56 的原私聊消息返回真实 👌 回执，最终答复正常引用该消息。[表情回应权限](https://open.feishu.cn/document/server-docs/im-v1/message-reaction/create.md)

处理完成后可另行配置 DONE。此设置默认关闭，第一台验收机器人已开启。09:59 收到真实群主线消息 `e2406d4df77a`，对应 agent `782faee50345`、回合 `caa729229a9d`，输入和答复均包含 `CHANNEL-BOT-A`。飞书先确认原请求上的 👌（`1b3bf7edd8fe`），再确认引用原请求的最终答复（`d37d481410ef`）及原请求上的 DONE（`5fafb222d1ab`）。自动化覆盖工具审批、回合失败或答复送达失败时不会标完成。

同一群主线的 `CHANNEL-BOT-B` 只进入第二条连接，飞书原消息为 `88902082442f`，对应 agent `2cabdaf4fb6a`、回合 `615b2bc77375`。飞书 👌 回执为 `be9c7bef7187`，最终答复 `7a6563af31b7` 引用原消息并包含 B 标记。两条源消息分别只有各自机器人返回的收据。分别在群里接续各自标记待实测。

## 宿主、设置与自动化

| 验收项 | 已取得的证据 |
| --- | --- |
| 干净安装 | 在临时目录执行 `npm pack --ignore-scripts`，检查归档的 27 个文件，包含 `npm-shrinkwrap.json`，无 `.local`、机器人凭据或 `node_modules`。解包后分别执行 `npm install --omit=dev --ignore-scripts` 和 `npm ci --omit=dev --ignore-scripts`，均安装 83 个包，锁文件字节一致。关闭 Web UI 和 relay，在独立 daemon 中执行 `paseo plugin install <解包目录>`，`paseo plugin ls paseo-channel` 返回 `running`。插件 RPC 返回空连接列表、该实例的测试项目和 4 个可用 Provider |
| 设置页 | 从宿主 Settings → Plugins → Paseo Channel 实际新建、编辑、启用、停用和移除连接。启用后列表显示「连接中」，停用后显示「已停用」；重开核对三种去向、群规则与凭据回读。Chromium 自动化另覆盖配对入口和话题开关显隐。[界面操作记录](settings.md) |
| 凭据 | 独立 daemon 的虚拟密钥探针检查连接列表 RPC 与 daemon 日志，均未出现虚拟标记。临时数据库的普通配置列与页面回读无该标记，目录权限为 0700，数据库为 0600。模拟凭据失效后状态为 error，15 秒后自动重试，替换同一应用的凭据后恢复 online。真实机器人验收记录只保留状态和计数 |
| 三种去向 | 无界面的独立 daemon 分别创建项目下的新工作区与 agent、工作区内的新 agent，续用已有聊天。新 IM 会话得到不同 ID，原绑定重启后仍指向原工作区和 agent。宿主返回专用标记 `CHANNEL-COLD-42`，重启后恢复同一回合，再发追问仍得到该标记。归档工作区后提示重新选择去向。[宿主集成测试](../../tests/paseo-host.integration.test.ts) |
| 创建参数与 Git | 通过实际宿主列出模型、思考强度、模式与 profile，并创建 agent。用宿主 API 测试替身核对自定义系统提示词与创建参数，编辑 profile 后，旧绑定保留，新 agent 使用新提示词。另用真实 Git 项目创建一个默认工作区和两个独立 worktree，两次创建之间更新 main。默认工作区沿用项目目录，两个检出目录的 HEAD 分别等于创建时的基准提交。三个工作区的名称、工作区与 agent ID、目录和分支均核对通过 |
| 授权、共享与队列 | 连接级单次配对码限时，未获准成员与无 @ 的群消息不触发业务请求。指定群去向覆盖默认值，跨工作区改派建立新绑定，改启动参数保留原绑定。在独立 daemon 中将已授权的测试群从工作区 A 改派到 B，分别创建不同的 agent。随后移除该群规则和连接，两个 agent、工作区、worktree 分支仍可读取。多个来源共享同一 agent 需各自显式开启共享，共享 agent 排队，独立 agent 可并行。事件重投、首消息竞争、解析失败重试、已派发回合恢复与回信分块恢复有自动化断言。回合归属含混时不给群发送混合答案，审批轮提示前往 Paseo。[授权与绑定](../../tests/store.test.ts) · [并发派发](../../tests/dispatch-order.test.ts) · [恢复](../../tests/recovery.test.ts) · [回合归属](../../tests/paseo.test.ts) |

类型检查通过。新增表情设置后，设置 PASEO_CHANNEL_TEST_CLI 的全量测试为 52 项通过，0 失败、0 跳过。新增覆盖飞书表情请求路径、权限失败、各连接的回执模式、旧连接设置回读，以及恢复时识别原回合失败。套件包含四渠道协议与路由测试以及无界面真实宿主集成测试。代码审查及针对性修复见[审查记录](review.md)。宿主集成命令需本机有可用的 Codex Provider，测试会创建并清理独立 daemon。

```sh
npm run typecheck
PASEO_CHANNEL_TEST_CLI="$(command -v paseo)" npm test
node --experimental-transform-types --test 'tests/channels/*.test.ts'
node --experimental-transform-types --test tests/store.test.ts tests/bridge.test.ts tests/dispatch-order.test.ts tests/recovery.test.ts tests/paseo.test.ts tests/settings.test.ts tests/settings-ui.test.ts
PASEO_CHANNEL_TEST_CLI="$(command -v paseo)" node --experimental-transform-types --test tests/paseo-host.integration.test.ts
```

## 各渠道的收发证据

| 渠道 | 协议与路由自动化 | 平台真实收发 |
| --- | --- | --- |
| 飞书 | 使用两个机器人标识回放同一群事件，只有被 @ 的机器人接纳文字。保留原消息与 thread ID。表情模式针对原消息调用 reactions 接口，文字提示和最终答复通过回复接口。不同连接的接收次序独立于名称查询耗时，授权、重投、群共享与独立话题绑定均有覆盖 | 两台真实长连接均在线并配对。真实私聊续接、重启续聊、原消息上的开始与完成表情、同群分别 @ 和标记隔离、两个话题各自落到独立 agent 并原位回复已通过。群历史续接与话题并行待实测 |
| 钉钉 | Stream 回调的机器人标识、定向 @、成员与群规则、入队后 ACK、断线重连后的私聊与专人回信、原会话 webhook 及过期后的机器人 API 回退 | 协议与路由测试通过，真实收发待实测。未提供测试机器人的凭据与授权群 |
| Discord | Gateway READY 身份确认、断线后的 resume、私聊和群内定向 mention、拒绝其他机器人或 webhook、群授权、引用原消息及限制回复中的 mention | 协议与路由测试通过，真实收发待实测。未提供测试 Bot Token 与授权服务器 |
| Telegram | getMe 身份、网络短时故障后长轮询恢复并回复私聊原消息、长轮询更新确认、自己的 mention、群授权、原消息与 forum 话题定位、部分分块被限流后恢复、换 Token 时校验稳定身份 | 协议与路由测试通过，真实收发待实测。未提供测试 Bot Token 与授权群 |

钉钉、Discord 和 Telegram 均用两套独立的凭据夹具，经生产适配器和真实 SQLite 验证同群单独 @、同时 @、重复事件、分别进入原定 agent 并回到各自的回复位置。Telegram 另验证停启后的消息回放。

每个平台使用本仓库的事件夹具，把解析后的群消息送入实际的持久化授权和路由层，核对未获准成员被过滤、重投仅入队一次、会话覆盖与原回信位置。[平台测试](../../tests/channels) · [公共路由断言](../../tests/channels/group-route.ts)

## 恢复飞书实机验收

1. 在飞书开放平台的两个自建应用中确认已启用机器人、测试用户在可用范围内。「事件与回调 → 事件配置」选择长连接，订阅应用身份的 `im.message.receive_v1` 并发布版本。收发权限和设置入口见[本地配置说明](../../README.md)。
2. 在验收 daemon 的设置页为每条连接各生成一次配对码，或在项目目录的**本机终端**运行 `node scripts/feishu-acceptance.mjs pair`。在五分钟内私聊对应机器人发送其配对码。验收记录只记两条连接的配对状态。
3. 先私聊第一个机器人发送「只回复 CHANNEL-DM-42」，再问「我刚才的标记是什么？」，核对处理提示、飞书最终回复和预选 agent 的两轮历史。把两个机器人加入用户指定的同一测试群，分别 @ 一次以发现群和成员。打开本机验收实例的 Settings → Plugins → Paseo Channel，分别为两个连接添加刚发现的群；在群规则中覆盖去向，选验收工作区和 Provider（或 Agent profile）。每个连接保留自己的私聊去向。保存群及获准成员后发送业务测试消息。
4. 在群中分别 @ 对应机器人，发送「只回复 CHANNEL-BOT-A」和「只回复 CHANNEL-BOT-B」，核对各自的机器人、来源消息、目标 agent 和回信位置。把一个连接的群去向改为工作区或项目，打开「每个话题独立会话」。在两个不同话题分别 @ 该机器人，发送 CHANNEL-TOPIC-A 和 CHANNEL-TOPIC-B，核对提示与答案各在原话题、两个 agent 不同且执行时间有重叠。
5. 保持界面关闭并重启验收 daemon。在线恢复后，从原飞书会话追问标记，核对工作区、agent 和前次相同。实测完成后记录脱敏的消息、话题、agent 与回合对应关系，补全 [GOAL.md](../../GOAL.md) 的实机验收项。

在项目目录运行 `node scripts/feishu-acceptance.mjs status` 可查看两个连接的在线、配对和授权群计数。运行 `node scripts/feishu-acceptance.mjs report` 可核对实际送达记录、Paseo 回合、预先指定的输入及答复标记，以及飞书为开始提示、答复和完成表情返回的回执。报告将消息、会话、话题、工作区、agent 和回合 ID 转成摘要，字段缺失时保留为未知。该命令仅读取本机验收 daemon。

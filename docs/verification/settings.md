# 插件设置页验收

2026-12-08 在 macOS 本机创建隔离的 Paseo 0.19.3 daemon，启用插件和安装包自带的 Web UI，以目录源安装本项目。CLI 返回插件 `paseo-channel` 的状态为 `running`。浏览器使用独立 profile，连接测试 daemon 的 loopback 地址。本次所有输入均为虚拟凭据，测试连接保持停用。

从 **Settings → Plugins → Paseo Channel** 进入。首次打开时，宿主显示 **Allow on this device**，允许后在同页看到「机器人连接」和「新建连接」。通过真实控件与 daemon RPC 完成以下操作，每次保存后重新打开连接进行了核对。

| 场景 | 观察结果 |
| --- | --- |
| 切换四种渠道 | 宿主 Web 控件将飞书 App Secret、钉钉 Client Secret、Discord 与 Telegram 的 Bot Token 渲染为密码输入框。切换后显示对应渠道字段 |
| 新建飞书连接 | 保存名称、停用状态、虚拟 App ID 和 App Secret。列表显示「飞书 · 已停用」，编辑时显示「凭据已配置」，两个凭据输入框为空 |
| 项目与 Provider | 选中隔离 Git 项目、独立 worktree、基准分支 main、Codex 模型及其实际提供的思考强度。新增一条群授权规则，填写成员 ID 并启用每话题独立会话。保存后分支、模型、强度和成员均可回读 |
| 已有工作区与 Agent profile | 切换到指定工作区，选择宿主中配置的测试 profile，保存后回读对应工作区与 profile 名称 |
| 已有聊天与共享 | 选中隔离工作区中的已有测试 agent，显式开启共享。群规则继承这个目标时，独立话题开关隐藏。保存并重开后，宿主显示测试 agent 标题和已启用的共享开关 |
| 解除绑定 | 在确认移除后，设置页返回连接列表，测试连接从列表消失 |

`node --test tests/settings.test.ts tests/settings-ui.test.ts` 使用虚拟协议数据，在 Chromium 中补验了思考强度必选、近期群与成员选择、配对码展示和凭据写入后回读。针对三种去向的真实 IM 派发、双机器人及重启收发，按 [GOAL.md](../../GOAL.md) 的实机用例另行验收。

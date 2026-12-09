# 钉钉执行进度卡片

钉钉机器人连接可使用企业自己的卡片模板。模板 ID 留空时，机器人发送一次文字进度，并在任务结束后另发答案。

1. 在钉钉卡片搭建平台为该应用创建互动卡片模板，启用私聊和群聊投放。为应用开通互动卡片实例写权限。插件通过创建并投放卡片和更新卡片接口写入本轮进度。[创建并投放卡片](https://open.dingtalk.com/document/orgapp/create-and-deliver-cards) · [更新卡片](https://open.dingtalk.com/document/orgapp/interactive-card-update-interface)
2. 在模板中定义下列公有字符串变量，并绑定对应的文本组件。变量名区分大小写。

   | 变量 | 模板中的位置 |
   | --- | --- |
   | `title` | 始终可见的标题，例如「执行中」或「已完成」。 |
   | `details` | 可展开的进度内容。每行一个阶段或工具状态。 |
   | `answer` | 折叠区域外的多行正文。值为空时隐藏。 |

3. 创建默认值为假的本地布尔变量 `expanded`。将「查看进度」选择框绑定到该变量，点击时切换其值，详情组件的显示条件设为 `expanded` 为真。展开状态由当前用户的客户端维护。发布模板前用多行详情和一段较长的答案预览，确认折叠区域只包含详情。[卡片本地数据](https://open.dingtalk.com/document/development/public-private-and-local-data)
4. 发布模板，将发布后的模板 ID 填入 Paseo 的钉钉机器人连接设置，开启「更新进度消息」。用一条私聊或群内 @ 触发请求，即可在原会话看到卡片。

# 按目标 agent 派发消息

一个 Paseo agent 可以显式供多个 IM 会话共享，每轮答复都需要送回发起该轮的会话。插件按目标 agent 排队，一次派发一条 IM 消息，将执行回合关联到原消息和回复位置。不同 agent 独立派发，可以并行。

Paseo 0.19.3 的 SDK 在发送后按 agent ID 等待结果，宿主队列还可能将相同模式的多条消息合到一个回合。如果让两个群分别向同一个忙碌的 agent 连续派发，单凭最终答复无法确定它属于哪个群。[SDK 等待结果的实现](https://github.com/getpaseo/paseo/blob/v0.19.3/packages/client/src/index.ts#L1305-L1315) · [宿主队列合并消息的实现](https://github.com/getpaseo/paseo/blob/v0.19.3/packages/server/src/server/agent/agent-messages/delivery.ts#L294-L311)

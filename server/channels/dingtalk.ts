import { clearTimeout, setTimeout } from 'node:timers';
import type { ChannelAdapter, Incoming } from '../../shared/channel.ts';
import { credential, textChunks } from './common.ts';

const base = 'https://api.dingtalk.com/v1.0';
const topic = '/v1.0/im/bot/messages/get';
interface RobotFrame {
  msgId: string;
  msgtype: string;
  text?: { content?: string };
  conversationId: string;
  conversationType: string;
  conversationTitle?: string;
  senderId?: string;
  senderStaffId?: string;
  senderNick?: string;
  robotCode?: string;
  chatbotUserId?: string;
  isInAtList?: boolean;
  atUsers?: { dingtalkId?: string }[];
  sessionWebhook?: string;
  sessionWebhookExpiredTime?: number;
}
interface StreamFrame {
  type: string;
  headers: { topic: string; messageId: string };
  data: string;
}
interface Socket extends EventTarget {
  send(data: string): void;
  close(): void;
}

// Stream callbacks carry a scoped session credential in this URL. Other reply
// targets use the authenticated robot REST API on its fixed origin.
function sessionWebhook(data: Incoming['replyData']): string | undefined {
  if (!data?.webhook || !(Number(data.expires) > Date.now() + 1000)) return;
  const url = URL.parse(data.webhook);
  if (
    url?.origin === 'https://oapi.dingtalk.com' &&
    url.pathname === '/robot/sendBySession' &&
    !url.username &&
    !url.password &&
    url.searchParams.get('session')
  )
    return url.href;
}

function normalize(frame: RobotFrame, clientId: string): Incoming | null {
  const senderId = frame.senderStaffId || frame.senderId;
  if (
    !frame.msgId ||
    !frame.conversationId ||
    !senderId ||
    frame.msgtype !== 'text' ||
    !['1', '2'].includes(frame.conversationType) ||
    (frame.chatbotUserId && frame.senderId === frame.chatbotUserId)
  )
    return null;
  const text = frame.text?.content?.trim();
  const group = frame.conversationType === '2';
  const mentioned =
    frame.isInAtList === true ||
    !!frame.atUsers?.some(
      (user) =>
        !!user.dingtalkId && (user.dingtalkId === frame.chatbotUserId || user.dingtalkId === clientId),
    );
  if (!text || (group && !mentioned)) return null;
  return {
    id: frame.msgId,
    chatId: frame.conversationId,
    senderId,
    kind: group ? 'group' : 'dm',
    mentioned,
    text,
    chatName: group ? frame.conversationTitle : frame.senderNick,
    replyData: {
      robotCode: frame.robotCode || clientId,
      staffId: frame.senderStaffId || '',
      webhook: frame.sessionWebhook || '',
      expires: String(frame.sessionWebhookExpiredTime ?? 0),
    },
  };
}

export function dingtalkAdapter(
  fetcher: typeof fetch = fetch,
  openSocket: (url: string) => Socket = (url) => new WebSocket(url),
): ChannelAdapter {
  return {
    create(credentials, receive, status) {
      const clientId = credential(credentials, 'clientId');
      const clientSecret = credential(credentials, 'clientSecret');
      const abort = new AbortController();
      let socket: Socket | undefined;
      let retry: ReturnType<typeof setTimeout> | undefined;
      let backoff = 1000;
      let access: { token: string; expiry: number } | undefined;

      async function request<T>(url: string, data: object, token?: string): Promise<T> {
        const response = await fetcher(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(token ? { 'x-acs-dingtalk-access-token': token } : {}),
          },
          body: JSON.stringify(data),
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
          redirect: 'error',
        });
        if (!response.ok) throw new Error('钉钉 API 请求失败');
        return (await response.json()) as T;
      }
      function reconnect() {
        if (abort.signal.aborted || retry) return;
        status('connecting');
        retry = setTimeout(() => {
          retry = undefined;
          void connect().catch(() => {
            if (!abort.signal.aborted) {
              status('error');
              reconnect();
            }
          });
        }, backoff);
        backoff = Math.min(backoff * 2, 30000);
      }
      async function handle(ws: Socket, frame: StreamFrame) {
        if (socket !== ws || abort.signal.aborted) return;
        if (frame.type === 'SYSTEM') {
          if (frame.headers.topic === 'ping')
            ws.send(
              JSON.stringify({ code: 200, headers: frame.headers, message: 'OK', data: frame.data }),
            );
          if (frame.headers.topic === 'disconnect') ws.close();
          return;
        }
        if (frame.type !== 'CALLBACK' || frame.headers.topic !== topic) return;
        const incoming = normalize(JSON.parse(frame.data) as RobotFrame, clientId);
        if (incoming) await receive(incoming);
        if (socket === ws && !abort.signal.aborted)
          ws.send(
            JSON.stringify({
              code: 200,
              headers: { messageId: frame.headers.messageId, contentType: 'application/json' },
              message: 'OK',
              data: JSON.stringify({ response: { status: 'success', message: 'OK' } }),
            }),
          );
      }
      async function connect() {
        const gateway = await request<{ endpoint: string; ticket: string }>(
          base + '/gateway/connections/open',
          { clientId, clientSecret, ua: 'paseo-channel', subscriptions: [{ type: 'CALLBACK', topic }] },
        );
        if (abort.signal.aborted) return;
        const url = new URL(gateway.endpoint);
        if (url.protocol !== 'wss:' || !gateway.ticket) throw new Error('钉钉 Stream 网关无效');
        url.searchParams.set('ticket', gateway.ticket);
        const ws = openSocket(url.href);
        socket = ws;
        ws.addEventListener('open', () => {
          if (!abort.signal.aborted) {
            backoff = 1000;
            status('online');
          }
        });
        ws.addEventListener('close', () => {
          if (socket === ws) {
            socket = undefined;
            reconnect();
          }
        });
        ws.addEventListener('error', () => {
          if (!abort.signal.aborted) status('error');
        });
        ws.addEventListener('message', (event) => {
          if (!(event instanceof MessageEvent) || typeof event.data !== 'string') return;
          try {
            void handle(ws, JSON.parse(event.data)).catch(() => {
              if (!abort.signal.aborted) status('error');
            });
          } catch {
            if (!abort.signal.aborted) status('error');
          }
        });
      }
      async function robotToken() {
        if (access && access.expiry > Date.now()) return access.token;
        const data = await request<{ accessToken: string; expireIn: number }>(
          base + '/oauth2/accessToken',
          {
            appKey: clientId,
            appSecret: clientSecret,
          },
        );
        if (!data.accessToken) throw new Error('钉钉未返回访问令牌');
        access = { token: data.accessToken, expiry: Date.now() + (data.expireIn - 60) * 1000 };
        return access.token;
      }
      async function send(message: Incoming, chunk: string) {
        const target = message.replyData;
        const webhook = sessionWebhook(target);
        if (webhook) {
          const res = await request<{ errcode: number }>(
            webhook,
            { msgtype: 'text', text: { content: chunk } },
            await robotToken(),
          );
          if (res.errcode !== 0) throw new Error('钉钉拒绝回复');
          return;
        }
        const group = message.kind === 'group';
        if (group ? !message.chatId : !target?.staffId) throw new Error('缺少钉钉会话回复目标');
        const path = group ? '/robot/groupMessages/send' : '/robot/oToMessages/batchSend';
        const result = await request<{ processQueryKey?: string }>(
          base + path,
          {
            robotCode: target?.robotCode || clientId,
            msgKey: 'sampleText',
            msgParam: JSON.stringify({ content: chunk }),
            ...(group ? { openConversationId: message.chatId } : { userIds: [target!.staffId] }),
          },
          await robotToken(),
        );
        if (!result.processQueryKey) throw new Error('钉钉未确认发送');
      }
      return {
        async start() {
          status('connecting');
          try {
            await connect();
          } catch {
            if (!abort.signal.aborted) {
              status('error');
              throw new Error('钉钉 Stream 连接失败，请检查凭据和应用设置');
            }
          }
        },
        async stop() {
          abort.abort();
          clearTimeout(retry);
          socket?.close();
        },
        async reply(message, text, delivery) {
          try {
            for (const chunk of textChunks(text, 1400, delivery)) await send(message, chunk.text);
          } catch {
            throw new Error('钉钉回复失败，请检查机器人消息权限和会话状态');
          }
        },
      };
    },
  };
}

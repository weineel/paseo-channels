import { clearTimeout, setTimeout } from 'node:timers';
import type { ChannelAdapter, Incoming, MessageAttachment, ProgressView } from '../../shared/channel.ts';
import { fetchAttachment } from './attachment-download.ts';
import { ActionError } from '../errors.ts';
import { downloadAvatar, trustedMediaUrl } from './avatar.ts';
import { credential, diagnosticCodes, digest, textChunks } from './common.ts';

const base = 'https://api.dingtalk.com/v1.0';
const topic = '/v1.0/im/bot/messages/get';
interface RobotFrame {
  msgId: string;
  msgtype: string;
  text?: { content?: string };
  content?: {
    downloadCode?: string;
    fileName?: string;
    richText?: { text?: string; type?: string; downloadCode?: string }[];
  };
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
interface CardDelivery {
  success?: boolean;
  result?: { outTrackId?: string; deliverResults?: { success?: boolean }[] };
}
interface Socket extends EventTarget {
  send(data: string): void;
  close(): void;
}

function cardData(view: ProgressView) {
  return { cardParamMap: { title: view.title, details: view.details, answer: view.answer ?? '' } };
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
    !['1', '2'].includes(frame.conversationType) ||
    (frame.chatbotUserId && frame.senderId === frame.chatbotUserId)
  )
    return null;
  const group = frame.conversationType === '2';
  const mentioned =
    frame.isInAtList === true ||
    !!frame.atUsers?.some(
      (user) =>
        !!user.dingtalkId && (user.dingtalkId === frame.chatbotUserId || user.dingtalkId === clientId),
    );
  if (group && !mentioned) return null;
  const attachments: MessageAttachment[] = [];
  const content = frame.content;
  let text = '';
  if (frame.msgtype === 'text') text = frame.text?.content?.trim() ?? '';
  if (frame.msgtype === 'picture' || frame.msgtype === 'file') {
    attachments.push({ type: frame.msgtype === 'picture' ? 'image' : 'file',
      key: content?.downloadCode ?? '', name: content?.fileName });
  }
  if (frame.msgtype === 'richText' && Array.isArray(content?.richText)) {
    let hasText = false;
    for (const part of content.richText) {
      if (part.type === 'picture' || part.downloadCode) {
        const key = part.downloadCode ?? '';
        const index = attachments.findIndex(file => file.key === key);
        const number = index < 0 ? attachments.push({ type: 'image', key }) : index + 1;
        text += '[图片' + number + ']';
      } else if (typeof part.text === 'string') {
        if (part.text.trim()) hasText = true;
        text += part.text;
      }
    }
    text = hasText ? text.trim() : '';
  }
  if (!text && !attachments.length) return null;
  return {
    id: frame.msgId,
    chatId: frame.conversationId,
    senderId,
    kind: group ? 'group' : 'dm',
    mentioned,
    text,
    ...(attachments.length && { attachments }),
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

      async function request<T>(
        url: string,
        data: object,
        token?: string,
        method: 'POST' | 'PUT' = 'POST',
      ): Promise<T> {
        const response = await fetcher(url, {
          method,
          headers: {
            'content-type': 'application/json',
            ...(token ? { 'x-acs-dingtalk-access-token': token } : {}),
          },
          body: JSON.stringify(data),
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
          redirect: 'error',
        });
        if (!response.ok) throw Object.assign(new Error('钉钉 API 请求失败'), { status: response.status });
        return (await response.json()) as T;
      }
      function reconnect() {
        if (abort.signal.aborted || retry) return;
        status('connecting');
        retry = setTimeout(() => {
          retry = undefined;
          void connect().catch((error) => {
            if (!abort.signal.aborted) {
              status('error', { stage: 'socket', codes: diagnosticCodes(error) });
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
        ws.addEventListener('error', (event) => {
          if (!abort.signal.aborted) status('error', { stage: 'socket', codes: diagnosticCodes(event) });
        });
        ws.addEventListener('message', (event) => {
          if (!(event instanceof MessageEvent) || typeof event.data !== 'string') return;
          try {
            void handle(ws, JSON.parse(event.data)).catch(() => {
              if (!abort.signal.aborted) status('error', { stage: 'messages', codes: [] });
            });
          } catch {
            if (!abort.signal.aborted) status('error', { stage: 'messages', codes: [] });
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
          } catch (error) {
            if (!abort.signal.aborted) {
              status('error', { stage: 'socket', codes: diagnosticCodes(error) });
              throw new Error('钉钉 Stream 连接失败，请检查凭据和应用设置');
            }
          }
        },
        async stop() {
          abort.abort();
          clearTimeout(retry);
          socket?.close();
        },
        async downloadAttachment(_id, file) {
          if (!file.key) throw new ActionError('缺少钉钉附件下载码，请重新发送。');
          const { downloadUrl } = await request<{ downloadUrl: string }>(
            base + '/robot/messageFiles/download', { robotCode: clientId, downloadCode: file.key }, await robotToken(),
          );
          const url = trustedMediaUrl(downloadUrl, ['.dingtalk.com', '.alicdn.com']);
          return fetchAttachment(fetcher, url, file, abort.signal);
        },
        async avatar(group) {
          if (!group?.chatId || abort.signal.aborted) return;
          const result = await request<{ chatbotInstanceVOList?: { robotCode: string; downloadIconURL?: string | null }[] }>(
            base + '/robot/getBotListInGroup', { openConversationId: group.chatId }, await robotToken(),
          );
          const robotCode = group.robotCode || clientId;
          const ownBot = result?.chatbotInstanceVOList?.find((bot) => bot.robotCode === robotCode);
          const avatar = ownBot?.downloadIconURL;
          if (avatar === null || avatar === '') return null;
          const url = trustedMediaUrl(avatar, ['static.dingtalk.com', 'down.dingtalk.com', 'img.alicdn.com']);
          if (url) return downloadAvatar(fetcher, url, abort.signal);
        },
        async startProgress(message, view, cardTemplateId) {
          if (!cardTemplateId?.trim()) return;
          const group = message.kind === 'group';
          const recipient = group ? message.chatId : message.replyData?.staffId;
          if (!recipient) return;
          const outTrackId = 'paseo-' + digest(JSON.stringify([clientId, message.chatId, message.id]));
          const destination = group
            ? { imGroupOpenDeliverModel: { robotCode: message.replyData?.robotCode || clientId } }
            : { imRobotOpenDeliverModel: { spaceType: 'IM_ROBOT' } };
          const response = await request<CardDelivery>(
            base + '/card/instances/createAndDeliver',
            {
              cardTemplateId: cardTemplateId.trim(),
              outTrackId,
              cardData: cardData(view),
              callbackType: 'STREAM',
              imGroupOpenSpaceModel: { supportForward: false },
              imRobotOpenSpaceModel: { supportForward: false },
              openSpaceId: `dtv1.card//${group ? 'IM_GROUP' : 'IM_ROBOT'}.${recipient}`,
              ...destination,
            },
            await robotToken(),
          );
          if (
            response.success !== true ||
            response.result?.outTrackId !== outTrackId ||
            !response.result.deliverResults?.some((delivery) => delivery.success === true)
          ) {
            throw new Error('钉钉未确认进度卡片送达');
          }
          return { messageId: outTrackId, parentId: message.id, chatId: message.chatId };
        },
        async updateProgress(message, receipt, view) {
          if (receipt.chatId !== message.chatId || receipt.parentId !== message.id) return false;
          try {
            const updated = await request<{ success: boolean; result: boolean }>(
              base + '/card/instances',
              {
                outTrackId: receipt.messageId,
                cardData: cardData(view),
                cardUpdateOptions: { updateCardDataByKey: true },
              },
              await robotToken(),
              'PUT',
            );
            return updated.success === true && updated.result === true;
          } catch (error) {
            if ((error as { status?: number }).status === 413) return false;
            throw error;
          }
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

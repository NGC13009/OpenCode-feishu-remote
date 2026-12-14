import { appendFileSync, readFileSync } from "node:fs"
import * as Lark from "@larksuiteoapi/node-sdk"

const credentials = JSON.parse(readFileSync(".temp/feishu-credentials.json", "utf8")) as {
  appId: string
  appSecret: string
  receiverId: string
  receiverType: string
}

const logPath = ".temp/probe-listen.log"

function log(value: unknown): void {
  const line = JSON.stringify({ at: new Date().toISOString(), value })
  appendFileSync(logPath, line + "\n")
  console.log(line)
}

const client = new Lark.Client({
  appId: credentials.appId,
  appSecret: credentials.appSecret,
})

const cards = new Map<string, object>()

function buildCard(title: string, body: string, color: string, messageId?: string) {
  return {
    schema: "2.0",
    config: { update_multi: true, width_mode: "fill" },
    header: { template: color, title: { tag: "plain_text", content: title } },
    body: {
      elements: [
        { tag: "markdown", content: body },
        {
          tag: "button",
          name: "probe_button",
          text: { tag: "plain_text", content: "点我测试回调" },
          type: "primary",
          behaviors: [
            {
              type: "callback",
              value: { action: "probe.ping", messageId: messageId ?? null },
            },
          ],
        },
      ],
    },
  }
}

const eventDispatcher = new Lark.EventDispatcher({}).register({
  "im.message.receive_v1": async (data: any) => {
    log({ kind: "message", data })
    const message = data?.message
    if (!message?.chat_id) return
    const content = message.content ? JSON.parse(message.content) : {}
    const text = content.text ?? "(非文本消息)"
    await client.im.v1.message.create({
      params: { receive_id_type: "chat_id" },
      data: {
        receive_id: message.chat_id,
        msg_type: "text",
        content: JSON.stringify({ text: "收到：" + text }),
      },
    })
  },
  "card.action.trigger": async (data: any) => {
    log({ kind: "card", data })
    const messageId: string | undefined = data?.context?.open_message_id
    if (messageId) {
      try {
        await client.im.v1.message.patch({
          path: { message_id: messageId },
          data: {
            content: JSON.stringify(
              buildCard("🟢 回调已收到", "卡片已被按钮点击更新。\n\n操作者：" + (data?.operator?.open_id ?? "?"), "green", messageId),
            ),
          },
        })
        log({ kind: "card.patched", messageId })
      } catch (error) {
        log({ kind: "card.patch.failed", messageId, error: String(error) })
      }
    }
    return { toast: { type: "success", content: "回调已处理" } }
  },
} as any)

const wsClient = new Lark.WSClient({
  appId: credentials.appId,
  appSecret: credentials.appSecret,
  loggerLevel: Lark.LoggerLevel.info,
})

log({ kind: "starting", note: "探针会占用本应用的长连接并自动回复“收到：…”，联调结束请停止本进程。" })
await wsClient.start({ eventDispatcher } as any)
log({ kind: "ready" })

// 保持进程存活，等待飞书推送。
setInterval(() => {}, 60_000)

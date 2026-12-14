import { readFileSync } from "node:fs"
import * as Lark from "@larksuiteoapi/node-sdk"

const credentials = JSON.parse(readFileSync(".temp/feishu-credentials.json", "utf8")) as {
  appId: string
  appSecret: string
  receiverId: string
  receiverType: string
}

const client = new Lark.Client({
  appId: credentials.appId,
  appSecret: credentials.appSecret,
  loggerLevel: Lark.LoggerLevel.debug,
})

const card = {
  schema: "2.0",
  config: { update_multi: true, width_mode: "fill" },
  header: {
    template: "blue",
    title: { tag: "plain_text", content: "🔵 opencode-feishu-remote 探针" },
  },
  body: {
    elements: [
      {
        tag: "markdown",
        content: "这是探针卡片。\n\n- 时间：**" + new Date().toISOString() + "**\n- 应用：`" + credentials.appId + "`",
      },
      {
        tag: "collapsible_panel",
        expanded: true,
        header: { title: { tag: "plain_text", content: "折叠面板测试" } },
        elements: [{ tag: "markdown", content: "面板内容，收起后应只剩标题。" }],
      },
      {
        tag: "button",
        name: "probe_button",
        text: { tag: "plain_text", content: "点我测试回调" },
        type: "primary",
        behaviors: [{ type: "callback", value: { action: "probe.ping", token: "hello" } }],
      },
    ],
  },
}

try {
  const response = await client.im.v1.message.create({
    params: { receive_id_type: credentials.receiverType as "open_id" },
    data: {
      receive_id: credentials.receiverId,
      msg_type: "interactive",
      content: JSON.stringify(card),
    },
  })
  console.log(JSON.stringify(response, null, 2))
} catch (error) {
  const value = error as {
    message?: string
    response?: { status?: number; data?: unknown }
  }
  console.error("message:", value.message)
  console.error("status:", value.response?.status)
  console.error("body:", JSON.stringify(value.response?.data, null, 2))
  process.exitCode = 1
}

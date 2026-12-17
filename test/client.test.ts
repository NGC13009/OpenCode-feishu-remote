import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { FeishuClient, fileSize, isImagePath, toIncomingCardAction, toIncomingMessage } from "../src/feishu/client"

const root = resolve(".temp", `client-test-${crypto.randomUUID()}`)

mkdirSync(root, { recursive: true })
writeFileSync(join(root, "data.bin"), Buffer.alloc(7))

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

function event(message: Record<string, unknown>, senderId: Record<string, string> = {}) {
  return { message, sender: { sender_id: senderId } }
}

describe("飞书消息解析", () => {
  test("文本消息提取正文、会话与发送者标识", () => {
    const message = toIncomingMessage(
      event(
        {
          message_id: "om_1",
          chat_id: "oc_1",
          chat_type: "p2p",
          message_type: "text",
          content: JSON.stringify({ text: "你好" }),
          create_time: "1700000000000",
        },
        { open_id: "ou_1", user_id: "u_1", union_id: "on_1" },
      ),
    )

    expect(message).toEqual({
      messageID: "om_1",
      chatID: "oc_1",
      chatType: "p2p",
      messageType: "text",
      text: "你好",
      attachments: [],
      senderOpenID: "ou_1",
      senderUserID: "u_1",
      senderUnionID: "on_1",
      createTime: 1_700_000_000_000,
    })
  })

  test("富文本消息在附件原位留下标记", () => {
    const message = toIncomingMessage(
      event({
        message_id: "om_2",
        chat_id: "oc_1",
        message_type: "post",
        content: JSON.stringify({
          title: " 标题 ",
          content: [
            [{ tag: "text", text: "第一段" }, { tag: "a", href: "https://example.com" }],
            [{ tag: "img", image_key: "img_1" }, { tag: "text", text: "结尾" }],
          ],
        }),
      }),
    )

    expect(message?.text).toBe("标题\n第一段https://example.com\n[图片]结尾")
    expect(message?.attachments).toEqual([{ kind: "image", key: "img_1" }])
  })

  test("富文本里的文件与视频按文件资源收集，同一资源只计一次", () => {
    const message = toIncomingMessage(
      event({
        message_id: "om_6",
        chat_id: "oc_1",
        message_type: "post",
        content: JSON.stringify({
          content: [
            [{ tag: "file", file_key: "file_1", file_name: "报告.pdf" }],
            [{ tag: "media", file_key: "file_2", image_key: "img_cover" }],
            [{ tag: "img", image_key: "img_1" }, { tag: "img", image_key: "img_1" }],
          ],
        }),
      }),
    )

    expect(message?.attachments).toEqual([
      { kind: "file", key: "file_1", name: "报告.pdf" },
      { kind: "file", key: "file_2", name: undefined },
      { kind: "image", key: "img_1" },
    ])
    expect(message?.text).toBe("[附件]\n[附件]\n[图片][图片]")
  })

  test("图片与文件消息提取资源键", () => {
    const image = toIncomingMessage(
      event({
        message_id: "om_3",
        chat_id: "oc_1",
        message_type: "image",
        content: JSON.stringify({ image_key: "img_1" }),
      }),
    )
    const file = toIncomingMessage(
      event({
        message_id: "om_4",
        chat_id: "oc_1",
        message_type: "file",
        content: JSON.stringify({ file_key: "file_1", file_name: "报告.pdf" }),
      }),
    )

    expect(image?.attachments).toEqual([{ kind: "image", key: "img_1", name: undefined }])
    expect(file?.attachments).toEqual([{ kind: "file", key: "file_1", name: "报告.pdf" }])
  })

  test("缺少消息或会话标识时忽略", () => {
    expect(toIncomingMessage(event({ chat_id: "oc_1" }))).toBeUndefined()
    expect(toIncomingMessage(event({ message_id: "om_1" }))).toBeUndefined()
  })

  test("卡片回调提取事件头时间并归一为毫秒", () => {
    const base = {
      context: { open_message_id: "om_card", open_chat_id: "oc_1" },
      operator: { open_id: "ou_1" },
      action: { tag: "button", value: { a: "help" } },
    }
    expect(toIncomingCardAction({ ...base, create_time: "1700000000000" })).toEqual({
      messageID: "om_card",
      chatID: "oc_1",
      operatorOpenID: "ou_1",
      operatorUserID: undefined,
      tag: "button",
      name: undefined,
      option: undefined,
      value: { a: "help" },
      createTime: 1_700_000_000_000,
    })
    expect(toIncomingCardAction({ ...base, create_time: "1700000000000000" }).createTime).toBe(1_700_000_000_000)
    expect(toIncomingCardAction(base).createTime).toBeUndefined()
  })

  test("正文不是合法 JSON 时按空文本处理", () => {
    const message = toIncomingMessage(
      event({
        message_id: "om_5",
        chat_id: "oc_1",
        message_type: "text",
        content: "{ not json",
      }),
    )
    expect(message?.text).toBe("")
  })
})

describe("连接启动准备", () => {
  test("并发 start 共享一次准备，停止后再次启动重新准备", async () => {
    const client = new FeishuClient(
      {
        appId: "invalid",
        appSecret: "secret",
        receiverId: "ou_1",
        receiverType: "open_id",
        baseUrl: "https://open.feishu.cn",
        logLevel: "error",
      },
      {
        onMessage: () => {},
        onCardAction: () => ({}),
        onState: () => {},
        onChat: () => {},
      },
    )
    const prepared: number[] = []
    const originalLog = console.log
    console.log = () => undefined
    try {
      const first = client.start(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        prepared.push(1)
      })
      const second = client.start(() => {
        prepared.push(2)
      })
      await Promise.all([first, second])
      expect(prepared).toEqual([1])

      await client.start(() => {
        prepared.push(3)
      })
      expect(prepared).toEqual([1])

      client.stop()
      await client.start(() => {
        prepared.push(4)
      })
      expect(prepared).toEqual([1, 4])
    } finally {
      console.log = originalLog
      client.stop()
    }
  })

  test("准备期间停止会取消本次启动，之后可重新启动", async () => {
    const client = new FeishuClient(
      {
        appId: "invalid",
        appSecret: "secret",
        receiverId: "ou_1",
        receiverType: "open_id",
        baseUrl: "https://open.feishu.cn",
        logLevel: "error",
      },
      {
        onMessage: () => {},
        onCardAction: () => ({}),
        onState: () => {},
        onChat: () => {},
      },
    )
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const prepared: number[] = []
    const originalLog = console.log
    console.log = () => undefined
    try {
      const first = client.start(async () => {
        prepared.push(1)
        await blocked
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      client.stop()
      await client.start(() => {
        prepared.push(2)
      })
      release()
      await first
      expect(prepared).toEqual([1, 2])
      expect(client.active).toBe(true)
    } finally {
      console.log = originalLog
      client.stop()
    }
  })
})

describe("附件判断", () => {
  test("按扩展名识别图片且不区分大小写", () => {
    expect(isImagePath("a.PNG")).toBe(true)
    expect(isImagePath("b.jpg")).toBe(true)
    expect(isImagePath("c.webp")).toBe(true)
  })

  test("普通文件不计为图片", () => {
    expect(isImagePath("report.pdf")).toBe(false)
    expect(isImagePath("README")).toBe(false)
  })

  test("报告文件字节数", () => {
    expect(fileSize(join(root, "data.bin"))).toBe(7)
  })
})

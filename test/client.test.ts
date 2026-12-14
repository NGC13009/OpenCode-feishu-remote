import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileSize, isImagePath, toIncomingMessage } from "../src/feishu/client"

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

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { FeishuClient } from "../src/feishu/client"
import { DEFAULT_CONFIG } from "../src/config"
import { resultCard } from "../src/cards/events"

const root = resolve(".temp", `client-safety-test-${crypto.randomUUID()}`)

beforeAll(() => {
  mkdirSync(root, { recursive: true })
  process.env.OPENCODE_FEISHU_REMOTE_LOG = join(root, "test.log")
  writeFileSync(join(root, "a.png"), Buffer.from("fake"))
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  delete process.env.OPENCODE_FEISHU_REMOTE_LOG
})

function makeClient() {
  const calls: { markdown: string[]; cards: Record<string, any>[]; patched: string[] } = {
    markdown: [],
    cards: [],
    patched: [],
  }
  const client = new FeishuClient(
    {
      appId: "cli_test",
      appSecret: "secret",
      receiverId: "oc_1",
      receiverType: "chat_id",
      logLevel: "error",
    } as any,
    {
      onMessage: () => {},
      onCardAction: () => ({}),
      onState: () => {},
      onChat: () => {},
    },
  )
  const lark = (client as any).client
  lark.im.v1.message.create = async (input: any) => {
    const content = JSON.parse(input.data.content)
    if (input.data.msg_type === "interactive") calls.cards.push(content)
    else calls.markdown.push(content.zh_cn?.content?.[0]?.[0]?.text ?? input.data.content)
    return { code: 0, data: { message_id: "om_1", chat_id: "oc_1" } }
  }
  lark.im.v1.message.patch = async (input: any) => {
    calls.patched.push(JSON.parse(input.data.content).body.elements[0].content)
    return { code: 0 }
  }
  return { client, lark, calls }
}

describe("飞书客户端最后一层安全清洗", () => {
  test("sendCard 与 patchCard 发送前清洗非法图片语法", async () => {
    const { client, calls } = makeClient()
    const card = resultCard({
      sessionID: "ses_1",
      sessionTitle: "画画",
      isFocus: true,
      text: "![初音](./初音未来.png)",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
    })
    await client.sendCard(card)
    expect(JSON.stringify(calls.cards[0])).not.toContain("![初音](./初音未来.png)")
    expect(JSON.stringify(calls.cards[0])).toContain("🖼️")

    await client.patchCard("om_1", {
      schema: "2.0",
      body: { elements: [{ tag: "markdown", content: "![本地](./b.png)\n![合法](img_v3_valid)" }] },
    })
    expect(calls.patched[0]).not.toContain("![本地](./b.png)")
    expect(calls.patched[0]).toContain("![合法](img_v3_valid)")
  })

  test("sendMarkdown 发送前清洗非法图片语法", async () => {
    const { client, calls } = makeClient()
    await client.sendMarkdown("正文\n\n![图](./a.png)")
    expect(calls.markdown[0]).toContain("正文")
    expect(calls.markdown[0]).not.toContain("![")
    expect(calls.markdown[0]).toContain("./a.png")
  })

  test("上传图片返回 image_key，sendImage 复用它发送图片消息", async () => {
    const { client, lark } = makeClient()
    lark.im.v1.image.create = async () => ({ image_key: "img_v3_uploaded" })
    expect(await client.uploadImage(join(root, "a.png"))).toBe("img_v3_uploaded")

    const sent: any[] = []
    lark.im.v1.message.create = async (input: any) => {
      sent.push(JSON.parse(input.data.content))
      return { code: 0, data: { message_id: "om_img" } }
    }
    await client.sendImage(join(root, "a.png"))
    expect(sent[0]).toEqual({ image_key: "img_v3_uploaded" })
  })

  test("业务错误码会保留 msg 与 ext", async () => {
    const { client, lark } = makeClient()
    lark.im.v1.message.create = async () => ({
      code: 230099,
      msg: "Failed to create card content",
      ext: "ErrCode: 200570; ErrMsg: card contains invalid image keys",
    })
    let message = ""
    try {
      await client.sendCard({ schema: "2.0", body: { elements: [] } })
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toContain("230099")
    expect(message).toContain("Failed to create card content")
    expect(message).toContain("200570")
  })
})

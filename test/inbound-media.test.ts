import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { resetConfigCache } from "../src/config"
import type { IncomingMessage } from "../src/feishu/client"
import { Hub } from "../src/hub"
import { DEFAULT_STATE, type RemoteState } from "../src/state"

const root = resolve(".temp", `inbound-media-test-${crypto.randomUUID()}`)

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
)
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
const BMP = Buffer.from([0x42, 0x4d, 0x36, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x36, 0x00])
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n", "utf8")

interface Probe {
  hub: Hub
  prompts: Record<string, any>[]
  sent: string[]
  payloads: Map<string, Buffer>
  uploadDir: string
}

beforeAll(() => {
  mkdirSync(root, { recursive: true })
  const configPath = join(root, "config.json")
  writeFileSync(configPath, JSON.stringify({ media: { uploadDir: ".temp/feishu", maxDownloadMb: 1 } }))
  process.env.OPENCODE_FEISHU_REMOTE_STATE = join(root, "state.json")
  process.env.OPENCODE_FEISHU_REMOTE_CONFIG = configPath
  process.env.OPENCODE_FEISHU_REMOTE_LOG = join(root, "test.log")
  resetConfigCache()
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  delete process.env.OPENCODE_FEISHU_REMOTE_STATE
  delete process.env.OPENCODE_FEISHU_REMOTE_CONFIG
  delete process.env.OPENCODE_FEISHU_REMOTE_LOG
  resetConfigCache()
})

/** 构造一个能走完入站消息流程的 Hub：飞书网络与 OpenCode 调用都换成本地记录。 */
function createProbe(state: Partial<RemoteState> = {}): Probe {
  // 每个探针独立工作区，避免上一个用例下载的附件影响目录断言。
  const workspace = join(root, `project-${crypto.randomUUID()}`)
  mkdirSync(workspace, { recursive: true })
  const prompts: Record<string, any>[] = []
  const sent: string[] = []
  const payloads = new Map<string, Buffer>()

  const ctx = {
    app: { version: "2.5.1" },
    location: { directory: workspace },
    event: { subscribe: async function* () {} },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({
        id: sessionID,
        title: "测试会话",
        location: { directory: workspace },
      }),
      prompt: async (input: Record<string, any>) => {
        prompts.push(input)
        return {}
      },
      update: async () => undefined,
      list: async () => ({ data: [], cursor: {} }),
    },
    command: { list: async () => ({ data: [] }) },
    permission: { reply: async () => undefined },
    rpc: { register: async () => ({ events: { emit: async () => undefined } }) },
    tool: { transform: async () => undefined },
  }

  const hub = new Hub()
  ;(hub as any).state = {
    ...DEFAULT_STATE,
    enabled: true,
    workspaces: [],
    workspaceDirectory: workspace,
    focusSessionID: "ses_1",
    receiverOpenId: "ou_me",
    ...state,
  }
  ;(hub as any).locations.register(ctx)
  ;(hub as any).client = {
    chatID: "oc_1",
    downloadResource: async (input: { fileKey: string; destination: string }) => {
      const bytes = payloads.get(input.fileKey)
      if (!bytes) throw new Error(`没有为 ${input.fileKey} 准备内容`)
      writeFileSync(input.destination, bytes)
    },
    addReaction: async () => "reaction_1",
    removeReaction: async () => undefined,
    sendText: async (text: string) => {
      sent.push(text)
      return "om_bot"
    },
  }

  return { hub, prompts, sent, payloads, uploadDir: join(workspace, ".temp", "feishu") }
}

function message(overrides: Partial<IncomingMessage> & { attachments?: IncomingMessage["attachments"] }): IncomingMessage {
  return {
    messageID: "om_in",
    chatID: "oc_1",
    chatType: "p2p",
    messageType: "text",
    text: "",
    attachments: [],
    senderOpenID: "ou_me",
    ...overrides,
  }
}

async function deliver(probe: Probe, input: IncomingMessage): Promise<void> {
  await (probe.hub as any).handleIncoming(input)
}

describe("入站图片与附件", () => {
  test("图片消息直接作为图片输入，正文只留 [IMAGE 1] 标记", async () => {
    const probe = createProbe()
    probe.payloads.set("img_1", PNG)

    await deliver(probe, message({ messageType: "image", attachments: [{ kind: "image", key: "img_1" }] }))

    expect(probe.sent).toEqual([])
    expect(probe.prompts).toHaveLength(1)
    const prompt = probe.prompts[0]!
    expect(prompt.files).toHaveLength(1)
    expect(prompt.files[0].uri).toStartWith("file://")
    expect(prompt.text).toBe("[IMAGE 1]")
    expect(prompt.text).not.toContain("image.png")
    expect(prompt.text).not.toContain("请使用读取工具")
    const files = readdirSync(probe.uploadDir)
    expect(files).toHaveLength(1)
  })

  test("富文本内嵌图片的标记落在原来的位置", async () => {
    const probe = createProbe()
    probe.payloads.set("img_post", JPEG)

    await deliver(probe, message({
      messageType: "post",
      text: "此处有个图片：[图片]后面还有字",
      attachments: [{ kind: "image", key: "img_post" }],
    }))

    const prompt = probe.prompts[0]!
    expect(prompt.files).toHaveLength(1)
    expect(prompt.text).toBe("此处有个图片：[IMAGE 1]后面还有字")
    expect(prompt.text).not.toContain("image.png")
    expect(prompt.text).not.toContain("请使用读取工具")
    expect(existsSync(probe.uploadDir)).toBe(true)
  })

  test("多张图片按出现顺序编号", async () => {
    const probe = createProbe()
    probe.payloads.set("img_a", PNG)
    probe.payloads.set("img_b", JPEG)

    await deliver(probe, message({
      messageType: "post",
      text: "对比[图片]这两张[图片]",
      attachments: [{ kind: "image", key: "img_a" }, { kind: "image", key: "img_b" }],
    }))

    const prompt = probe.prompts[0]!
    expect(prompt.files).toHaveLength(2)
    expect(prompt.text).toBe("对比[IMAGE 1]这两张[IMAGE 2]")
  })

  test("普通附件只给路径占位符，不作为图片输入", async () => {
    const probe = createProbe()
    probe.payloads.set("file_1", PDF)

    await deliver(probe, message({
      messageType: "file",
      attachments: [{ kind: "file", key: "file_1", name: "报告.pdf" }],
    }))

    const prompt = probe.prompts[0]!
    expect(prompt.files).toBeUndefined()
    expect(prompt.text).toContain("[附件]")
    expect(prompt.text).toContain("报告.pdf")
    expect(prompt.text).toContain("请使用读取工具")
  })

  test("图片与文件混合时只给文件路径", async () => {
    const probe = createProbe()
    probe.payloads.set("img_mix", PNG)
    probe.payloads.set("file_mix", PDF)

    await deliver(probe, message({
      messageType: "post",
      text: "看图和报告：[图片][附件]",
      attachments: [{ kind: "image", key: "img_mix" }, { kind: "file", key: "file_mix", name: "报告.pdf" }],
    }))

    const prompt = probe.prompts[0]!
    expect(prompt.files).toHaveLength(1)
    expect(prompt.text).toContain("看图和报告：[IMAGE 1]")
    expect(prompt.text).toContain("报告.pdf")
    expect(prompt.text).toContain("请使用读取工具")
    expect(prompt.text).not.toContain("image.png")
  })

  test("无法作为图片输入的格式退回附件提示", async () => {
    const probe = createProbe()
    probe.payloads.set("img_bmp", BMP)

    await deliver(probe, message({ messageType: "image", attachments: [{ kind: "image", key: "img_bmp" }] }))

    const prompt = probe.prompts[0]!
    expect(prompt.files).toBeUndefined()
    expect(prompt.text).toContain("[附件]")
    expect(prompt.text).toContain("请使用读取工具")
  })

  test("超过上限的附件被删除并明确提示", async () => {
    const probe = createProbe()
    probe.payloads.set("file_big", Buffer.alloc(2 * 1024 * 1024))

    await deliver(probe, message({ messageType: "file", attachments: [{ kind: "file", key: "file_big", name: "大文件.zip" }] }))

    expect(probe.prompts).toHaveLength(0)
    expect(probe.sent.join("\n")).toContain("附件处理失败")
    expect(probe.sent.join("\n")).toContain("大文件.zip")
    if (existsSync(probe.uploadDir)) expect(readdirSync(probe.uploadDir)).toHaveLength(0)
  })
})

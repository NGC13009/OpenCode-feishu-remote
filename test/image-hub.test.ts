import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { resetConfigCache } from "../src/config"
import { DEFAULT_STATE, type RemoteState } from "../src/state"
import { Hub } from "../src/hub"
import { Sender } from "../src/feishu/sender"
import { resultCard } from "../src/cards/events"
import { DEFAULT_CONFIG } from "../src/config"
import { createFakeLocation } from "./support/fake-context"

const root = resolve(".temp", `image-hub-test-${crypto.randomUUID()}`)
const workspace = join(root, "workspace")
const stateFile = join(root, "state.json")
const configFile = join(root, "config.json")
const logFile = join(root, "test.log")

beforeAll(() => {
  mkdirSync(workspace, { recursive: true })
  writeFileSync(stateFile, JSON.stringify({ schemaVersion: 1, enabled: false, workspaces: [], updatedAt: 0 }))
  writeFileSync(configFile, "{}")
  process.env.OPENCODE_FEISHU_REMOTE_STATE = stateFile
  process.env.OPENCODE_FEISHU_REMOTE_CONFIG = configFile
  process.env.OPENCODE_FEISHU_REMOTE_LOG = logFile
  process.env.OPENCODE_FEISHU_REMOTE_MODEL_STATE = join(root, "model.json")
  resetConfigCache()
  writeFileSync(join(workspace, "初音未来.png"), Buffer.from("fake-png"))
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  delete process.env.OPENCODE_FEISHU_REMOTE_STATE
  delete process.env.OPENCODE_FEISHU_REMOTE_CONFIG
  delete process.env.OPENCODE_FEISHU_REMOTE_LOG
  delete process.env.OPENCODE_FEISHU_REMOTE_MODEL_STATE
  resetConfigCache()
})

function sleep(ms = 10): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function fakeClient() {
  const sentCards: Record<string, any>[] = []
  const sentTexts: string[] = []
  const sentMarkdowns: string[] = []
  const patches: { id: string; card: Record<string, any> }[] = []
  const uploads: string[] = []
  const client: Record<string, any> = {
    sendCard: async (card: Record<string, any>) => {
      sentCards.push(card)
      return `om_card_${sentCards.length}`
    },
    patchCard: async (id: string, card: Record<string, any>) => {
      patches.push({ id, card })
    },
    sendText: async (text: string) => {
      sentTexts.push(text)
      return `om_text_${sentTexts.length}`
    },
    sendMarkdown: async (text: string) => {
      sentMarkdowns.push(text)
      return `om_md_${sentMarkdowns.length}`
    },
    uploadImage: async (path: string) => {
      uploads.push(path)
      return `img_v3_test_${uploads.length}`
    },
    addReaction: async () => "reaction",
    removeReaction: async () => undefined,
    removeReactionByID: async () => undefined,
    sendImage: async () => "om_image",
    sendFile: async () => "om_file",
    start: async () => undefined,
    stop: () => undefined,
    downloadResource: async () => undefined,
    resolveOpenIdByEmail: async () => undefined,
  }
  return { client, sentCards, sentTexts, sentMarkdowns, patches, uploads }
}

function makeHub(input: {
  text?: string
  directory?: string
  state?: Partial<RemoteState>
  failGet?: boolean
  withSession?: boolean
}) {
  const directory = input.directory ?? workspace
  const sessions = new Map<string, any>([
    ["ses_1", { id: "ses_1", title: "画画会话", location: { directory }, parentID: null }],
  ])
  const counter = { value: 0 }
  const location = createFakeLocation(directory, sessions as any, counter)
  const assistantText = input.text ?? "画好了"
  location.ctx.session.context = async () => [
    { type: "user", text: "画一张初音未来" },
    { type: "assistant", content: [{ type: "text", text: assistantText }] },
  ]
  if (input.failGet) {
    location.ctx.session.get = async () => {
      throw new Error("会话读取超时")
    }
  }
  if (input.withSession === false) sessions.clear()
  const hub = new Hub()
  ;(hub as any).state = { ...DEFAULT_STATE, focusSessionID: "ses_1", workspaceDirectory: directory, workspaces: [], ...input.state }
  ;(hub as any).locations.register(location.ctx)
  const fake = fakeClient()
  ;(hub as any).client = fake.client
  ;(hub as any).options = {}
  ;(hub as any).sender = new Sender(0)
  ;(hub as any).alertSender = new Sender(0)
  return { hub, location, fake, directory }
}

function allElements(card: Record<string, unknown>): Record<string, any>[] {
  const out: Record<string, any>[] = []
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    if (typeof value !== "object" || value === null) return
    const record = value as Record<string, any>
    if (typeof record.tag === "string") out.push(record)
    for (const child of Object.values(record)) walk(child)
  }
  walk((card.body as any)?.elements)
  return out
}

function findResendButton(card: Record<string, unknown>): Record<string, any> | undefined {
  return allElements(card).find((item) =>
    item.tag === "button" && Array.isArray(item.behaviors) && item.behaviors.some((b: any) => b?.value?.a === "ri"),
  )
}

describe("结果卡与历史卡自动内嵌图片", () => {
  test("结果卡把工作区本地图片上传并内嵌为 image_key", async () => {
    const text = "画好了，保存在 [初音未来.png](./初音未来.png)。\n\n![初音未来](./初音未来.png)"
    const { hub, fake } = makeHub({ text })
    await (hub as any).onExecutionEnd("ses_1", "done")
    expect(fake.uploads).toEqual([join(workspace, "初音未来.png")])
    const json = JSON.stringify(fake.sentCards[0])
    expect(json).toContain("img_v3_test_1")
    expect(json).not.toContain("![初音未来](./初音未来.png)")
    expect(json).not.toContain("部分图片未能显示")
    expect(findResendButton(fake.sentCards[0]!)).toBeUndefined()
  })

  test("无法内嵌的图片保留占位符、缺失说明和快捷回复按钮", async () => {
    const text = "正文\n\n![缺失](./missing.png)"
    const { hub, fake } = makeHub({ text })
    await (hub as any).onExecutionEnd("ses_1", "done")
    expect(fake.uploads).toHaveLength(0)
    const json = JSON.stringify(fake.sentCards[0])
    expect(json).toContain("🖼️")
    expect(json).toContain("./missing.png")
    expect(json).toContain("部分图片未能显示在飞书中")
    expect(findResendButton(fake.sentCards[0]!)).toBeDefined()
  })

  test("历史卡会内嵌本地图片并处理缺失图片", async () => {
    const { hub, fake } = makeHub({
      text: "第一段",
    })
    ;(hub as any).locations.primary().session.context = async () => [
      { type: "user", text: "问题" },
      {
        type: "assistant",
        content: [{ type: "text", text: "![初音](./初音未来.png)\n\n![缺失](./missing.png)" }],
      },
    ]
    await hub.sendHistory()
    expect(fake.uploads).toEqual([join(workspace, "初音未来.png")])
    const json = JSON.stringify(fake.sentCards.at(-1))
    expect(json).toContain("img_v3_test_1")
    expect(json).toContain("部分图片未能显示在飞书中")
    expect(json).toContain("./missing.png")
    expect(findResendButton(fake.sentCards.at(-1)!)).toBeDefined()
  })

  test("权限卡附带的 AI 正文图片也会处理", async () => {
    const { hub, fake } = makeHub({ text: "前文\n\n![图](./初音未来.png)" })
    ;(hub as any).progress.set("ses_1", {
      card: {
        undeliveredText: () => ({ text: "前文\n\n![图](./初音未来.png)", end: 20 }),
        markTextDelivered: () => false,
      },
      ready: true,
      suppressed: false,
      lastSending: 0,
      sending: false,
      sendUUID: "u",
    })
    const context = await (hub as any).deliverAssistantContext({
      sessionID: "ses_1",
      sessionTitle: "画画会话",
      isFocus: true,
      config: DEFAULT_CONFIG,
      directory: workspace,
    })
    expect(fake.uploads).toEqual([join(workspace, "初音未来.png")])
    expect(context.text).toContain("img_v3_test_1")
    expect(context.omittedImages).toEqual([])
  })

  test("权限卡附带的 AI 正文含缺失图片时返回缺失清单供卡片展示", async () => {
    const { hub } = makeHub({})
    ;(hub as any).progress.set("ses_1", {
      card: {
        undeliveredText: () => ({ text: "前文\n\n![图](./missing.png)", end: 14 }),
        markTextDelivered: () => false,
      },
      ready: true,
      suppressed: false,
      lastSending: 0,
      sending: false,
      sendUUID: "u",
    })
    const context = await (hub as any).deliverAssistantContext({
      sessionID: "ses_1",
      sessionTitle: "画画会话",
      isFocus: true,
      config: DEFAULT_CONFIG,
      directory: workspace,
    })
    expect(context.omittedImages?.[0]?.path).toBe("./missing.png")
    expect(context.text).toContain("🖼️")
  })
})

describe("卡片发送失败兜底", () => {
  test("卡片发送失败后降级为清洗过的富文本并保留失败原因", async () => {
    const { hub, fake } = makeHub({})
    const original = fake.client.sendCard
    fake.client.sendCard = async () => {
      const error = Object.assign(new Error("Request failed with status code 400"), {
        response: {
          data: {
            code: 230099,
            msg: "Failed to create card content",
            ext: "ErrCode: 200570; ErrMsg: card contains invalid image keys",
          },
        },
      })
      throw error
    }
    const card = resultCard({
      sessionID: "ses_1",
      sessionTitle: "画画会话",
      isFocus: true,
      text: "正文里还有 ![本地](./a.png)",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
    })
    const id = await hub.sendCard(card)
    expect(id).toBe("om_md_1")
    expect(fake.sentMarkdowns).toHaveLength(1)
    const fallback = fake.sentMarkdowns[0]!
    expect(fallback).toContain("正文里还有")
    expect(fallback).not.toContain("![本地](./a.png)")
    expect(fallback).toContain("卡片包含无效内容，未完全解析")
    expect(fallback).toContain("显示的内容为降级发送的文本，可能存在缺失")
    expect(fallback).toContain("如确实是 bug 可反映 issue")
    expect(fallback).toContain("200570")
    expect(fallback).toContain("./a.png")
    fake.client.sendCard = original
  })

  test("降级富文本也失败时再尝试纯文本错误提示", async () => {
    const { hub, fake } = makeHub({})
    fake.client.sendCard = async () => {
      throw new Error("卡片接口错误")
    }
    fake.client.sendMarkdown = async () => {
      throw new Error("富文本接口错误")
    }
    const id = await hub.sendCard(resultCard({
      sessionID: "ses_1",
      sessionTitle: "会话",
      isFocus: true,
      text: "正文",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
    }))
    expect(id).toBe("om_text_1")
    expect(fake.sentTexts[0]).toContain("飞书消息发送失败")
    expect(fake.sentTexts[0]).toContain("卡片接口错误")
  })

  test("图片 key 失效时清缓存、去图重试一次并成功", async () => {
    const { hub, fake } = makeHub({})
    let calls = 0
    const received: Record<string, any>[] = []
    fake.client.sendCard = async (card: Record<string, any>) => {
      calls += 1
      received.push(card)
      if (calls === 1) throw new Error("code 230099；Failed to create card content（ErrCode: 200570；card contains invalid image keys）")
      return "om_retry"
    }
    const card = resultCard({
      sessionID: "ses_1",
      sessionTitle: "会话",
      isFocus: true,
      text: "![图](img_v3_stale_key)",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
    })
    const id = await hub.sendCard(card)
    expect(id).toBe("om_retry")
    expect(calls).toBe(2)
    expect(JSON.stringify(received[0])).toContain("![图](img_v3_stale_key)")
    expect(JSON.stringify(received[1])).not.toContain("![")
    expect(JSON.stringify(received[1])).toContain("img_v3_stale_key")
    expect(fake.sentMarkdowns).toHaveLength(0)
  })

  test("updateCard 补丁因图片 key 失效被拒时去图重试原卡片", async () => {
    const { hub, fake } = makeHub({})
    const cards: Record<string, any>[] = []
    fake.client.patchCard = async (id: string, card: Record<string, any>) => {
      cards.push(card)
      if (cards.length === 1) {
        throw new Error("code 230099；Failed to create card content（ErrCode: 200570；card contains invalid image keys）")
      }
      fake.patches.push({ id, card })
    }
    const card = resultCard({
      sessionID: "ses_1",
      sessionTitle: "会话",
      isFocus: true,
      text: "![图](img_v3_stale_key)",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
    })
    const id = await hub.updateCard("om_1", card)
    expect(id).toBe("om_1")
    expect(cards).toHaveLength(2)
    expect(JSON.stringify(cards[1])).not.toContain("![")
    expect(JSON.stringify(cards[1])).toContain("img_v3_stale_key")
    expect(fake.sentCards).toHaveLength(0)
  })

  test("updateCard 补丁与新卡片都失败时降级为文本", async () => {
    const { hub, fake } = makeHub({})
    fake.client.patchCard = async () => {
      throw new Error("无法更新")
    }
    fake.client.sendCard = async () => {
      throw new Error("无法发送")
    }
    const id = await hub.updateCard("om_1", resultCard({
      sessionID: "ses_1",
      sessionTitle: "会话",
      isFocus: true,
      text: "降级正文",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
    }))
    expect(id).toBe("om_md_1")
    expect(fake.sentMarkdowns[0]).toContain("降级正文")
    expect(fake.sentMarkdowns[0]).toContain("无法发送")
  })

  test("多页历史中某一页卡片失败会降级发送并继续发送后续页", async () => {
    const { hub, fake } = makeHub({})
    ;(hub as any).locations.primary().session.context = async () => [
      { type: "user", text: "问题一" },
      { type: "assistant", content: [{ type: "text", text: "第一段".repeat(700) }] },
      { type: "user", text: "问题二" },
      { type: "assistant", content: [{ type: "text", text: "第二段".repeat(700) }] },
    ]
    let cards = 0
    fake.client.sendCard = async (card: Record<string, any>) => {
      cards += 1
      if (cards === 1) throw new Error("第一页被拒绝")
      fake.sentCards.push(card)
      return `om_card_${cards}`
    }
    await hub.sendHistory()
    expect(cards).toBeGreaterThanOrEqual(2)
    expect(fake.sentMarkdowns).toHaveLength(1)
    expect(fake.sentMarkdowns[0]).toContain("第一页被拒绝")
    expect(fake.sentCards.length).toBeGreaterThanOrEqual(1)
  })
})

describe("快捷回复按钮与会话提交", () => {
  test("以用户口吻向原会话发送提示词，成功后置灰原卡片按钮", async () => {
    const { hub, location, fake } = makeHub({})
    const card = resultCard({
      sessionID: "ses_1",
      sessionTitle: "画画会话",
      isFocus: true,
      text: "画好了",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
      omittedImages: [{ path: "./初音未来.png", reason: "图片超过 10MB 上限" }],
    })
    const messageID = await hub.sendCard(card)
    expect(messageID).toBe("om_card_1")

    const result = await hub.requestResendImages("ses_1", ["./初音未来.png"], messageID)
    expect(result).toEqual({ ok: true, message: "已请求 AI 将图片发送到飞书。", cardUpdated: true })
    expect(location.calls.sessionPrompt).toHaveLength(1)
    const prompt = location.calls.sessionPrompt[0]!
    expect(prompt.text).toContain("./初音未来.png")
    expect(prompt.text).toContain("send_feishu")
    expect(prompt.text).toContain("10MB")
    expect(prompt.metadata.feishu.imageResend).toBe(true)

    expect(fake.patches).toHaveLength(1)
    const patched = fake.patches[0]!.card
    const button = findResendButton(patched)
    expect(button?.disabled).toBe(true)
    expect(button?.text.content).toContain("已请求")
  })

  test("有待处理权限或提问时拒绝快捷回复", async () => {
    const { hub, location } = makeHub({})
    ;(hub as any).interactions.trackPermission({ id: "req_1", sessionID: "ses_1" })
    const result = await hub.requestResendImages("ses_1", ["./a.png"])
    expect(result.ok).toBe(false)
    expect(result.message).toContain("未处理")
    expect(location.calls.sessionPrompt).toHaveLength(0)
  })

  test("会话不存在时返回明确原因", async () => {
    const { hub, location } = makeHub({ withSession: false })
    const result = await hub.requestResendImages("ses_1", ["./a.png"])
    expect(result.ok).toBe(false)
    expect(result.message).toContain("会话已不存在")
    expect(location.calls.sessionPrompt).toHaveLength(0)
  })

  test("同一请求进行中时阻止重复点击", async () => {
    const { hub, location } = makeHub({})
    let release: () => void = () => {}
    const originalPrompt = location.ctx.session.prompt
    location.ctx.session.prompt = async (input: Record<string, any>) => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      location.calls.sessionPrompt.push(input)
    }
    const first = hub.requestResendImages("ses_1", ["./a.png"])
    await sleep(1)
    const second = await hub.requestResendImages("ses_1", ["./a.png"])
    expect(second.ok).toBe(false)
    expect(second.message).toContain("正在请求")
    release()
    const result = await first
    expect(result.ok).toBe(true)
    expect(location.ctx.session.prompt).not.toBe(originalPrompt)
  })

  test("卡片回调入口在待处理交互期间直接返回提示", async () => {
    const { hub } = makeHub({})
    ;(hub as any).interactions.trackPermission({ id: "req_1", sessionID: "ses_1" })
    const result = await hub.handleCardAction({
      messageID: "om_1",
      chatID: "oc_1",
      value: { a: "ri", sid: "ses_1", paths: ["./a.png"] },
    } as any)
    expect(result.toast?.type).toBe("info")
    expect(result.toast?.content).toContain("未处理")
  })
})

describe("运行时错误投递到飞书", () => {
  test("开启时把后台错误与完整原因发送到飞书", async () => {
    const { hub, fake } = makeHub({ failGet: true })
    const outcome = await (hub as any).lookupSession("ses_1", true)
    expect(outcome.status).toBe("error")
    await sleep(10)
    const alert = fake.sentTexts.find((text) => text.includes("飞书远程发生错误"))
    expect(alert).toBeDefined()
    expect(alert).toContain("读取会话 ses_1 失败")
    expect(alert).toContain("会话读取超时")
  })

  test("关闭开关后只写日志，不再向飞书发送告警", async () => {
    const { hub, fake } = makeHub({ failGet: true, state: { alertErrors: false } })
    await (hub as any).lookupSession("ses_1", true)
    await sleep(10)
    expect(fake.sentTexts.some((text) => text.includes("飞书远程发生错误"))).toBe(false)
    const log = readFileSync(logFile, "utf8")
    expect(log).toContain("读取会话 ses_1 失败")
    expect(log).toContain("会话读取超时")
  })

  test("通过状态接口可以切换错误提醒开关并写入状态文件", () => {
    const { hub } = makeHub({})
    expect(hub.errorAlerts()).toBe(true)
    hub.setErrorAlerts(false)
    expect(hub.errorAlerts()).toBe(false)
    expect(hub.getState().alertErrors).toBe(false)
    expect(JSON.parse(readFileSync(stateFile, "utf8")).alertErrors).toBe(false)
    hub.setErrorAlerts(true)
    expect(hub.errorAlerts()).toBe(true)
    expect(JSON.parse(readFileSync(stateFile, "utf8")).alertErrors).toBe(true)
  })
})

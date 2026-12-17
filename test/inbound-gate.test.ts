import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { DEFAULT_STATE, type RemoteState } from "../src/state"
import type { SessionInfoLike } from "../src/types"
import type { IncomingCardAction, IncomingMessage } from "../src/feishu/client"
import type { ListeningGate } from "../src/feishu/time"
import { Sender } from "../src/feishu/sender"
import { Hub } from "../src/hub"
import { createFakeLocation } from "./support/fake-context"

const root = resolve(".temp", `inbound-gate-${crypto.randomUUID()}`)
const dir = join(root, "workspace")

beforeAll(() => {
  mkdirSync(dir, { recursive: true })
  process.env.OPENCODE_FEISHU_REMOTE_STATE = join(root, "state.json")
  process.env.OPENCODE_FEISHU_REMOTE_CONFIG = join(root, "config.json")
  process.env.OPENCODE_FEISHU_REMOTE_LOG = join(root, "test.log")
  process.env.OPENCODE_FEISHU_REMOTE_MODEL_STATE = join(root, "model.json")
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  delete process.env.OPENCODE_FEISHU_REMOTE_STATE
  delete process.env.OPENCODE_FEISHU_REMOTE_CONFIG
  delete process.env.OPENCODE_FEISHU_REMOTE_LOG
  delete process.env.OPENCODE_FEISHU_REMOTE_MODEL_STATE
})

const hubs: Hub[] = []

afterEach(() => {
  while (hubs.length > 0) {
    const hub = hubs.pop()!
    ;(hub as any).stopTicker()
    ;(hub as any).client?.stop?.()
  }
})

function fakeClient() {
  const calls = {
    start: 0,
    stop: 0,
    addReaction: 0,
    sendCard: 0,
    sendText: [] as string[],
    sendMarkdown: [] as string[],
  }
  let started = false
  const client = {
    start: async (prepare?: () => void | Promise<void>) => {
      if (started) return
      await prepare?.()
      started = true
      calls.start += 1
    },
    stop: () => {
      started = false
      calls.stop += 1
    },
    addReaction: async () => {
      calls.addReaction += 1
      return "rx_1"
    },
    removeReaction: async () => undefined,
    sendText: async (text: string) => {
      calls.sendText.push(text)
      return "om_text"
    },
    sendMarkdown: async (text: string) => {
      calls.sendMarkdown.push(text)
      return "om_md"
    },
    sendCard: async () => {
      calls.sendCard += 1
      return "om_card"
    },
    patchCard: async () => undefined,
    resolveOpenIdByEmail: async () => undefined,
  }
  return { client, calls }
}

function makeHub(input: {
  gates?: ListeningGate[]
  state?: Partial<RemoteState>
} = {}) {
  const sessions = new Map<string, SessionInfoLike>([
    ["ses_1", { id: "ses_1", title: "测试会话", location: { directory: dir } }],
  ])
  const counter = { value: 0 }
  const location = createFakeLocation(dir, sessions, counter)
  const gates = input.gates ?? [{ since: 0, calibrated: true }]
  const syncCalls: string[] = []
  const hub = new Hub(async (baseUrl) => {
    syncCalls.push(baseUrl)
    return gates.length > 1 ? gates.shift()! : gates[0]!
  })
  ;(hub as any).state = {
    ...DEFAULT_STATE,
    workspaces: [],
    enabled: true,
    focusSessionID: "ses_1",
    workspaceDirectory: dir,
    receiverOpenId: "ou_owner",
    ...input.state,
  }
  ;(hub as any).locations.register(location.ctx)
  ;(hub as any).options = {
    appId: "cli_test",
    appSecret: "secret",
    receiverId: "ou_owner",
    receiverType: "open_id",
    baseUrl: "https://open.feishu.cn",
    logLevel: "error",
  }
  const fake = fakeClient()
  ;(hub as any).client = fake.client
  ;(hub as any).sender = new Sender(0)
  hubs.push(hub)
  return { hub, location, calls: fake.calls, syncCalls }
}

function message(overrides: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    messageID: "om_1",
    chatID: "oc_1",
    chatType: "p2p",
    messageType: "text",
    text: "你好",
    attachments: [],
    senderOpenID: "ou_owner",
    ...overrides,
  }
}

function card(overrides: Partial<IncomingCardAction> = {}): IncomingCardAction {
  return {
    messageID: "om_card",
    chatID: "oc_1",
    operatorOpenID: "ou_owner",
    value: { a: "unknown" },
    ...overrides,
  }
}

describe("入站消息时间门限与去重", () => {
  test("早于监听门限的消息被静默丢弃，不加表情、不回复、不改状态", async () => {
    const { hub, location, calls } = makeHub()
    ;(hub as any).inboundSince = 5000

    await (hub as any).handleIncoming(message({
      messageType: "audio",
      text: "",
      createTime: 4999,
      chatID: "oc_new",
    }))

    expect(location.calls.sessionPrompt).toHaveLength(0)
    expect(calls.addReaction).toBe(0)
    expect(calls.sendText).toEqual([])
    expect(hub.getState().lastChatId).toBeUndefined()
  })

  test("不早于门限的消息正常投递并加处理中表情", async () => {
    const { hub, location, calls } = makeHub()
    ;(hub as any).inboundSince = 5000

    await (hub as any).handleIncoming(message({ createTime: 5000, text: "继续" }))

    expect(location.calls.sessionPrompt).toHaveLength(1)
    expect(location.calls.sessionPrompt[0]?.text).toBe("继续")
    expect(calls.addReaction).toBe(1)
  })

  test("门限存在时缺少时间戳的消息被拒绝", async () => {
    const { hub, location, calls } = makeHub()
    ;(hub as any).inboundSince = 5000

    await (hub as any).handleIncoming(message({ text: "没有时间" }))

    expect(location.calls.sessionPrompt).toHaveLength(0)
    expect(calls.addReaction).toBe(0)
    expect(calls.sendText).toEqual([])
  })

  test("相同 message_id 重复投递只执行一次，不同 message_id 正常处理", async () => {
    const { hub, location } = makeHub()
    ;(hub as any).inboundSince = 5000

    await (hub as any).handleIncoming(message({ messageID: "om_dup", createTime: 6000, text: "第一次" }))
    await (hub as any).handleIncoming(message({ messageID: "om_dup", createTime: 6000, text: "重复" }))
    await (hub as any).handleIncoming(message({ messageID: "om_next", createTime: 6000, text: "新消息" }))

    expect(location.calls.sessionPrompt.map((item) => item.text)).toEqual(["第一次", "新消息"])
  })
})

describe("入站卡片回调时间门限", () => {
  test("早于门限的卡片回调被静默丢弃", async () => {
    const { hub, calls } = makeHub()
    ;(hub as any).inboundSince = 5000

    const result = await hub.handleCardAction(card({ createTime: 4999 }))

    expect(result).toEqual({})
    expect(calls.sendCard).toBe(0)
  })

  test("不早于门限的卡片回调正常进入处理", async () => {
    const { hub } = makeHub()
    ;(hub as any).inboundSince = 5000

    const result = await hub.handleCardAction(card({ createTime: 5000 }))

    expect(result.toast?.content).toBe("未知操作")
  })

  test("门限存在时缺少时间戳的卡片回调被拒绝", async () => {
    const { hub } = makeHub()
    ;(hub as any).inboundSince = 5000

    const result = await hub.handleCardAction(card())

    expect(result).toEqual({})
  })
})

describe("监听门限随新会话刷新", () => {
  test("开启时同步服务器时间；已监听时重复开启不刷新；关闭后再开启刷新", async () => {
    const { hub, calls, syncCalls } = makeHub({
      gates: [
        { since: 1000, calibrated: true },
        { since: 5000, calibrated: true },
      ],
    })

    await hub.enable()
    expect(syncCalls).toEqual(["https://open.feishu.cn"])
    expect(calls.start).toBe(1)
    expect((hub as any).inboundSince).toBe(1000)

    await hub.enable()
    expect(syncCalls).toHaveLength(1)
    expect((hub as any).inboundSince).toBe(1000)

    await hub.disable()
    await hub.enable()
    expect(syncCalls).toHaveLength(2)
    expect(calls.start).toBe(2)
    expect((hub as any).inboundSince).toBe(5000)
  })
})

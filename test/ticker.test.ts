import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { Sender } from "../src/feishu/sender"
import { Hub } from "../src/hub"
import { DEFAULT_STATE, writeState, type RemoteState } from "../src/state"

const root = resolve(".temp", `ticker-${crypto.randomUUID()}`)

beforeAll(() => {
  mkdirSync(root, { recursive: true })
  process.env.OPENCODE_FEISHU_REMOTE_STATE = join(root, "state.json")
  process.env.OPENCODE_FEISHU_REMOTE_CONFIG = join(root, "config.json")
  process.env.OPENCODE_FEISHU_REMOTE_LOG = join(root, "test.log")
  process.env.OPENCODE_FEISHU_REMOTE_SECRETS = join(root, "secrets.json")
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  delete process.env.OPENCODE_FEISHU_REMOTE_STATE
  delete process.env.OPENCODE_FEISHU_REMOTE_CONFIG
  delete process.env.OPENCODE_FEISHU_REMOTE_LOG
  delete process.env.OPENCODE_FEISHU_REMOTE_SECRETS
})

const options = {
  appId: "cli_test",
  appSecret: "secret",
  receiverId: "ou_owner",
  receiverType: "open_id" as const,
  baseUrl: "https://open.feishu.cn",
  logLevel: "info" as const,
}

const hubs: Hub[] = []

/** 每个用例只观察 ticker 生命周期，飞书调用全部落在假 client 上。 */
function makeHub(state: Partial<RemoteState>): Hub {
  const hub = new Hub()
  ;(hub as any).state = { ...DEFAULT_STATE, workspaces: [], ...state }
  hubs.push(hub)
  return hub
}

function fakeClient() {
  const calls = { start: 0, stop: 0, sendMarkdown: 0 }
  const client = {
    start: async () => {
      calls.start += 1
    },
    stop: () => {
      calls.stop += 1
    },
    sendMarkdown: async () => {
      calls.sendMarkdown += 1
    },
  }
  return { client, calls }
}

function ctxAt(directory: string): Record<string, any> {
  return { app: { version: "2.5.1" }, location: { directory }, options }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms))
}

function installFakeClient(hub: Hub) {
  const fake = fakeClient()
  ;(hub as any).client = fake.client
  ;(hub as any).options = options
  ;(hub as any).sender = new Sender(0)
  return fake.calls
}

afterEach(() => {
  while (hubs.length > 0) {
    const hub = hubs.pop()!
    ;(hub as any).stopTicker()
    ;(hub as any).client?.stop?.()
  }
})

describe("过程卡 ticker 的生命周期", () => {
  test("初始关闭时不启动 ticker", () => {
    const hub = makeHub({ enabled: false })

    ;(hub as any).initialize(ctxAt(root), false)

    expect((hub as any).ticker).toBeUndefined()
  })

  test("进程启动时已开启则启动 ticker", () => {
    const hub = makeHub({ enabled: true })
    // 只验证 ticker 的启动条件，避免初始化时真的去连飞书。
    ;(hub as any).enable = async () => {
      ;(hub as any).phase = "on"
    }

    ;(hub as any).initialize(ctxAt(root), false)

    expect((hub as any).ticker).toBeDefined()
  })

  test("enable 后启动 ticker", async () => {
    const hub = makeHub({ enabled: false })
    const calls = installFakeClient(hub)

    await hub.enable()

    expect((hub as any).ticker).toBeDefined()
    expect(hub.getState().enabled).toBe(true)
    expect(calls.start).toBe(1)
  })

  test("disable 后停止 ticker，并显式清理一次缓存", async () => {
    const hub = makeHub({ enabled: false })
    const calls = installFakeClient(hub)
    let flushes = 0
    ;(hub as any).flushProgress = () => {
      flushes += 1
    }

    await hub.enable()
    await delay(600)
    const flushesBeforeDisable = flushes
    expect(flushesBeforeDisable).toBeGreaterThan(0)

    let prunes = 0
    ;(hub as any).pruneCaches = () => {
      prunes += 1
    }
    await hub.disable()

    expect((hub as any).ticker).toBeUndefined()
    expect(prunes).toBe(1)
    expect(calls.stop).toBe(1)

    await delay(600)
    expect(flushes).toBe(flushesBeforeDisable)
  })

  test("再次 enable 后 ticker 恢复并继续刷新过程卡", async () => {
    const hub = makeHub({ enabled: false })
    installFakeClient(hub)
    let flushes = 0
    ;(hub as any).flushProgress = () => {
      flushes += 1
    }

    await hub.enable()
    await hub.disable()
    expect((hub as any).ticker).toBeUndefined()
    const flushesAfterDisable = flushes

    await hub.enable()

    expect((hub as any).ticker).toBeDefined()
    expect(hub.getState().enabled).toBe(true)
    await delay(600)
    expect(flushes).toBeGreaterThan(flushesAfterDisable)
  })

  test("reload 时按状态文件停掉旧 ticker", async () => {
    const hub = makeHub({ enabled: true })
    const calls = installFakeClient(hub)
    ;(hub as any).phase = "on"
    ;(hub as any).startTicker()
    expect((hub as any).ticker).toBeDefined()

    writeState({ ...DEFAULT_STATE, workspaces: [], enabled: false, updatedAt: Date.now() })
    ;(hub as any).initialize(ctxAt(root), true)

    expect((hub as any).ticker).toBeUndefined()
    expect(calls.stop).toBe(1)
  })

  test("dispose 后无残留 ticker", async () => {
    const hub = makeHub({ enabled: false })
    const calls = installFakeClient(hub)

    await hub.enable()
    ;(hub as any).dispose()

    expect((hub as any).ticker).toBeUndefined()
    expect(calls.stop).toBe(1)
  })
})

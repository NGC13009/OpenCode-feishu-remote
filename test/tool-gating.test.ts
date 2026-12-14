import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { Sender } from "../src/feishu/sender"
import { Hub } from "../src/hub"
import { DEFAULT_STATE } from "../src/state"

const root = resolve(".temp", `tool-gating-${crypto.randomUUID()}`)

beforeAll(() => {
  mkdirSync(root, { recursive: true })
  process.env.OPENCODE_FEISHU_REMOTE_STATE = join(root, "state.json")
  process.env.OPENCODE_FEISHU_REMOTE_CONFIG = join(root, "config.json")
  process.env.OPENCODE_FEISHU_REMOTE_LOG = join(root, "test.log")
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  delete process.env.OPENCODE_FEISHU_REMOTE_STATE
  delete process.env.OPENCODE_FEISHU_REMOTE_CONFIG
  delete process.env.OPENCODE_FEISHU_REMOTE_LOG
})

/** 让 `void installToolTransform()` 这类异步注册先跑完。 */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function makeHub(enabled: boolean): Hub {
  const hub = new Hub()
  ;(hub as any).state = { ...DEFAULT_STATE, enabled, workspaces: [] }
  return hub
}

/** 捕获 transform 回调与 reload 次数，用来判断工具是否真的进入注册表。 */
function fakeLocation(directory: string) {
  const added: Record<string, any>[] = []
  const namespaces: Record<string, any>[] = []
  let reloads = 0
  const ctx = {
    location: { directory },
    tool: {
      transform: async (callback: (editor: any) => void) => {
        callback({
          namespace: (namespace: Record<string, any>) => namespaces.push(namespace),
          add: (tool: Record<string, any>) => added.push(tool),
        })
        return { dispose: async () => undefined }
      },
      reload: async () => {
        reloads += 1
      },
    },
  }
  return { ctx, added, namespaces, reloads: () => reloads }
}

describe("飞书发送工具的注册门禁", () => {
  test("开启且凭据可用时注册 send_feishu，且不再设置 namespace", async () => {
    const hub = makeHub(true)
    ;(hub as any).client = {}
    const location = fakeLocation(join(root, "a"))

    ;(hub as any).registerTools(location.ctx)
    await settle()

    expect(location.added.map((tool) => tool.name)).toEqual(["send_feishu"])
    expect(location.namespaces).toEqual([])
  })

  test("关闭时不注册工具，但仍保留 transform 以便重新开启", async () => {
    const hub = makeHub(false)
    ;(hub as any).client = {}
    const location = fakeLocation(join(root, "b"))

    ;(hub as any).registerTools(location.ctx)
    await settle()

    expect(location.added).toEqual([])
    expect(location.reloads()).toBe(1)
  })

  test("凭据不可用时不注册工具", async () => {
    const hub = makeHub(true)
    const location = fakeLocation(join(root, "c"))

    ;(hub as any).registerTools(location.ctx)
    await settle()

    expect(location.added).toEqual([])
  })

  test("reloadTools 刷新全部 location 的工具列表", async () => {
    const hub = makeHub(true)
    const a = fakeLocation(join(root, "d"))
    const b = fakeLocation(join(root, "e"))
    ;(hub as any).locations.register(a.ctx)
    ;(hub as any).locations.register(b.ctx)

    ;(hub as any).reloadTools()
    await settle()

    expect(a.reloads()).toBe(1)
    expect(b.reloads()).toBe(1)
  })

  test("关闭后立即刷新工具列表，模型不再看到发送工具", async () => {
    const hub = makeHub(true)
    ;(hub as any).client = { stop: () => undefined, sendMarkdown: async () => undefined }
    ;(hub as any).sender = new Sender(0)
    const location = fakeLocation(join(root, "f"))
    ;(hub as any).locations.register(location.ctx)
    ;(hub as any).registerTools(location.ctx)
    await settle()
    expect(location.added).toHaveLength(1)

    await hub.disable()
    await settle()

    expect(hub.getState().enabled).toBe(false)
    expect(location.reloads()).toBe(2)

    const next = fakeLocation(join(root, "g"))
    ;(hub as any).registerTools(next.ctx)
    await settle()
    expect(next.added).toEqual([])
  })

  test("重新开启后刷新工具列表，模型重新看到发送工具", async () => {
    const hub = makeHub(false)
    ;(hub as any).options = {
      appId: "cli_test",
      appSecret: "secret",
      receiverId: "ou_owner",
      receiverType: "open_id",
      baseUrl: "https://open.feishu.cn",
      logLevel: "info",
    }
    ;(hub as any).client = { start: async () => undefined, stop: () => undefined, sendMarkdown: async () => undefined }
    ;(hub as any).sender = new Sender(0)
    const location = fakeLocation(join(root, "h"))
    ;(hub as any).locations.register(location.ctx)

    await hub.enable()
    ;(hub as any).registerTools(location.ctx)
    await settle()

    expect(hub.getState().enabled).toBe(true)
    expect(location.reloads()).toBe(2)
    expect(location.added.map((tool) => tool.name)).toEqual(["send_feishu"])
  })
})

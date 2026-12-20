import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { DEFAULT_STATE, readState, type RemoteState } from "../src/state"
import { Hub } from "../src/hub"
import { createFakeLocation } from "./support/fake-context"

const root = resolve(".temp", `receiver-migration-${crypto.randomUUID()}`)
const workspace = join(root, "workspace")
const stateFile = join(root, "state.json")
const secretsFile = join(root, "secrets.json")
const configFile = join(root, "config.json")
const logFile = join(root, "test.log")

beforeAll(() => {
  mkdirSync(workspace, { recursive: true })
  writeFileSync(configFile, "{}")
  process.env.OPENCODE_FEISHU_REMOTE_STATE = stateFile
  process.env.OPENCODE_FEISHU_REMOTE_CONFIG = configFile
  process.env.OPENCODE_FEISHU_REMOTE_LOG = logFile
  process.env.OPENCODE_FEISHU_REMOTE_SECRETS = secretsFile
  process.env.OPENCODE_FEISHU_REMOTE_MODEL_STATE = join(root, "model.json")
})

beforeEach(() => {
  rmSync(stateFile, { force: true })
  rmSync(secretsFile, { force: true })
  writeFileSync(logFile, "")
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  delete process.env.OPENCODE_FEISHU_REMOTE_STATE
  delete process.env.OPENCODE_FEISHU_REMOTE_CONFIG
  delete process.env.OPENCODE_FEISHU_REMOTE_LOG
  delete process.env.OPENCODE_FEISHU_REMOTE_SECRETS
  delete process.env.OPENCODE_FEISHU_REMOTE_MODEL_STATE
})

function makeHub(state: Partial<RemoteState> = {}) {
  const hub = new Hub()
  ;(hub as any).state = { ...DEFAULT_STATE, workspaces: [], ...state }
  return hub
}

function teardown(hub: Hub, dispose: () => void): void {
  dispose()
  const disposer = (hub as any).disposer
  if (disposer) clearTimeout(disposer)
  ;(hub as any).dispose()
}

describe("接收者状态迁移", () => {
  test("旧状态缺少 receiverAppId 时首次加载会清理缓存并写入当前 appId", () => {
    writeFileSync(
      stateFile,
      JSON.stringify({
        schemaVersion: 1,
        enabled: false,
        receiverOpenId: "ou_old",
        lastChatId: "oc_old",
        workspaces: [],
        updatedAt: 0,
      }),
    )
    writeFileSync(
      secretsFile,
      JSON.stringify({
        appId: "cli_new",
        appSecret: "secret",
        receiverId: "me@example.com",
        receiverType: "email",
      }),
    )
    const hub = new Hub()
    const location = createFakeLocation(workspace, new Map(), { value: 0 })
    const dispose = hub.attach(location.ctx as any)
    try {
      expect(hub.getState().receiverAppId).toBe("cli_new")
      expect(hub.getState().receiverOpenId).toBeUndefined()
      expect(hub.getState().lastChatId).toBeUndefined()
      expect((hub as any).client.chatID).toBeUndefined()

      const persisted = readState()
      expect(persisted.receiverAppId).toBe("cli_new")
      expect(persisted.receiverOpenId).toBeUndefined()
      expect(persisted.lastChatId).toBeUndefined()
      expect(readFileSync(logFile, "utf8")).toContain("旧状态未记录所属 appId")
    } finally {
      teardown(hub, dispose)
    }
  })

  test("旧状态迁移时清空已连接的发送会话标识", () => {
    const hub = makeHub({ receiverOpenId: "ou_old", lastChatId: "oc_old" })
    const client = { chatID: "oc_old" }
    ;(hub as any).client = client

    ;(hub as any).syncReceiverApp("cli_new")

    expect(hub.getState().receiverAppId).toBe("cli_new")
    expect(hub.getState().receiverOpenId).toBeUndefined()
    expect(hub.getState().lastChatId).toBeUndefined()
    expect(client.chatID).toBeUndefined()
    expect(readFileSync(logFile, "utf8")).toContain("旧状态未记录所属 appId")
  })

  test("已记录 appId 与当前不一致时清理旧缓存", () => {
    const hub = makeHub({
      receiverAppId: "cli_old",
      receiverOpenId: "ou_old",
      lastChatId: "oc_old",
    })
    const client = { chatID: "oc_old" }
    ;(hub as any).client = client

    ;(hub as any).syncReceiverApp("cli_new")

    expect(hub.getState().receiverAppId).toBe("cli_new")
    expect(hub.getState().receiverOpenId).toBeUndefined()
    expect(hub.getState().lastChatId).toBeUndefined()
    expect(client.chatID).toBeUndefined()
    expect(readFileSync(logFile, "utf8")).toContain("检测到飞书 appId 变化")
  })

  test("appId 相同时保留现有缓存与发送会话标识", () => {
    const hub = makeHub({
      receiverAppId: "cli_same",
      receiverOpenId: "ou_keep",
      lastChatId: "oc_keep",
    })
    const client = { chatID: "oc_keep" }
    ;(hub as any).client = client

    ;(hub as any).syncReceiverApp("cli_same")

    expect(hub.getState().receiverAppId).toBe("cli_same")
    expect(hub.getState().receiverOpenId).toBe("ou_keep")
    expect(hub.getState().lastChatId).toBe("oc_keep")
    expect(client.chatID).toBe("oc_keep")
    expect(readFileSync(logFile, "utf8")).not.toContain("清理")
  })

  test("全新状态只写入 receiverAppId 且不记录清理日志", () => {
    const hub = makeHub()
    const client: { chatID?: string } = {}
    ;(hub as any).client = client

    ;(hub as any).syncReceiverApp("cli_new")

    expect(hub.getState().receiverAppId).toBe("cli_new")
    expect(hub.getState().receiverOpenId).toBeUndefined()
    expect(hub.getState().lastChatId).toBeUndefined()
    expect(client.chatID).toBeUndefined()
    const log = readFileSync(logFile, "utf8")
    expect(log).not.toContain("清理")
    expect(log).not.toContain("旧状态")
  })
})

import { describe, expect, test } from "bun:test"
import { InteractionStore, isSessionCommand } from "../src/interactions"

function storeWithPermission(sessionID = "ses_1") {
  const store = new InteractionStore()
  store.trackPermission({ id: "req_1", sessionID, directory: "E:/repo", messageID: "om_1" })
  return store
}

describe("InteractionStore", () => {
  test("权限与提问按会话聚合", () => {
    const store = new InteractionStore()
    store.trackPermission({ id: "req_1", sessionID: "ses_1", messageID: "om_1" })
    store.trackForm({ id: "form_1", sessionID: "ses_1", messageID: "om_2" })
    store.trackPermission({ id: "req_2", sessionID: "ses_2", messageID: "om_3" })

    expect(store.pending("ses_1").map((entry) => entry.id)).toEqual(["req_1", "form_1"])
    expect(store.pending("ses_2").map((entry) => entry.id)).toEqual(["req_2"])
    expect(store.hasPending("ses_3")).toBe(false)
  })

  test("输入模式每个会话只有一个，重复进入会刷新超时", () => {
    const store = new InteractionStore()
    const first = store.setInput({ sessionID: "ses_1", formID: "form_1", key: "a", ttlMs: 1000 })
    const second = store.setInput({ sessionID: "ses_1", formID: "form_1", key: "b", ttlMs: 5000 })

    expect(store.input("ses_1")?.key).toBe("b")
    expect(second.expiresAt).toBeGreaterThanOrEqual(first.expiresAt ?? 0)
    expect(store.pending("ses_1")).toHaveLength(0)
  })

  test("超时只清理输入模式，不影响权限与提问", () => {
    const store = new InteractionStore()
    store.trackPermission({ id: "req_1", sessionID: "ses_1" })
    store.setInput({ sessionID: "ses_1", formID: "form_1", key: "a", ttlMs: 10 })

    const expired = store.expireInputs(Date.now() + 1000)

    expect(expired).toHaveLength(1)
    expect(expired[0]?.kind).toBe("input")
    expect(store.input("ses_1")).toBeUndefined()
    expect(store.permission("req_1")).toBeDefined()
  })

  test("清理会话只影响该会话的权限、提问与输入", () => {
    const store = new InteractionStore()
    store.trackPermission({ id: "req_1", sessionID: "ses_1" })
    store.trackForm({ id: "form_1", sessionID: "ses_1" })
    store.setInput({ sessionID: "ses_1", formID: "form_1", key: "a", ttlMs: 1000 })
    store.trackPermission({ id: "req_2", sessionID: "ses_2" })

    const removed = store.removeSession("ses_1")

    expect(removed).toHaveLength(3)
    expect(store.pending("ses_1")).toHaveLength(0)
    expect(store.input("ses_1")).toBeUndefined()
    expect(store.permission("req_2")).toBeDefined()
  })

  test("重复登记保留旧卡片消息，便于服务端重复推送同一请求", () => {
    const store = storeWithPermission()
    store.trackPermission({ id: "req_1", sessionID: "ses_1" })

    expect(store.permission("req_1")?.messageID).toBe("om_1")
  })

  test("只保留指定会话，切换推送范围时清掉其它状态", () => {
    const store = new InteractionStore()
    store.trackPermission({ id: "req_1", sessionID: "ses_1" })
    store.trackPermission({ id: "req_2", sessionID: "ses_2" })
    store.trackForm({ id: "form_2", sessionID: "ses_2" })
    store.setInput({ sessionID: "ses_2", formID: "form_2", key: "a", ttlMs: 1000 })

    const removed = store.removeOtherSessions("ses_1")

    expect(removed).toHaveLength(3)
    expect(store.permission("req_1")).toBeDefined()
    expect(store.permission("req_2")).toBeUndefined()
    expect(store.form("form_2")).toBeUndefined()
    expect(store.input("ses_2")).toBeUndefined()
  })
})

describe("待处理期间的指令判定", () => {
  test("只读指令放行，会话级指令阻止", () => {
    for (const name of ["status", "help", "sessions", "card", "push", "history"]) {
      expect(isSessionCommand(name, "")).toBe(false)
    }
    for (const name of ["new", "cd", "stop", "compact", "rename", "answer", "oc", "use", "ls"]) {
      expect(isSessionCommand(name, "")).toBe(true)
    }
    expect(isSessionCommand("agent", "")).toBe(false)
    expect(isSessionCommand("agent", "plan")).toBe(true)
    expect(isSessionCommand("workspace", "")).toBe(false)
    expect(isSessionCommand("workspace", "E:/repo")).toBe(true)
  })
})

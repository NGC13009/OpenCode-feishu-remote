import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { ErrorAlertNotifier, formatErrorAlert } from "../src/alerts"

const root = resolve(".temp", `alerts-test-${crypto.randomUUID()}`)

beforeAll(() => {
  mkdirSync(root, { recursive: true })
  process.env.OPENCODE_FEISHU_REMOTE_LOG = join(root, "test.log")
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  delete process.env.OPENCODE_FEISHU_REMOTE_LOG
})

describe("飞书错误告警", () => {
  test("格式化内容包含场景、原因、会话、工作区与时间", () => {
    const text = formatErrorAlert({
      scene: "更新过程卡失败",
      detail: "Request failed with status code 400（code 230099；Failed to create card content；ErrCode: 200570）",
      sessionTitle: "修复登录",
      directory: "E:/repo",
      at: Date.UTC(2026, 11, 15, 3, 25, 0),
    })
    expect(text).toContain("⚠️ 飞书远程发生错误")
    expect(text).toContain("场景：更新过程卡失败")
    expect(text).toContain("会话：修复登录")
    expect(text).toContain("工作区：E:/repo")
    expect(text).toContain("200570")
    expect(text).toContain("2026-12-15 03:25:00Z")
  })

  test("开关开启时投递，关闭时静默不发送", async () => {
    const sent: string[] = []
    let enabled = true
    const notifier = new ErrorAlertNotifier({
      enabled: () => enabled,
      minIntervalMs: 0,
      send: async (text) => {
        sent.push(text)
      },
    })
    expect(await notifier.report({ scene: "事件处理失败", detail: "原因 A" })).toBe(true)
    enabled = false
    expect(await notifier.report({ scene: "事件处理失败", detail: "原因 B" })).toBe(false)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain("原因 A")
  })

  test("相同场景与错误在冷却窗口内去重，窗口后再次发送", async () => {
    const sent: string[] = []
    let now = 1_000
    const notifier = new ErrorAlertNotifier({
      now: () => now,
      dedupeMs: 60_000,
      minIntervalMs: 0,
      send: async (text) => {
        sent.push(text)
      },
    })
    expect(await notifier.report({ scene: "更新过程卡失败", detail: "code 400" })).toBe(true)
    now += 10_000
    expect(await notifier.report({ scene: "更新过程卡失败", detail: "code 400" })).toBe(false)
    expect(await notifier.report({ scene: "封口过程卡失败", detail: "code 400" })).toBe(true)
    expect(await notifier.report({ scene: "更新过程卡失败", detail: "code 500" })).toBe(true)
    now += 61_000
    expect(await notifier.report({ scene: "更新过程卡失败", detail: "code 400" })).toBe(true)
    expect(sent).toHaveLength(4)
  })

  test("不同告警之间遵守最小发送间隔", async () => {
    const sentAt: number[] = []
    const notifier = new ErrorAlertNotifier({
      minIntervalMs: 30,
      dedupeMs: 0,
      send: async () => {
        sentAt.push(Date.now())
      },
    })
    await notifier.report({ scene: "A", detail: "1" })
    await notifier.report({ scene: "B", detail: "2" })
    expect(sentAt).toHaveLength(2)
    expect((sentAt[1] ?? 0) - (sentAt[0] ?? 0)).toBeGreaterThanOrEqual(20)
  })

  test("告警发送失败只记录日志，不抛错也不递归", async () => {
    let calls = 0
    const notifier = new ErrorAlertNotifier({
      minIntervalMs: 0,
      send: async () => {
        calls += 1
        throw new Error("网络不可用")
      },
    })
    expect(await notifier.report({ scene: "发送飞书卡片失败", detail: "网络错误" })).toBe(false)
    expect(calls).toBe(1)
  })

  test("冷却窗口内去重可并发安全", async () => {
    const sent: string[] = []
    const notifier = new ErrorAlertNotifier({
      minIntervalMs: 0,
      send: async (text) => {
        sent.push(text)
      },
    })
    const results = await Promise.all([
      notifier.report({ scene: "并发场景", detail: "同一错误" }),
      notifier.report({ scene: "并发场景", detail: "同一错误" }),
      notifier.report({ scene: "并发场景", detail: "同一错误" }),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(sent).toHaveLength(1)
  })
})

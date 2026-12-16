import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { DEFAULT_CONFIG, resetConfigCache } from "../src/config"
import { DEFAULT_STATE, type RemoteState } from "../src/state"
import { Hub } from "../src/hub"
import { ProgressCard } from "../src/cards/progress"
import { retryCard } from "../src/cards/events"
import { formatRetryWait, formatSessionError, retryWaitMs } from "../src/session-error"
import { Sender } from "../src/feishu/sender"
import type { SessionInfoLike } from "../src/types"

const root = resolve(".temp", `retry-test-${crypto.randomUUID()}`)
const workspace = join(root, "workspace")

beforeAll(() => {
  mkdirSync(workspace, { recursive: true })
  process.env.OPENCODE_FEISHU_REMOTE_STATE = join(root, "state.json")
  process.env.OPENCODE_FEISHU_REMOTE_CONFIG = join(root, "config.json")
  process.env.OPENCODE_FEISHU_REMOTE_LOG = join(root, "test.log")
  process.env.OPENCODE_FEISHU_REMOTE_MODEL_STATE = join(root, "model.json")
  resetConfigCache()
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  delete process.env.OPENCODE_FEISHU_REMOTE_STATE
  delete process.env.OPENCODE_FEISHU_REMOTE_CONFIG
  delete process.env.OPENCODE_FEISHU_REMOTE_LOG
  delete process.env.OPENCODE_FEISHU_REMOTE_MODEL_STATE
  resetConfigCache()
})

function tick(ms = 5): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

function makeHub(session: Partial<SessionInfoLike> = {}, state: Partial<RemoteState> = {}) {
  const info: SessionInfoLike = {
    id: "ses_1",
    title: "修复登录",
    location: { directory: workspace },
    ...session,
  }
  const sentCards: Record<string, any>[] = []
  const patched: { messageID: string; card: Record<string, any> }[] = []
  const hub = new Hub()
  ;(hub as any).state = {
    ...DEFAULT_STATE,
    workspaces: [],
    focusSessionID: "ses_1",
    workspaceDirectory: workspace,
    ...state,
  }
  ;(hub as any).locations.register({
    location: { directory: workspace },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => (sessionID === info.id ? info : undefined),
    },
    model: { list: async () => ({ data: [] }) },
  })
  ;(hub as any).options = {}
  ;(hub as any).sender = new Sender(0)
  ;(hub as any).client = {
    sendCard: async (card: Record<string, any>) => {
      sentCards.push(card)
      return `om_${sentCards.length}`
    },
    patchCard: async (messageID: string, card: Record<string, any>) => {
      patched.push({ messageID, card })
    },
    sendText: async () => undefined,
    sendMarkdown: async () => undefined,
    addReaction: async () => "reaction",
    removeReaction: async () => undefined,
  }
  return { hub, info, sentCards, patched }
}

function errorEvent(id: string, attempt = 1, retryAfterMs = 30_000) {
  return {
    id,
    type: "session.retry.scheduled",
    location: { directory: workspace },
    data: {
      sessionID: "ses_1",
      assistantMessageID: "msg_1",
      attempt,
      at: Date.now() + retryAfterMs,
      error: {
        type: "rate_limit",
        status: 429,
        message: "Too many requests",
        response: { body: '{"error":"rate limit exceeded"}' },
        retryAfterMs,
      },
    },
  }
}

describe("会话错误与重试等待格式化", () => {
  test("结构化错误保留 HTTP 状态码、消息与响应体", () => {
    const text = formatSessionError({
      type: "rate_limit",
      status: 429,
      message: "Too many requests",
      response: { body: '{"error":"rate limit exceeded"}' },
      retryAfterMs: 30_000,
    })
    expect(text).toContain("HTTP 429")
    expect(text).toContain("Too many requests")
    expect(text).toContain('{"error":"rate limit exceeded"}')
    expect(formatSessionError(undefined)).toBe("未知错误")
  })

  test("等待时间优先取 retryAfterMs，缺失时用 at 时间戳估算", () => {
    expect(retryWaitMs({ retryAfterMs: 30_000 }, 0, 1000)).toBe(30_000)
    expect(retryWaitMs({}, 1_000_000_000_000 + 5000, 1_000_000_000_000)).toBe(5000)
    expect(retryWaitMs({}, 42, 1000)).toBeUndefined()
  })

  test("等待时间按秒与分钟展示", () => {
    expect(formatRetryWait(0)).toBe("即将重试")
    expect(formatRetryWait(30_000)).toBe("约 30 秒后重试")
    expect(formatRetryWait(90_000)).toBe("约 1 分 30 秒后重试")
  })
})

describe("过程卡重试提示", () => {
  test("重试安排显示错误、次数与等待时间，恢复后清除", () => {
    const card = new ProgressCard("ses_1", { title: "修复登录", isFocus: true })
    card.retryScheduled({ attempt: 2, message: "HTTP 429：Too many requests", waitMs: 30_000 })

    const text = JSON.stringify(card.render(DEFAULT_CONFIG))
    expect(text).toContain("模型请求失败")
    expect(text).toContain("HTTP 429：Too many requests")
    expect(text).toContain("第 2 次")
    expect(text).toContain("约 30 秒后重试")

    expect(card.clearWarning()).toBe(true)
    expect(JSON.stringify(card.render(DEFAULT_CONFIG))).not.toContain("模型请求失败")
  })

  test("单步失败显示错误原因，结束后清除临时告警", () => {
    const card = new ProgressCard("ses_1", { title: "修复登录", isFocus: true })
    card.stepFailed("HTTP 500：boom")
    expect(JSON.stringify(card.render(DEFAULT_CONFIG))).toContain("HTTP 500：boom")

    card.finish("error", "最终失败")
    const text = JSON.stringify(card.render(DEFAULT_CONFIG))
    expect(text).not.toContain("模型请求失败：HTTP 500：boom")
    expect(text).toContain("最终失败")
  })
})

describe("重试提醒卡片", () => {
  test("重试中与已恢复切换状态、颜色并保留会话归属", () => {
    const retrying = retryCard({
      sessionID: "ses_1",
      sessionTitle: "修复登录",
      isFocus: true,
      directory: workspace,
      model: "lbz/deepseek-v4.1-flash",
      attempt: 1,
      message: "HTTP 429：Too many requests",
      waitMs: 30_000,
      state: "retrying",
    })
    expect((retrying.header as any).template).toBe("orange")
    expect((retrying.header as any).title.content).toBe("🎯🟠 · 修复登录")
    const retryingText = JSON.stringify(retrying)
    expect(retryingText).toContain("HTTP 429：Too many requests")
    expect(retryingText).toContain("第 1 次")
    expect(retryingText).toContain("约 30 秒后重试")
    expect(retryingText).toContain("lbz/deepseek-v4.1-flash")
    expect(retryingText).toContain("🎯 焦点 · 🟠 重试中")
    expect(retryingText).toContain("📋 会话：修复登录")

    const recovered = retryCard({
      sessionID: "ses_1",
      sessionTitle: "修复登录",
      isFocus: true,
      directory: workspace,
      attempt: 1,
      message: "HTTP 429：Too many requests",
      state: "recovered",
    })
    expect((recovered.header as any).template).toBe("green")
    expect((recovered.header as any).title.content).toBe("🎯🟢 · 修复登录")
    const recoveredText = JSON.stringify(recovered)
    expect(recoveredText).toContain("已重试成功")
    expect(recoveredText).toContain("HTTP 429：Too many requests")
    expect(recoveredText).toContain("🎯 焦点 · 🟢 已恢复")
    expect(recoveredText).toContain("📂 工作区：")
  })
})

describe("重试事件推送", () => {
  test("首次重试推一条提醒，后续重试只更新过程卡，恢复后原地更新为已恢复", async () => {
    const { hub, sentCards, patched } = makeHub()

    await (hub as any).dispatch({
      id: "ev_start",
      type: "session.execution.started",
      location: { directory: workspace },
      data: { sessionID: "ses_1" },
    })
    await (hub as any).dispatch({
      id: "ev_step",
      type: "session.step.started",
      location: { directory: workspace },
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_1",
        agent: "build",
        model: { providerID: "lbz", id: "deepseek-v4.1-flash" },
        started: Date.now(),
      },
    })
    await (hub as any).dispatch(errorEvent("ev_retry_1", 1))
    await tick()

    expect(sentCards).toHaveLength(1)
    const first = sentCards[0]!
    expect((first.header as any).title.content).toBe("🎯🟠 · 修复登录")
    expect((first.header as any).template).toBe("orange")
    expect(JSON.stringify(first)).toContain("🎯 焦点 · 🟠 重试中")
    expect(JSON.stringify(first)).toContain("HTTP 429：Too many requests")
    expect(JSON.stringify(first)).toContain("第 1 次")
    expect(JSON.stringify(first)).toContain("约 30 秒后重试")
    expect(JSON.stringify(first)).toContain("lbz/deepseek-v4.1-flash")

    const progress = (hub as any).progress.get("ses_1").card as ProgressCard
    expect(JSON.stringify(progress.render(DEFAULT_CONFIG))).toContain("模型请求失败")

    await (hub as any).dispatch(errorEvent("ev_retry_2", 2, 15_000))
    await tick()
    expect(sentCards).toHaveLength(1)
    const progressText = JSON.stringify(progress.render(DEFAULT_CONFIG))
    expect(progressText).toContain("第 2 次")
    expect(progressText).toContain("约 15 秒后重试")

    await (hub as any).dispatch({
      id: "ev_first_token",
      type: "session.step.first-token",
      location: { directory: workspace },
      data: { sessionID: "ses_1", assistantMessageID: "msg_1" },
    })
    await tick()

    expect(patched).toHaveLength(1)
    expect(patched[0]?.messageID).toBe("om_1")
    expect((patched[0]?.card.header as any).title.content).toBe("🎯🟢 · 修复登录")
    expect((patched[0]?.card.header as any).template).toBe("green")
    expect(JSON.stringify(patched[0]?.card)).toContain("🎯 焦点 · 🟢 已恢复")
    expect(JSON.stringify(patched[0]?.card)).toContain("HTTP 429：Too many requests")
    expect(JSON.stringify(patched[0]?.card)).toContain("重试：第 2 次")
    expect(JSON.stringify(progress.render(DEFAULT_CONFIG))).not.toContain("模型请求失败")
  })

  test("关闭错误通知时只更新过程卡，不推送提醒", async () => {
    const { hub, sentCards } = makeHub()
    ;(hub as any).getConfig = () => ({
      ...DEFAULT_CONFIG,
      notifications: { ...DEFAULT_CONFIG.notifications, error: false },
    })

    await (hub as any).dispatch({
      id: "ev_start_off",
      type: "session.execution.started",
      location: { directory: workspace },
      data: { sessionID: "ses_1" },
    })
    await (hub as any).dispatch(errorEvent("ev_retry_off", 1))
    await tick()

    expect(sentCards).toHaveLength(0)
    const progress = (hub as any).progress.get("ses_1").card as ProgressCard
    expect(JSON.stringify(progress.render(DEFAULT_CONFIG))).toContain("HTTP 429：Too many requests")
  })

  test("子会话的模型错误不在默认根会话范围里推送", async () => {
    const { hub, sentCards } = makeHub({ parentID: "ses_parent", title: "子任务" })

    await (hub as any).dispatch({
      id: "ev_start_child",
      type: "session.execution.started",
      location: { directory: workspace },
      data: { sessionID: "ses_1" },
    })
    await (hub as any).dispatch(errorEvent("ev_retry_child", 1))
    await tick()

    expect(sentCards).toHaveLength(0)
    expect((hub as any).progress.get("ses_1")?.retryNotice).toBeUndefined()
  })

  test("最终失败时把提醒卡更新为未恢复并继续发送错误卡", async () => {
    const { hub, sentCards, patched } = makeHub()

    await (hub as any).dispatch({
      id: "ev_start_fail",
      type: "session.execution.started",
      location: { directory: workspace },
      data: { sessionID: "ses_1" },
    })
    await (hub as any).dispatch(errorEvent("ev_retry_fail", 1))
    await tick()
    await (hub as any).dispatch({
      id: "ev_exec_failed",
      type: "session.execution.failed",
      location: { directory: workspace },
      data: {
        sessionID: "ses_1",
        error: { status: 429, message: "Too many requests" },
      },
    })
    await tick()

    expect(patched).toHaveLength(1)
    expect((patched[0]?.card.header as any).title.content).toBe("🎯🔴 · 修复登录")
    expect((patched[0]?.card.header as any).template).toBe("red")
    expect(JSON.stringify(patched[0]?.card)).toContain("🔴 未恢复")
    expect(sentCards.some((card) => JSON.stringify(card).includes("🔴 出错"))).toBe(true)
  })

  test("恢复事件早于提醒卡发送完成时直接发送已恢复状态", async () => {
    const { hub, sentCards, patched } = makeHub()
    const sessionGet = (hub as any).locations.get(workspace).session.get
    ;(hub as any).locations.get(workspace).session.get = async (input: { sessionID: string }) => {
      await tick(20)
      return sessionGet(input)
    }

    await (hub as any).dispatch({
      id: "ev_start_race",
      type: "session.execution.started",
      location: { directory: workspace },
      data: { sessionID: "ses_1" },
    })
    await (hub as any).dispatch(errorEvent("ev_retry_race", 1))
    await (hub as any).dispatch({
      id: "ev_first_token_race",
      type: "session.step.first-token",
      location: { directory: workspace },
      data: { sessionID: "ses_1", assistantMessageID: "msg_1" },
    })
    await tick(30)

    expect(sentCards).toHaveLength(1)
    expect((sentCards[0]?.header as any).title.content).toBe("🎯🟢 · 修复登录")
    expect((sentCards[0]?.header as any).template).toBe("green")
    expect(JSON.stringify(sentCards[0])).toContain("🟢 已恢复")
    expect(patched).toHaveLength(0)
  })

  test("单步失败把错误原因写入过程卡", async () => {
    const { hub } = makeHub()

    await (hub as any).dispatch({
      id: "ev_start_step_fail",
      type: "session.execution.started",
      location: { directory: workspace },
      data: { sessionID: "ses_1" },
    })
    await (hub as any).dispatch({
      id: "ev_step_failed",
      type: "session.step.failed",
      location: { directory: workspace },
      data: {
        sessionID: "ses_1",
        error: { status: 500, message: "upstream server error" },
      },
    })

    const progress = (hub as any).progress.get("ses_1").card as ProgressCard
    const text = JSON.stringify(progress.render(DEFAULT_CONFIG))
    expect(text).toContain("HTTP 500：upstream server error")
  })
})

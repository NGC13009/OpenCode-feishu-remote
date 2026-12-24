import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { DEFAULT_CONFIG, resetConfigCache, type RemoteConfig } from "../src/config"
import { ProgressCard } from "../src/cards/progress"
import { Hub } from "../src/hub"
import { Sender } from "../src/feishu/sender"
import { DEFAULT_STATE, type RemoteState } from "../src/state"
import type { SessionInfoLike } from "../src/types"

const root = resolve(".temp", `subagent-test-${crypto.randomUUID()}`)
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

function makeHub(options: {
  config?: Partial<RemoteConfig["notifications"]>
  children?: SessionInfoLike[]
  session?: Partial<SessionInfoLike>
} = {}) {
  const info: SessionInfoLike = {
    id: "ses_1",
    title: "修复登录",
    location: { directory: workspace },
    time: { busy: 1, idle: 0 },
    ...options.session,
  }
  const sentCards: Record<string, any>[] = []
  const patched: { messageID: string; card: Record<string, any> }[] = []
  const listCalls: Record<string, any>[] = []
  const hub = new Hub()
  ;(hub as any).state = {
    ...DEFAULT_STATE,
    workspaces: [],
    focusSessionID: "ses_1",
    workspaceDirectory: workspace,
  } satisfies Partial<RemoteState>
  ;(hub as any).locations.register({
    location: { directory: workspace },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => (sessionID === info.id ? info : undefined),
      list: async (input: Record<string, any>) => {
        listCalls.push(input)
        const children = (options.children ?? []).filter((child) => input.parentID === undefined || child.parentID === input.parentID)
        return { data: children, cursor: {} }
      },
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
  if (options.config) {
    ;(hub as any).getConfig = () => ({
      ...DEFAULT_CONFIG,
      notifications: { ...DEFAULT_CONFIG.notifications, ...options.config },
    })
  }
  return { hub, info, sentCards, patched, listCalls }
}

function subagentJobEvent(id: string, status: "running" | "completed", childSessionID = "ses_child") {
  return {
    id,
    type: "experimental.job.updated",
    location: { directory: workspace },
    data: {
      info: {
        id: "job_1",
        sessionID: "ses_1",
        status,
        kind: "subagent",
        childSessionID,
        agent: "explore",
        description: "查找相关代码",
        time: { started: Date.now() },
      },
    },
  }
}

async function startRun(hub: Hub) {
  await (hub as any).dispatch({
    id: "ev_start",
    type: "session.execution.started",
    location: { directory: workspace },
    data: { sessionID: "ses_1" },
  })
  await tick(20)
}

describe("过程卡子任务运行中状态", () => {
  test("等待子任务时默认保持运行中，开启配置后显示 ⚪ 子任务运行中，恢复后回到运行中", () => {
    const card = new ProgressCard("ses_1", { title: "修复登录", isFocus: true })
    expect(card.setSubagentWaiting(true)).toBe(true)
    expect(JSON.stringify(card.render(DEFAULT_CONFIG))).toContain("🎯⏳ · 修复登录")
    expect(JSON.stringify(card.render(DEFAULT_CONFIG))).not.toContain("子任务运行中")

    const enabled: RemoteConfig = {
      ...DEFAULT_CONFIG,
      notifications: { ...DEFAULT_CONFIG.notifications, subagentRunning: true },
    }
    const rendered = card.render(enabled)
    expect((rendered.header as any).title.content).toBe("🎯⚪ · 修复登录")
    expect(JSON.stringify(rendered)).toContain("🎯 焦点 · ⚪ 子任务运行中 · 执行过程")

    expect(card.setSubagentWaiting(false)).toBe(true)
    expect((card.render(enabled).header as any).title.content).toBe("🎯⏳ · 修复登录")
    card.finish("done")
    expect(card.finished).toBe(true)
  })
})

describe("父会话等待后台子任务", () => {
  test("默认不发送暂停文案或完成卡，子任务完成后恢复并发送最终结果", async () => {
    const { hub, sentCards } = makeHub()
    await startRun(hub)
    await (hub as any).dispatch({
      id: "ev_pause_text",
      type: "session.text.delta",
      location: { directory: workspace },
      data: { sessionID: "ses_1", delta: "我先等子任务完成。", assistantMessageID: "msg_pause" },
    })
    await (hub as any).dispatch(subagentJobEvent("ev_job_running", "running"))
    await (hub as any).dispatch({
      id: "ev_pause_done",
      type: "session.execution.succeeded",
      location: { directory: workspace },
      data: { sessionID: "ses_1" },
    })
    await tick()

    const first = (hub as any).progress.get("ses_1").card as ProgressCard
    expect(first.finished).toBe(false)
    expect(first.waitingForSubagent).toBe(true)
    expect(JSON.stringify(first.render(hub.getConfig()))).not.toContain("我先等子任务完成")
    expect(sentCards.some((card) => JSON.stringify(card).includes("🟢"))).toBe(false)
    expect(sentCards.some((card) => JSON.stringify(card).includes("子任务运行中"))).toBe(false)

    await (hub as any).dispatch(subagentJobEvent("ev_job_done", "completed"))
    await (hub as any).dispatch({
      id: "ev_resume",
      type: "session.execution.started",
      location: { directory: workspace },
      data: { sessionID: "ses_1" },
    })
    await tick(20)
    const same = (hub as any).progress.get("ses_1").card as ProgressCard
    expect(same).toBe(first)
    expect(same.waitingForSubagent).toBe(false)

    await (hub as any).dispatch({
      id: "ev_final_text",
      type: "session.text.delta",
      location: { directory: workspace },
      data: { sessionID: "ses_1", delta: "最终结果已整理完毕。", assistantMessageID: "msg_final" },
    })
    await (hub as any).dispatch({
      id: "ev_final_done",
      type: "session.execution.succeeded",
      location: { directory: workspace },
      data: { sessionID: "ses_1" },
    })
    await tick(20)

    expect(first.finished).toBe(true)
    expect(first.status).toBe("done")
    const result = sentCards.find((card) => (card.header as any)?.title?.content?.includes("🟢"))
    expect(result).toBeDefined()
    expect(JSON.stringify(result)).toContain("最终结果已整理完毕")
    expect(JSON.stringify(result)).not.toContain("我先等子任务完成")
  })

  test("开启通知后在过程卡上显示 ⚪ 子任务运行中且不发送完成卡", async () => {
    const { hub, sentCards } = makeHub({ config: { subagentRunning: true } })
    await startRun(hub)
    await (hub as any).dispatch({
      id: "ev_wait_text",
      type: "session.text.delta",
      location: { directory: workspace },
      data: { sessionID: "ses_1", delta: "等待子任务结果。", assistantMessageID: "msg_pause" },
    })
    await (hub as any).dispatch(subagentJobEvent("ev_wait_job", "running"))
    await (hub as any).dispatch({
      id: "ev_wait_done",
      type: "session.execution.succeeded",
      location: { directory: workspace },
      data: { sessionID: "ses_1" },
    })
    await tick(20)

    const card = (hub as any).progress.get("ses_1").card as ProgressCard
    expect(card.finished).toBe(false)
    expect(card.waitingForSubagent).toBe(true)
    const shown = sentCards.some((item) => {
      const title = (item.header as any)?.title?.content ?? ""
      return title.includes("🎯⚪") && title.includes("修复登录")
    })
    expect(shown).toBe(true)
    expect(JSON.stringify(sentCards)).toContain("等待子任务结果")
    expect(sentCards.some((item) => JSON.stringify(item).includes("🟢"))).toBe(false)
  })

  test("错过 job 事件时按 busy 状态识别仍在运行的子会话", async () => {
    const { hub, sentCards, listCalls } = makeHub({
      children: [
        {
          id: "ses_child",
          parentID: "ses_1",
          title: "子任务",
          location: { directory: workspace },
          time: { busy: 10, idle: 0 },
        },
      ],
    })
    await startRun(hub)
    await (hub as any).dispatch({
      id: "ev_fallback_done",
      type: "session.execution.succeeded",
      location: { directory: workspace },
      data: { sessionID: "ses_1" },
    })
    await tick(20)

    const card = (hub as any).progress.get("ses_1").card as ProgressCard
    expect(listCalls.some((call) => call.parentID === "ses_1")).toBe(true)
    expect(card.finished).toBe(false)
    expect(card.waitingForSubagent).toBe(true)
    expect(sentCards.some((item) => JSON.stringify(item).includes("🟢"))).toBe(false)
  })
})

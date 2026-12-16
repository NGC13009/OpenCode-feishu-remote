import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { DEFAULT_CONFIG, resetConfigCache } from "../src/config"
import type { FormView } from "../src/cards/events"
import { ProgressCard } from "../src/cards/progress"
import { Hub } from "../src/hub"
import { Sender } from "../src/feishu/sender"
import { DEFAULT_STATE, type RemoteState } from "../src/state"

const root = resolve(".temp", `hub-test-${crypto.randomUUID()}`)
const workspaceA = join(root, "a")
const workspaceB = join(root, "b")

beforeAll(() => {
  mkdirSync(workspaceA, { recursive: true })
  mkdirSync(workspaceB, { recursive: true })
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

function makeHub(ctx?: Record<string, any>, state: Partial<RemoteState> = {}): Hub {
  const hub = new Hub()
  const workspace = state.workspaceDirectory ?? ctx?.location?.directory
  ;(hub as any).state = { ...DEFAULT_STATE, workspaces: [], ...state, workspaceDirectory: workspace }
  if (ctx) (hub as any).locations.register(ctx)
  return hub
}

function formView(overrides: Partial<FormView> = {}): FormView {
  return {
    formID: "form_1",
    sessionID: "ses_1",
    sessionTitle: "修复登录",
    title: "确认参数",
    fields: [
      { key: "count", title: "数量", type: "number", required: true },
      { key: "ratio", title: "整数", type: "integer", required: false },
      { key: "ok", title: "确认", type: "boolean", required: false },
      { key: "name", title: "名称", type: "string", required: false },
      {
        key: "region",
        title: "区域",
        type: "multiselect",
        required: false,
        options: [
          { value: "cn", label: "华东" },
          { value: "us", label: "北美" },
        ],
      },
    ],
    answers: {},
    selections: {},
    isFocus: true,
    ...overrides,
  }
}

function contextHub() {
  const hub = makeHub({
    location: { directory: "E:/workspace" },
    session: {
      get: async () => ({ id: "ses_1", title: "修复登录", location: { directory: "E:/workspace" } }),
      context: async () => [
        { type: "user", text: "历史里的问题" },
        { type: "assistant", content: [{ type: "text", text: "历史里的回答" }] },
      ],
    },
  }, { focusSessionID: "ses_1", workspaceDirectory: "E:/workspace" })
  const sent: { card: Record<string, unknown> }[] = []
  const patches: { id: string; card: Record<string, unknown> }[] = []
  ;(hub as any).client = {
    sendCard: async (card: Record<string, unknown>) => {
      sent.push({ card })
      return `om_${sent.length}`
    },
    patchCard: async (id: string, card: Record<string, unknown>) => {
      patches.push({ id, card })
    },
    sendText: async () => undefined,
  }
  ;(hub as any).sender = new Sender(0)
  return { hub, sent, patches }
}

function seedProgress(hub: Hub, text: string): ProgressCard {
  const card = new ProgressCard("ses_1", { title: "修复登录", isFocus: true })
  card.appendText(text, "msg_1")
  card.messageID = "om_progress"
  ;(hub as any).progress.set("ses_1", {
    card,
    ready: true,
    suppressed: false,
    lastPatchAt: 0,
    sending: false,
    sendUUID: "uuid_progress",
  })
  return card
}

describe("交互卡片附带 AI 正文", () => {
  test("权限请求附带过程卡正文，并从过程卡移除重复内容", async () => {
    const { hub, sent, patches } = contextHub()
    seedProgress(hub, "我先运行测试确认当前状态。")

    await (hub as any).onPermissionAsked(
      { sessionID: "ses_1", id: "req_ctx", action: "shell", resources: ["bun test"] },
      hub.getConfig(),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(JSON.stringify(sent[0]?.card)).toContain("我先运行测试确认当前状态")
    expect(JSON.stringify(sent[0]?.card)).toContain("💬 AI 之前的回复")
    const patched = patches.at(-1)?.card
    expect(patched).toBeDefined()
    expect(JSON.stringify(patched)).not.toContain("我先运行测试确认当前状态")
  })

  test("提问前的正文过长时单独发送，提问卡只留指向提示", async () => {
    const { hub, sent, patches } = contextHub()
    const long = "这是一段很长的执行说明。".repeat(100)
    seedProgress(hub, long)

    await (hub as any).onFormCreated(
      {
        form: {
          id: "form_ctx",
          sessionID: "ses_1",
          title: "请确认",
          fields: [{ key: "q0", title: "任务", type: "string" }],
        },
      },
      hub.getConfig(),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))

    const contextCard = sent.find((item) => JSON.stringify(item.card).includes("💬 AI 回复"))
    expect(contextCard).toBeDefined()
    expect(JSON.stringify(contextCard?.card)).toContain("这是一段很长的执行说明")

    const question = sent.at(-1)?.card
    expect(JSON.stringify(question)).toContain("AI 之前的回复较长")
    expect(JSON.stringify(question)).toContain("已单独发送")

    const patched = patches.at(-1)?.card
    expect(patched).toBeDefined()
    expect(JSON.stringify(patched)).not.toContain("这是一段很长的执行说明")
  })

  test("通配符权限请求从过程卡工具输入还原执行指令，结算后仍保留", async () => {
    const { hub, sent, patches } = contextHub()
    const card = seedProgress(hub, "准备清理构建目录。")
    card.toolCalled("call_1", { command: "rm -rf .temp/build && bun test" })
    card.messageID = "om_progress"

    await (hub as any).onPermissionAsked(
      {
        sessionID: "ses_1",
        id: "req_wildcard",
        action: "shell",
        resources: ["*"],
        source: { type: "tool", messageID: "msg_1", id: "call_1" },
      },
      hub.getConfig(),
    )

    const sentText = JSON.stringify(sent[0]?.card)
    expect(sentText).toContain("权限范围")
    expect(sentText).toContain("AI 尝试执行的指令")
    expect(sentText).toContain("rm -rf .temp/build && bun test")

    await (hub as any).onPermissionReplied({ requestID: "req_wildcard", reply: "once" })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const settledText = JSON.stringify(patches.at(-1)?.card)
    expect(settledText).toContain("rm -rf .temp/build && bun test")
    expect(settledText).not.toContain('"a":"perm"')
  })

  test("过程卡未记录工具输入时从会话消息中查找通配符权限对应的工具调用", async () => {
    const { hub, sent } = contextHub()
    ;(hub as any).locations.register({
      location: { directory: "E:/workspace" },
      session: {
        get: async () => ({ id: "ses_1", title: "修复登录", location: { directory: "E:/workspace" } }),
        context: async () => [
          { type: "user", text: "执行清理" },
          {
            id: "msg_tool",
            type: "assistant",
            content: [
              {
                type: "tool",
                id: "call_ctx",
                name: "shell",
                state: { status: "running", input: { command: "Remove-Item -Recurse .temp/build" } },
              },
            ],
          },
        ],
      },
    })

    await (hub as any).onPermissionAsked(
      {
        sessionID: "ses_1",
        id: "req_wildcard_ctx",
        action: "shell",
        resources: ["*"],
        source: { type: "tool", messageID: "msg_tool", id: "call_ctx" },
      },
      hub.getConfig(),
    )

    const text = JSON.stringify(sent.at(-1)?.card)
    expect(text).toContain("AI 尝试执行的指令")
    expect(text).toContain("Remove-Item -Recurse .temp/build")
  })

  test("权限请求在发送卡片前就已登记，早期点击不会失效", async () => {
    const { hub } = contextHub()
    let duringSend: string | undefined
    ;(hub as any).client.sendCard = async () => {
      duringSend = (hub as any).permissionSession("req_early")
      return "om_perm_early"
    }

    await (hub as any).onPermissionAsked(
      { sessionID: "ses_1", id: "req_early", action: "external_directory", resources: ["C:/outside"] },
      hub.getConfig(),
    )

    expect(duringSend).toBe("ses_1")
    expect((hub as any).interactions.permission("req_early")?.messageID).toBe("om_perm_early")
  })

  test("提问卡在发送前已登记，卡片回调优先使用自带消息 ID", async () => {
    const { hub, patches } = contextHub()
    let duringSend: unknown
    ;(hub as any).client.sendCard = async () => {
      duringSend = (hub as any).interactions.form("form_early")
      // 模拟 sendCard 返回前用户就点了选项：此时登记里还没有 messageID。
      const result = await hub.handleCardAction({
        messageID: "om_from_callback",
        value: { a: "ft", f: "form_early", k: "q0", v: "排查" },
      } as any)
      expect(result.toast?.type).toBe("success")
      return "om_form_early"
    }

    await (hub as any).onFormCreated(
      {
        form: {
          id: "form_early",
          sessionID: "ses_1",
          title: "确认",
          fields: [{ key: "q0", title: "任务", type: "string", options: [{ value: "排查", label: "排查" }] }],
        },
      },
      hub.getConfig(),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(duringSend).toBeDefined()
    expect(patches.some((item) => item.id === "om_from_callback")).toBe(true)
    expect((hub as any).interactions.form("form_early")?.messageID).toBe("om_form_early")
  })

  test("权限回调自带的消息 ID 会先写入请求，结算卡能更新原消息", async () => {
    const replies: Record<string, any>[] = []
    const patches: { id: string; card: Record<string, unknown> }[] = []
    const hub = makeHub({
      location: { directory: "E:/workspace" },
      session: { get: async () => ({ id: "ses_1", title: "修复登录", location: { directory: "E:/workspace" } }) },
      permission: { reply: async (input: Record<string, any>) => { replies.push(input) } },
    }, { focusSessionID: "ses_1", workspaceDirectory: "E:/workspace" })
    ;(hub as any).client = {
      patchCard: async (id: string, card: Record<string, unknown>) => { patches.push({ id, card }) },
      sendText: async () => undefined,
    }
    ;(hub as any).sender = new Sender(0)
    ;(hub as any).interactions.trackPermission({ id: "req_cb", sessionID: "ses_1" })

    const result = await hub.handleCardAction({
      messageID: "om_perm_callback",
      value: { a: "perm", r: "req_cb", d: "once" },
    } as any)
    expect(result.toast?.type).toBe("success")
    expect((hub as any).interactions.permission("req_cb")?.messageID).toBe("om_perm_callback")

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(replies).toEqual([{ sessionID: "ses_1", requestID: "req_cb", decision: "once" }])

    // 发送流程尚未回填 messageID 时，结算也必须落在回调自带的原卡片上。
    await (hub as any).onPermissionReplied({ requestID: "req_cb", reply: "once" })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(patches[0]?.id).toBe("om_perm_callback")
  })

  test("权限结算保留原始内容，只移除操作按钮", async () => {
    const { hub, patches } = contextHub()
    await (hub as any).onPermissionAsked(
      { sessionID: "ses_1", id: "req_settle", action: "shell", resources: ["bun test"] },
      hub.getConfig(),
    )
    await (hub as any).onPermissionReplied({ requestID: "req_settle", reply: "once" })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const card = patches.at(-1)?.card
    expect(card).toBeDefined()
    expect((card?.header as any)?.title?.content).toBe("🎯⚪ · 修复登录")
    const text = JSON.stringify(card)
    expect(text).toContain("🎯 焦点 · ⚪ 已允许一次")
    expect(text).toContain("bun test")
    expect(text).not.toContain('"a":"perm"')
    expect(text).not.toContain('"a":"cancel"')
  })

  test("提交按钮在登记回填前也能用回调消息 ID 结算", async () => {
    const patches: { id: string; card: Record<string, unknown> }[] = []
    const hub = makeHub({
      location: { directory: "E:/workspace" },
      session: {
        get: async () => ({ id: "ses_1", title: "修复登录", location: { directory: "E:/workspace" } }),
        form: { reply: async () => {} },
      },
    }, { focusSessionID: "ses_1", workspaceDirectory: "E:/workspace" })
    ;(hub as any).client = {
      patchCard: async (id: string, card: Record<string, unknown>) => { patches.push({ id, card }) },
      sendText: async () => undefined,
    }
    ;(hub as any).sender = new Sender(0)
    const view = formView({
      fields: [{ key: "q0", title: "任务", type: "string", required: false }],
      selections: { q0: ["排查"] },
    })
    ;(hub as any).formViews.set(view.formID, view)

    const result = await hub.handleCardAction({
      messageID: "om_submit_callback",
      value: { a: "fs", f: view.formID },
    } as any)
    expect(result.toast?.type).toBe("success")

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(patches.some((item) => item.id === "om_submit_callback")).toBe(true)
  })
})

describe("会话列表与引用", () => {
  test("会话列表补齐标题与工作区并标记执行中", async () => {
    const hub = makeHub({
      location: { directory: "E:/workspace" },
      session: {
        list: async () => ({
          data: [
            { id: "ses_1", title: "  修复登录  ", location: { directory: "E:/p" }, agent: "build", time: { busy: 100, idle: 50 } },
            { id: "ses_2", title: "", time: { busy: 100, idle: 200 } },
          ],
          cursor: { next: "c2" },
        }),
      },
    }, { workspaceDirectory: "E:/workspace" })

    const sessions = await hub.listSessions(0)
    expect(sessions).toHaveLength(2)
    expect(sessions[0]).toMatchObject({
      id: "ses_1",
      title: "修复登录",
      directory: "E:/p",
      agent: "build",
      busy: true,
    })
    expect(sessions[1]?.id).toBe("ses_2")
    expect(sessions[1]?.title).toBe("ses_2")
    expect(sessions[1]?.directory).toBe("E:/workspace")
    expect(sessions[1]?.busy).toBe(false)
  })

  test("翻页时按游标读取，并按总数截断最后一页", async () => {
    const calls: Record<string, any>[] = []
    const all = Array.from({ length: 15 }, (_, index) => ({ id: `ses_${index + 1}` }))
    const hub = makeHub({
      location: { directory: "E:/workspace" },
      session: {
        list: async (args: Record<string, any>) => {
          calls.push(args)
          if (args.limit === 500) return { data: all, cursor: { next: "ghost" } }
          if (!args.cursor) return { data: all.slice(0, 10), cursor: { next: "c2", previous: "p1" } }
          return { data: all.slice(10), cursor: { next: "ghost", previous: "p2" } }
        },
      },
    }, { workspaceDirectory: "E:/workspace" })

    const first = await (hub as any).fetchSessionPage(0)
    expect(first.total).toBe(15)
    expect(first.page).toBe(0)
    expect(first.next).toBe("c2")
    expect(first.previous).toBeUndefined()

    const second = await (hub as any).fetchSessionPage(1)
    expect(second.page).toBe(1)
    expect(second.previous).toBe("p2")
    expect(second.next).toBeUndefined()
    expect(second.sessions.map((session: any) => session.id)).toEqual([
      "ses_11", "ses_12", "ses_13", "ses_14", "ses_15",
    ])
    expect(calls.some((args) => args.limit === 10 && args.cursor === "c2")).toBe(true)
  })

  test("请求页码超过总页数时取最后一页", async () => {
    const all = Array.from({ length: 15 }, (_, index) => ({ id: `ses_${index + 1}` }))
    const hub = makeHub({
      location: { directory: "E:/workspace" },
      session: {
        list: async (args: Record<string, any>) => {
          if (args.limit === 500) return { data: all, cursor: {} }
          if (!args.cursor) return { data: all.slice(0, 10), cursor: { next: "c2" } }
          return { data: all.slice(10), cursor: { previous: "p2" } }
        },
      },
    }, { workspaceDirectory: "E:/workspace" })

    const page = await (hub as any).fetchSessionPage(9)
    expect(page.page).toBe(1)
    expect(page.sessions).toHaveLength(5)
  })

  test("all 模式不按工作区过滤，也不要求先设置工作区", async () => {
    const calls: Record<string, any>[] = []
    const hub = makeHub({
      location: { directory: "E:/workspace" },
      session: {
        list: async (args: Record<string, any>) => {
          calls.push(args)
          return {
            data: [
              { id: "ses_1", title: "A", location: { directory: "E:/a" } },
              { id: "ses_2", title: "B", location: { directory: "E:/b" } },
            ],
            cursor: {},
          }
        },
      },
    })

    const page = await (hub as any).fetchSessionPage(0, true)

    expect(page.directory).toBeUndefined()
    expect(page.sessions.map((session: any) => session.directory)).toEqual(["E:/a", "E:/b"])
    expect(calls.every((args) => args.directory === undefined)).toBe(true)
  })

  test("按会话 ID、序号与标题解析引用", async () => {
    const hub = makeHub({
      location: { directory: "E:/workspace" },
      session: {
        list: async () => ({
          data: [
            { id: "ses_a", title: "修复登录" },
            { id: "ses_b", title: "更新文档" },
          ],
          cursor: {},
        }),
      },
    }, { workspaceDirectory: "E:/workspace" })
    await hub.listSessions(0)

    expect(hub.resolveSessionRef("ses_custom")).toBe("ses_custom")
    expect(hub.resolveSessionRef("2")).toBe("ses_b")
    expect(hub.resolveSessionRef("登录")).toBe("ses_a")
    expect(hub.resolveSessionRef("0")).toBeUndefined()
    expect(hub.resolveSessionRef("  ")).toBeUndefined()
  })
})

describe("工作区", () => {
  test("工作区列表去重并缓存 30 秒", async () => {
    let listed = 0
    const hub = makeHub({
      location: { directory: "E:/a" },
      session: {
        list: async () => {
          listed += 1
          if (listed > 1) throw new Error("不应重复读取会话")
          return {
            data: [
              { id: "ses_1", location: { directory: "E:/d" } },
              { id: "ses_2", location: { directory: "E:/b" } },
            ],
          }
        },
      },
    }, { workspaces: ["E:/b", "E:/a"], workspaceDirectory: "E:/c" })

    expect(await hub.listWorkspaces()).toEqual(["E:/a", "E:/b", "E:/c", "E:/d"])
    expect(await hub.listWorkspaces()).toEqual(["E:/a", "E:/b", "E:/c", "E:/d"])
    expect(listed).toBe(1)
  })

  test("工作区按最近会话活跃时间倒序，同活跃时间按路径排序", async () => {
    const hub = makeHub({
      location: { directory: "E:/loaded" },
      session: {
        list: async () => ({
          data: [
            { id: "ses_1", location: { directory: "E:/b" }, time: { updated: 300 } },
            { id: "ses_2", location: { directory: "E:/c" }, time: { updated: 500 } },
            { id: "ses_3", location: { directory: "E:/b" }, time: { updated: 100 } },
            { id: "ses_4", location: { directory: "E:/a" } },
          ],
          cursor: {},
        }),
      },
    }, { workspaces: ["E:/z", "E:/a"], workspaceDirectory: "E:/loaded" })

    expect(await hub.listWorkspaces()).toEqual(["E:/c", "E:/b", "E:/a", "E:/loaded", "E:/z"])
  })

  test("手动添加工作区会去重", async () => {
    const hub = makeHub(undefined, { workspaces: [workspaceA] })

    await hub.addWorkspace(workspaceA)
    expect(hub.getState().workspaces).toEqual([workspaceA])

    await hub.addWorkspace(workspaceB)
    expect(hub.getState().workspaces).toEqual([workspaceA, workspaceB])
  })

  test("新建会话会去掉标题两端空白并设为焦点", async () => {
    const created: Record<string, any>[] = []
    const hub = makeHub({
      location: { directory: "E:/workspace" },
      session: {
        create: async (args: Record<string, any>) => {
          created.push(args)
          return { id: "ses_new", title: args.title, location: { directory: args.location.directory } }
        },
        get: async ({ sessionID }: { sessionID: string }) => ({
          id: sessionID,
          title: "新会话",
          location: { directory: "E:/workspace" },
        }),
      },
    }, { workspaceDirectory: "E:/workspace" })

    const sessionID = await hub.createSession("  标题  ")
    expect(sessionID).toBe("ses_new")
    expect(created[0]?.title).toBe("标题")
    expect(hub.focusSessionID()).toBe("ses_new")
  })
})

describe("模型切换", () => {
  const catalog = [
    { id: "deepseek", providerID: "lbz", name: "DeepSeek V4", status: "active", enabled: true, limit: { context: 1_048_576 } },
    { id: "deepseek-v4-pro", providerID: "deepseek", name: "DeepSeek V4 Pro", status: "active", enabled: true },
    { id: "anthropic/claude-sonnet-4", providerID: "openrouter", name: "Claude Sonnet 4", status: "active", enabled: true },
  ]

  function modelHub(switchModel: (args: Record<string, any>) => Promise<void>) {
    return makeHub({
      location: { directory: "E:/workspace" },
      model: {
        list: async () => ({ data: catalog }),
      },
      session: {
        get: async ({ sessionID }: { sessionID: string }) => ({
          id: sessionID,
          location: { directory: "E:/workspace" },
          model: { providerID: "lbz", id: "deepseek" },
        }),
        switchModel,
      },
    }, { focusSessionID: "ses_1" })
  }

  test("没有焦点会话时拒绝切换模型", async () => {
    const hub = makeHub({ session: {} })
    await expect(hub.switchModel("lbz/deepseek")).rejects.toThrow("当前没有焦点会话")
  })

  test("完整 provider/model 直接切换", async () => {
    const switched: Record<string, any>[] = []
    const hub = modelHub(async (args) => {
      switched.push(args)
    })

    const model = await hub.switchModel("lbz/deepseek")
    expect(model.name).toBe("DeepSeek V4")
    expect(switched).toEqual([{ sessionID: "ses_1", model: { providerID: "lbz", id: "deepseek" } }])
  })

  test("模型 ID 唯一时自动补全 provider", async () => {
    const switched: Record<string, any>[] = []
    const hub = modelHub(async (args) => {
      switched.push(args)
    })

    await hub.switchModel("deepseek-v4-pro")
    expect(switched).toEqual([{ sessionID: "ses_1", model: { providerID: "deepseek", id: "deepseek-v4-pro" } }])
  })

  test("模型 ID 含斜杠时保留完整 ID", async () => {
    const switched: Record<string, any>[] = []
    const hub = modelHub(async (args) => {
      switched.push(args)
    })

    await hub.switchModel("openrouter/anthropic/claude-sonnet-4")
    expect(switched).toEqual([
      { sessionID: "ses_1", model: { providerID: "openrouter", id: "anthropic/claude-sonnet-4" } },
    ])
  })

  test("按列表序号切换", async () => {
    const switched: Record<string, any>[] = []
    const hub = modelHub(async (args) => {
      switched.push(args)
    })

    await hub.switchModel("3")
    expect(switched).toEqual([
      { sessionID: "ses_1", model: { providerID: "openrouter", id: "anthropic/claude-sonnet-4" } },
    ])
  })

  test("找不到模型时给出提示，不会尝试拆分猜测", async () => {
    const hub = modelHub(async () => {})
    await expect(hub.switchModel("no-such-model")).rejects.toThrow("找不到模型")
  })

  test("短名称命中多个模型时列出候选", async () => {
    const hub = modelHub(async () => {})
    await expect(hub.switchModel("deep")).rejects.toThrow("匹配多个")
  })
})

describe("回答表单", () => {
  test("按字段类型转换答案", async () => {
    const hub = makeHub()
    const view = formView()
    ;(hub as any).formViews.set(view.formID, view)

    await hub.answerField(view.formID, "count", "42")
    await hub.answerField(view.formID, "ratio", "7.9")
    await hub.answerField(view.formID, "ok", "yes")
    await hub.answerField(view.formID, "name", 5)

    expect(view.answers).toEqual({ count: 42, ratio: 7, ok: true, name: "5" })
  })

  test("未知字段与过期表单都给出明确错误", async () => {
    const hub = makeHub()
    const view = formView()
    ;(hub as any).formViews.set(view.formID, view)

    await expect(hub.answerField(view.formID, "missing", "x")).rejects.toThrow("未知字段：missing")
    await expect(hub.answerField("form_old", "count", 1)).rejects.toThrow("问题已过期")
  })

  test("输入模式提示只提醒时限，不重复会话与字段", () => {
    const hub = makeHub()
    const view = formView()
    ;(hub as any).formViews.set(view.formID, view)

    const notice = hub.inputModeNotice(view.formID)
    expect(notice).toContain("10 分钟")
    expect(notice).not.toContain("修复登录")
    expect(notice).not.toContain("名称")
  })

  test("表单不存在时不给输入模式提示", () => {
    const hub = makeHub()
    expect(hub.inputModeNotice("form_old")).toBeUndefined()
  })

  test("多选按钮在同一个值上切换选中状态", () => {
    const hub = makeHub()
    const view = formView()
    ;(hub as any).formViews.set(view.formID, view)

    hub.setSelection(view.formID, "region", "cn")
    expect(view.selections.region).toEqual(["cn"])

    hub.setSelection(view.formID, "region", "cn")
    expect(view.selections.region).toEqual([])
  })

  test("提交前把多选结果合并进答案，缺少必填项时返回字段名", async () => {
    const hub = makeHub()
    const view = formView({ selections: { region: ["cn", "us"] } })
    ;(hub as any).formViews.set(view.formID, view)

    expect(await hub.submitForm(view.formID)).toEqual({ ok: false, missing: ["数量"] })
    expect(view.answers.region).toEqual(["cn", "us"])
  })

  test("单选字段只保留最后一次选择", () => {
    const hub = makeHub()
    const view = formView({
      fields: [{
        key: "q0",
        title: "任务",
        type: "string",
        required: false,
        options: [
          { value: "写代码", label: "写代码" },
          { value: "排查", label: "排查" },
        ],
        custom: true,
      }],
    })
    ;(hub as any).formViews.set(view.formID, view)

    hub.setSelection(view.formID, "q0", "写代码")
    hub.setSelection(view.formID, "q0", "排查")
    expect(view.selections.q0).toEqual(["排查"])

    // 再次点击已选项保持选中，不会把必填项清空。
    hub.setSelection(view.formID, "q0", "排查")
    expect(view.selections.q0).toEqual(["排查"])
  })

  test("带选项的单选字段提交字符串而不是数组", async () => {
    const replies: Record<string, any>[] = []
    const hub = makeHub({
      location: { directory: "E:/workspace" },
      session: { form: { reply: async (args: Record<string, any>) => { replies.push(args) } } },
    })
    const view = formView({
      fields: [{
        key: "q0",
        title: "任务",
        type: "string",
        required: false,
        options: [{ value: "排查", label: "排查" }],
        custom: true,
      }],
      selections: { q0: ["排查"] },
    })
    ;(hub as any).formViews.set(view.formID, view)

    expect(await hub.submitForm(view.formID)).toEqual({ ok: true, missing: [] })
    expect(replies).toEqual([{ sessionID: "ses_1", formID: "form_1", answer: { q0: "排查" } }])
  })

  test("多选字段的自定义输入并入选择，提交时仍是数组", async () => {
    const replies: Record<string, any>[] = []
    const hub = makeHub({
      location: { directory: "E:/workspace" },
      session: { form: { reply: async (args: Record<string, any>) => { replies.push(args) } } },
    })
    const view = formView({ answers: { count: 3 }, selections: { region: ["cn"] } })
    ;(hub as any).formViews.set(view.formID, view)

    await hub.answerField(view.formID, "region", "自定义区域")
    expect(view.selections.region).toEqual(["cn", "自定义区域"])
    expect(view.answers.region).toBeUndefined()

    expect(await hub.submitForm(view.formID)).toEqual({ ok: true, missing: [] })
    expect(replies[0]?.answer).toEqual({ count: 3, region: ["cn", "自定义区域"] })
  })

  test("提交成功后把原提问卡置灰并禁用回答按钮", async () => {
    const patches: { id: string; card: Record<string, unknown> }[] = []
    const hub = makeHub({
      location: { directory: "E:/workspace" },
      session: { form: { reply: async () => {} } },
    })
    ;(hub as any).client = { patchCard: async (id: string, card: Record<string, unknown>) => { patches.push({ id, card }) } }
    const view = formView({ answers: { count: 3 }, selections: { region: ["cn"] } })
    ;(hub as any).formViews.set(view.formID, view)
    ;(hub as any).interactions.trackForm({ id: view.formID, sessionID: view.sessionID, messageID: "om_q" })

    expect(await hub.submitForm(view.formID)).toEqual({ ok: true, missing: [] })
    // 卡片回调里不能同步 patch：必须等应答帧写出后再发，否则飞书会回滚。
    expect(patches).toHaveLength(0)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(patches).toHaveLength(1)
    expect(patches[0]?.id).toBe("om_q")
    const card = JSON.stringify(patches[0]?.card)
    expect(card).toContain("⚪ 已回复")
    expect(card).toContain('"disabled":true')
    expect(card).toContain("✅ 华东")
  })

  test("必填项齐全时提交给会话并清理表单", async () => {
    const replies: Record<string, any>[] = []
    const hub = makeHub({
      location: { directory: "E:/workspace" },
      session: {
        form: {
          reply: async (args: Record<string, any>) => {
            replies.push(args)
          },
        },
      },
    })
    const view = formView({ answers: { count: 3 }, selections: { region: ["cn"] } })
    ;(hub as any).formViews.set(view.formID, view)

    expect(await hub.submitForm(view.formID)).toEqual({ ok: true, missing: [] })
    expect(replies).toEqual([
      { sessionID: "ses_1", formID: "form_1", answer: { count: 3, region: ["cn"] } },
    ])
    expect(hub.getForm(view.formID)).toBeUndefined()
  })
})

describe("焦点与指令", () => {
  test("切换焦点前确认会话存在", async () => {
    const hub = makeHub({
      location: { directory: workspaceA },
      session: {
        get: async ({ sessionID }: { sessionID: string }) => (
          sessionID === "ses_1" ? { id: "ses_1", title: "修复登录" } : undefined
        ),
      },
    })

    await expect(hub.setFocus("ses_missing")).rejects.toThrow("会话不存在")
    await hub.setFocus("ses_1")
    expect(hub.focusSessionID()).toBe("ses_1")
  })

  test("切换 agent 写入会话缓存", async () => {
    const switched: Record<string, any>[] = []
    const hub = makeHub({
      location: { directory: "E:/workspace" },
      session: {
        switchAgent: async (args: Record<string, any>) => {
          switched.push(args)
        },
      },
    }, { focusSessionID: "ses_1" })
    ;(hub as any).sessions.set("ses_1", { info: { id: "ses_1", agent: "build" }, at: Date.now() })

    await hub.switchAgent("plan")
    expect(switched).toEqual([{ sessionID: "ses_1", agent: "plan" }])
    expect((hub as any).sessions.get("ses_1").info.agent).toBe("plan")
  })

  test("/remove 删除焦点会话并清空焦点", async () => {
    const removed: string[] = []
    const hub = makeHub({
      location: { directory: workspaceA },
      session: {
        get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID, title: "修复登录", location: { directory: workspaceA } }),
        remove: async ({ sessionID }: { sessionID: string }) => {
          removed.push(sessionID)
        },
      },
    }, { focusSessionID: "ses_1" })
    ;(hub as any).sessions.set("ses_1", { info: { id: "ses_1", title: "修复登录" }, at: Date.now() })

    expect(await hub.removeFocusSession()).toEqual({ id: "ses_1", title: "修复登录" })
    expect(removed).toEqual(["ses_1"])
    expect(hub.focusSessionID()).toBeUndefined()
    expect((hub as any).sessions.has("ses_1")).toBe(false)
  })

  test("/remove 没有焦点时报错且不调用服务端", async () => {
    let called = 0
    const hub = makeHub({
      location: { directory: workspaceA },
      session: {
        remove: async () => {
          called += 1
        },
      },
    })

    await expect(hub.removeFocusSession()).rejects.toThrow("当前没有焦点会话")
    expect(called).toBe(0)
  })

  test("列出指令时按工作区缓存，查找时忽略大小写", async () => {
    let listed = 0
    const hub = makeHub({
      location: { directory: workspaceA },
      command: {
        list: async () => {
          listed += 1
          return { data: [{ name: "review", description: "审查改动" }] }
        },
      },
    })

    expect(await hub.listCommands()).toHaveLength(1)
    expect(await hub.listCommands()).toHaveLength(1)
    expect(listed).toBe(1)
    expect(await hub.findCommand("REVIEW")).toEqual({ name: "review", description: "审查改动" })
    expect(await hub.findCommand("missing")).toBeUndefined()
  })

  test("执行 OpenCode 指令需要焦点会话并记录最近指令", async () => {
    const commands: Record<string, any>[] = []
    const hub = makeHub({
      location: { directory: workspaceA },
      session: {
        get: async ({ sessionID }: { sessionID: string }) => ({
          id: sessionID,
          title: "修复登录",
          location: { directory: workspaceA },
        }),
        command: async (args: Record<string, any>) => {
          commands.push(args)
        },
      },
      command: { list: async () => ({ data: [{ name: "review", description: "审查改动" }] }) },
    })

    await expect(hub.runCommand("review", "--staged")).rejects.toThrow("当前没有焦点会话")

    ;(hub as any).state = { ...DEFAULT_STATE, focusSessionID: "ses_1", workspaces: [] }
    await hub.runCommand("review", "--staged")
    expect(commands).toEqual([{ sessionID: "ses_1", name: "review", text: "--staged" }])
    expect((hub as any).recentCommands).toEqual([
      { sessionID: "ses_1", text: "/review", at: expect.any(Number) },
    ])
  })
})

describe("状态与配置", () => {
  test("状态快照省略未设置的字段", () => {
    const hub = makeHub()
    expect(hub.status()).toEqual({ enabled: true, phase: "off" })

    ;(hub as any).state = { ...DEFAULT_STATE, focusSessionID: "ses_1", workspaceDirectory: "E:/workspace" }
    expect(hub.status()).toEqual({
      enabled: true,
      phase: "off",
      focusSessionID: "ses_1",
      workspaceDirectory: "E:/workspace",
    })
  })

  test("飞书侧思考开关覆盖行为配置文件", () => {
    const hub = makeHub(undefined, { thinking: false })
    expect(hub.getConfig().mirror.reasoning).toBe(false)
    expect(hub.getConfig().mirror.tools).toBe(DEFAULT_CONFIG.mirror.tools)

    ;(hub as any).state = { ...DEFAULT_STATE, workspaces: [] }
    expect(hub.getConfig().mirror.reasoning).toBe(DEFAULT_CONFIG.mirror.reasoning)
  })

  test("飞书侧开关覆盖过程卡、执行过程与自动展开", () => {
    const hub = makeHub(undefined, {
      progress: false,
      tools: false,
      thinkingExpanded: false,
      toolsExpanded: false,
    })
    const config = hub.getConfig()
    expect(config.progress.enabled).toBe(false)
    expect(config.mirror.tools).toBe("none")
    expect(config.mirror.reasoningExpanded).toBe(false)
    expect(config.mirror.toolsExpanded).toBe(false)
    expect(hub.cardOption("progress")).toEqual({ value: false, overridden: true })
    expect(hub.cardOption("tools")).toEqual({ value: false, overridden: true })
    expect(hub.cardOption("thinking")).toEqual({ value: DEFAULT_CONFIG.mirror.reasoning, overridden: false })
  })

  test("执行过程重新开启时不会沿用 none", () => {
    const hub = makeHub(undefined, { tools: true })
    expect(hub.getConfig().mirror.tools).toBe(DEFAULT_CONFIG.mirror.tools)
    expect(hub.cardOption("tools")).toEqual({ value: true, overridden: true })
  })

  test("setCardOption 写入状态文件，auto 清除覆盖", () => {
    const hub = makeHub()
    hub.setCardOption("progress", "off")
    expect(hub.cardOption("progress")).toEqual({ value: false, overridden: true })
    expect(hub.getConfig().progress.enabled).toBe(false)

    hub.setCardOption("progress", "auto")
    expect(hub.cardOption("progress")).toEqual({ value: DEFAULT_CONFIG.progress.enabled, overridden: false })
  })

  test("关闭时不处理卡片操作", async () => {
    const hub = makeHub(undefined, { enabled: false })
    const result = await hub.handleCardAction({ messageID: "om_1", chatID: "oc_1", value: { a: "help" } })
    expect(result.toast).toEqual({ type: "info", content: "飞书远程已关闭" })
  })

  test("非接收者本人的卡片操作被拒绝", async () => {
    const hub = makeHub(undefined, { enabled: true, receiverOpenId: "ou_owner" })
    const result = await hub.handleCardAction({
      messageID: "om_1",
      chatID: "oc_1",
      operatorOpenID: "ou_other",
      value: { a: "help" },
    })
    expect(result.toast).toEqual({ type: "error", content: "无权操作" })
  })

  test("接收者本人的未知操作交给回调路由", async () => {
    const hub = makeHub(undefined, { enabled: true, receiverOpenId: "ou_owner" })
    const result = await hub.handleCardAction({
      messageID: "om_1",
      chatID: "oc_1",
      operatorOpenID: "ou_owner",
      value: { a: "unknown" },
    })
    expect(result.toast).toEqual({ type: "info", content: "未知操作" })
  })
})

describe("推送范围", () => {
  function seedSessionProgress(hub: Hub, sessionID: string): void {
    const card = new ProgressCard(sessionID, { title: sessionID, isFocus: sessionID === hub.focusSessionID() })
    ;(hub as any).progress.set(sessionID, {
      card,
      ready: true,
      suppressed: false,
      lastPatchAt: 0,
      sending: false,
      sendUUID: `uuid_${sessionID}`,
    })
  }

  test("切到仅焦点时清掉非焦点进度与待处理交互", () => {
    const hub = makeHub(undefined, { focusSessionID: "ses_1" })
    seedSessionProgress(hub, "ses_1")
    seedSessionProgress(hub, "ses_2")
    ;(hub as any).interactions.trackPermission({ id: "req_2", sessionID: "ses_2" })
    ;(hub as any).dirty.add("ses_2")

    hub.setPushScope("focus")

    expect(hub.pushScope()).toEqual({ value: "focus", overridden: true })
    expect(hub.getConfig().mirror.sessions).toBe("focus")
    expect((hub as any).progress.has("ses_1")).toBe(true)
    expect((hub as any).progress.has("ses_2")).toBe(false)
    expect((hub as any).dirty.has("ses_2")).toBe(false)
    expect((hub as any).interactions.permission("req_2")).toBeUndefined()
  })

  test("auto 清除覆盖并丢弃被抑制的旧进度", () => {
    const hub = makeHub(undefined, { focusSessionID: "ses_1", mirrorSessions: "focus" })
    const card = new ProgressCard("ses_2", { title: "其他会话", isFocus: false })
    ;(hub as any).progress.set("ses_2", {
      card,
      ready: true,
      suppressed: true,
      lastPatchAt: 0,
      sending: false,
      sendUUID: "uuid_ses_2",
    })

    hub.setPushScope("auto")

    expect(hub.pushScope()).toEqual({ value: DEFAULT_CONFIG.mirror.sessions, overridden: false })
    expect((hub as any).progress.has("ses_2")).toBe(false)
  })

  test("sendHistory 读取焦点会话上下文并发送历史卡", async () => {
    const { hub, sent } = contextHub()

    await hub.sendHistory()

    expect(sent).toHaveLength(1)
    const text = JSON.stringify(sent[0]?.card)
    expect(text).toContain("历史里的问题")
    expect(text).toContain("历史里的回答")
    expect(text).toContain("📜 历史")
  })
})

describe("指令详情帮助", () => {
  test("sendHelp 按详情目标发送内置指令说明卡", async () => {
    const { hub, sent } = contextHub()
    ;(hub as any).listCommands = async () => []

    await hub.sendHelp({ name: "help", typed: "help" }, "card")

    expect(sent).toHaveLength(1)
    const text = JSON.stringify(sent[0]?.card)
    expect(text).toContain("❓ /card")
    expect(text).toContain("progress")
    expect(text).toContain("auto")
  })

  test("sendHelp 对 OpenCode 指令发送名称、说明与 /oc 提示", async () => {
    const { hub, sent } = contextHub()
    ;(hub as any).listCommands = async () => [{ name: "review", description: "review changes" }]

    await hub.sendHelp({ name: "help" }, "review")

    expect(sent).toHaveLength(1)
    const text = JSON.stringify(sent[0]?.card)
    expect(text).toContain("❓ /review")
    expect(text).toContain("review changes")
    expect(text).toContain("/oc")
  })
})

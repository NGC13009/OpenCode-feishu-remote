import { describe, expect, test } from "bun:test"
import { DEFAULT_CONFIG } from "../src/config"
import {
  assistantContextCards,
  cancelledCard,
  directoryBrowserCard,
  errorCard,
  modelsCard,
  permissionCard,
  planCard,
  questionCard,
  resultCard,
  resultCards,
  sessionsCard,
  statusCard,
  targetFailureCard,
  userMessageCard,
  workspaceConfirmCard,
  workspaceResultCard,
  workspacesCard,
  type FormView,
} from "../src/cards/events"
import { ACTION } from "../src/cards/actions"
import { buildCard, button, md } from "../src/cards/schema"

function bodyElements(card: Record<string, unknown>): Record<string, unknown>[] {
  const body = card.body as { elements?: Record<string, unknown>[] } | undefined
  return body?.elements ?? []
}

function buttons(card: Record<string, unknown>): Record<string, unknown>[] {
  const output: Record<string, unknown>[] = []
  const collect = (items: Record<string, unknown>[]): void => {
    for (const item of items) {
      if (item.tag === "button") {
        output.push(item)
        continue
      }
      if (!Array.isArray(item.columns)) continue
      for (const column of item.columns as Record<string, unknown>[]) {
        if (Array.isArray(column.elements)) collect(column.elements as Record<string, unknown>[])
      }
    }
  }
  collect(bodyElements(card))
  return output
}

describe("交互卡片", () => {
  test("权限卡是紫色并带三个决定按钮与取消按钮", () => {
    const card = permissionCard({
      requestID: "req_1",
      sessionID: "ses_1",
      sessionTitle: "修复登录",
      isFocus: true,
      action: "bash",
      resources: ["bun test"],
      message: "需要执行命令",
    })
    expect((card.header as any).template).toBe("purple")
    const items = buttons(card)
    expect(items).toHaveLength(4)
    expect(JSON.stringify(items[0]?.behaviors)).toContain("perm")
    expect(JSON.stringify(items[0]?.behaviors)).toContain("req_1")
    expect(JSON.stringify(items[3]?.behaviors)).toContain("cancel")
  })

  test("非焦点会话统一带对话气泡提示与切换按钮", () => {
    const card = permissionCard({
      requestID: "req_2",
      sessionID: "ses_2",
      sessionTitle: "另一个会话",
      isFocus: false,
      action: "edit",
      resources: [],
      directory: "E:/repo",
    })
    expect((card.header as any).title.content).toBe("💬🟣 · 另一个会话")
    const items = bodyElements(card)
    const footer = items.find((item) => JSON.stringify(item).includes("📂 工作区："))
    const text = JSON.stringify(footer)
    expect(text).toContain("💬 其他 · 🟣 权限请求")
    expect(text).toContain("📋 会话：另一个会话")
    expect(text).toContain("E:/repo")
    expect(text).toContain('"text_size":"notation"')
    const focusIndex = items.findIndex((item) => item.tag === "button" && JSON.stringify(item).includes("focus"))
    expect(items.indexOf(footer!)).toBeLessThan(focusIndex)
    const focusButtonText = JSON.stringify(buttons(card))
    expect(focusButtonText).toContain("切换到会话：另一个会话")
    expect(focusButtonText).toContain("ses_2")
  })

  test("权限卡展示具体路径与文件改动内容", () => {
    const card = permissionCard({
      requestID: "req_3",
      sessionID: "ses_1",
      sessionTitle: "修改登录",
      isFocus: true,
      action: "edit",
      resources: ["src/auth.ts"],
      message: "需要修改文件",
      metadata: {
        files: [
          {
            file: "src/auth.ts",
            patch: "@@ -1,2 +1,2 @@\n-const token = null\n+const token = readToken()\n console.log(token)",
            additions: 1,
            deletions: 1,
          },
        ],
      },
    })
    const text = JSON.stringify(bodyElements(card))
    expect(text).toContain("src/auth.ts")
    expect(text).toContain("路径")
    expect(text).toContain("说明")
    expect(text).toContain("需要修改文件")
    expect(text).toContain("改动内容")
    expect(text).toContain("+const token = readToken()")
  })

  test("权限卡用代码块完整展示 shell 命令", () => {
    const card = permissionCard({
      requestID: "req_4",
      sessionID: "ses_1",
      sessionTitle: "跑测试",
      isFocus: true,
      action: "shell",
      resources: ["bun test", "bun run typecheck"],
    })
    const text = JSON.stringify(bodyElements(card))
    expect(text).toContain("执行命令")
    expect(text).toContain("```shell")
    expect(text).toContain("bun test")
    expect(text).toContain("bun run typecheck")
  })

  test("权限卡遇到通配符时附上工具输入等细节", () => {
    const card = permissionCard({
      requestID: "req_5",
      sessionID: "ses_1",
      sessionTitle: "调用工具",
      isFocus: true,
      action: "github.create_issue",
      resources: ["*"],
      metadata: {
        input: { title: "修复登录", body: "token 为空" },
        server: "github",
      },
    })
    const text = JSON.stringify(bodyElements(card))
    expect(text).toContain("工具输入")
    expect(text).toContain("修复登录")
    expect(text).toContain("MCP 服务器")
    expect(text).toContain("github")
  })

  test("通配符权限卡展示权限范围与 AI 尝试执行的指令", () => {
    const card = permissionCard({
      requestID: "req_wildcard_cmd",
      sessionID: "ses_1",
      sessionTitle: "执行指令",
      isFocus: true,
      action: "shell",
      resources: ["*"],
      toolCall: {
        name: "bash",
        input: { command: "rm -rf .temp/build && bun test", description: "清理并测试" },
      },
    })
    const text = JSON.stringify(bodyElements(card))
    expect(text).toContain("权限范围")
    expect(text).toContain("通配符")
    expect(text).toContain("AI 尝试执行的指令")
    expect(text).toContain("```shell")
    expect(text).toContain("rm -rf .temp/build && bun test")
    expect(text).not.toContain("**命令**")
  })

  test("通配符权限卡的工具输入不是命令时以 JSON 代码块展示", () => {
    const card = permissionCard({
      requestID: "req_wildcard_tool",
      sessionID: "ses_1",
      sessionTitle: "自定义工具",
      isFocus: true,
      action: "custom.tool",
      resources: ["*"],
      toolCall: { name: "custom.tool", input: { target: "demo", count: 2 } },
    })
    const text = JSON.stringify(bodyElements(card))
    expect(text).toContain("权限范围")
    expect(text).toContain("```json")
    expect(text).toContain("target")
    expect(text).toContain("demo")
    expect(text).toContain("custom.tool")
  })

  test("权限卡把搜索类元数据补充为可读键值", () => {
    const card = permissionCard({
      requestID: "req_6",
      sessionID: "ses_1",
      sessionTitle: "搜索代码",
      isFocus: true,
      action: "glob",
      resources: ["*.ts"],
      metadata: { root: ".", path: "src", include: "*.ts", literal: true },
    })
    const text = JSON.stringify(bodyElements(card))
    expect(text).toContain("搜索条件")
    expect(text).toContain("根目录")
    expect(text).toContain("文件匹配")
    expect(text).toContain("按字面匹配")
  })

  test("权限结算后保留动作与改动内容，只移除操作按钮", () => {
    const view = {
      requestID: "req_settled",
      sessionID: "ses_1",
      sessionTitle: "修改登录",
      isFocus: true,
      action: "edit",
      resources: ["src/auth.ts"],
      message: "需要修改文件",
      metadata: {
        files: [{ file: "src/auth.ts", patch: "@@ -1 +1 @@\n-old\n+new" }],
      },
    }
    const card = permissionCard(view, "已允许一次")
    expect((card.header as any).template).toBe("grey")
    expect((card.header as any).title.content).toBe("🎯⚪ · 修改登录")
    expect(JSON.stringify(bodyElements(card))).toContain("🎯 焦点 · ⚪ 已允许一次")
    const text = JSON.stringify(bodyElements(card))
    expect(text).toContain("src/auth.ts")
    expect(text).toContain("改动内容")
    expect(text).toContain("+new")
    expect(text).not.toContain('"a":"perm"')
    expect(text).not.toContain('"a":"cancel"')
  })

  test("非焦点的已结算权限卡仍保留会话切换按钮", () => {
    const card = permissionCard({
      requestID: "req_settled_other",
      sessionID: "ses_2",
      sessionTitle: "另一个会话",
      isFocus: false,
      action: "shell",
      resources: ["bun test"],
    }, "已拒绝")
    const text = JSON.stringify(buttons(card))
    expect(text).toContain("切换到会话：另一个会话")
    expect(text).not.toContain('"a":"perm"')
  })

  test("权限卡在动作之前附带 AI 之前的正文", () => {
    const card = permissionCard({
      requestID: "req_ctx",
      sessionID: "ses_1",
      sessionTitle: "修复登录",
      isFocus: true,
      action: "shell",
      resources: ["bun test"],
      context: "我先运行测试确认当前状态，再决定如何修改。",
    })
    const items = bodyElements(card)
    expect(JSON.stringify(items[0])).toContain("💬 AI 之前的回复")
    expect(JSON.stringify(items[0])).toContain("我先运行测试确认当前状态")
    expect(JSON.stringify(items[1])).toContain("动作")
  })

  test("提问卡在题目之前附带 AI 正文，结算后仍保留", () => {
    const view: FormView = {
      formID: "form_ctx",
      sessionID: "ses_1",
      sessionTitle: "部署",
      title: "请确认部署参数",
      fields: [{ key: "region", title: "区域", type: "string", required: true }],
      answers: {},
      selections: {},
      isFocus: true,
      context: "我需要知道目标区域才能继续部署。",
    }
    for (const card of [questionCard(view), questionCard(view, "已回复")]) {
      const items = bodyElements(card)
      expect(JSON.stringify(items[0])).toContain("💬 AI 之前的回复")
      expect(JSON.stringify(items[0])).toContain("我需要知道目标区域")
      expect(JSON.stringify(items[1])).toContain("请确认部署参数")
    }
  })

  test("正文单独发送时交互卡只保留一行指向提示", () => {
    const card = permissionCard({
      requestID: "req_ctx_long",
      sessionID: "ses_1",
      sessionTitle: "修复登录",
      isFocus: true,
      action: "shell",
      resources: ["bun test"],
      contextSeparate: true,
    })
    const text = JSON.stringify(bodyElements(card)[0])
    expect(text).toContain("AI 之前的回复较长")
    expect(text).toContain("已单独发送")
  })

  test("AI 正文单独发送时按 maxChars 拆成多张卡片并带会话归属", () => {
    const config = { ...DEFAULT_CONFIG, result: { ...DEFAULT_CONFIG.result, maxChars: 100 } }
    const cards = assistantContextCards({
      sessionID: "ses_1",
      sessionTitle: "修复登录",
      isFocus: true,
      text: "a".repeat(250),
      config,
      directory: "E:/repo",
    })

    expect(cards).toHaveLength(3)
    expect((cards[0]?.header as any).title.content).toBe("🎯💬 · 修复登录 · 1/3")
    expect((cards[2]?.header as any).title.content).toBe("🎯💬 · 修复登录 · 3/3")
    for (const card of cards) {
      const footer = bodyElements(card).find((element) => JSON.stringify(element).includes("📂 工作区："))
      expect(JSON.stringify(footer)).toContain("🎯 焦点 · 💬 AI 回复")
      expect(JSON.stringify(footer)).toContain("📋 会话：修复登录")
      expect(JSON.stringify(footer)).toContain("E:/repo")
    }
  })

  test("非焦点的结果类卡片使用对话气泡前缀", () => {
    const usage = { durationMs: 1000 }
    const config = DEFAULT_CONFIG
    const cards: { title: string; footer: string; card: Record<string, unknown> }[] = [
      {
        title: "💬🟢 · 另一个会话",
        footer: "💬 其他 · 🟢 完成",
        card: resultCard({ sessionID: "ses_2", sessionTitle: "另一个会话", isFocus: false, text: "结果", config, usage }),
      },
      {
        title: "💬🟠 · 另一个会话",
        footer: "💬 其他 · 🟠 计划完成",
        card: planCard({ sessionID: "ses_2", sessionTitle: "另一个会话", isFocus: false, text: "计划", config, usage }),
      },
      {
        title: "💬🔴 · 另一个会话",
        footer: "💬 其他 · 🔴 出错",
        card: errorCard({ sessionID: "ses_2", sessionTitle: "另一个会话", isFocus: false, message: "错误" }),
      },
      {
        title: "💬⚪ · 另一个会话",
        footer: "💬 其他 · ⚪ 已取消",
        card: cancelledCard({ sessionID: "ses_2", sessionTitle: "另一个会话", isFocus: false, reason: "user" }),
      },
    ]
    for (const item of cards) {
      expect((item.card.header as any).title.content).toBe(item.title)
      expect(JSON.stringify(bodyElements(item.card))).toContain(item.footer)
      const text = JSON.stringify(buttons(item.card))
      expect(text).toContain("切换到会话：另一个会话")
      expect(text).toContain("ses_2")
    }
  })

  test("焦点会话的结果类卡片不提供切换按钮", () => {
    const card = resultCard({
      sessionID: "ses_1",
      sessionTitle: "当前会话",
      isFocus: true,
      text: "结果",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
    })
    expect(JSON.stringify(buttons(card))).not.toContain("切换到")
  })

  test("会话卡片统一用会话范围 · 状态 · 标题，并在底部附工作区", () => {
    const usage = { durationMs: 1000 }
    const config = DEFAULT_CONFIG
    const directory = "E:/repo"
    const focus = { sessionID: "ses_1", sessionTitle: "当前会话", isFocus: true, directory }
    const view: FormView = {
      formID: "form_9",
      sessionID: "ses_1",
      sessionTitle: "当前会话",
      directory,
      title: "请确认",
      fields: [],
      answers: {},
      selections: {},
      isFocus: true,
    }
    const cases: { title: string; footer: string; card: Record<string, unknown> }[] = [
      {
        title: "🎯🟣 · 当前会话",
        footer: "🎯 焦点 · 🟣 权限请求",
        card: permissionCard({ ...focus, requestID: "req_9", action: "bash", resources: [] }),
      },
      { title: "🎯⌨️ · 当前会话", footer: "🎯 焦点 · ⌨️ 需要回答", card: questionCard(view) },
      {
        title: "🎯🟢 · 当前会话",
        footer: "🎯 焦点 · 🟢 完成",
        card: resultCard({ ...focus, text: "结果", config, usage }),
      },
      {
        title: "🎯🟠 · 当前会话",
        footer: "🎯 焦点 · 🟠 计划完成",
        card: planCard({ ...focus, text: "计划", config, usage }),
      },
      { title: "🎯🔴 · 当前会话", footer: "🎯 焦点 · 🔴 出错", card: errorCard({ ...focus, message: "错误" }) },
      { title: "🎯⚪ · 当前会话", footer: "🎯 焦点 · ⚪ 已取消", card: cancelledCard({ ...focus, reason: "user" }) },
      {
        title: "🎯🎤 · 当前会话",
        footer: "🎯 焦点 · 🎤 用户输入",
        card: userMessageCard({ ...focus, text: "输入", files: [] }),
      },
    ]
    for (const item of cases) {
      expect((item.card.header as any).title.content).toBe(item.title)
      const footer = bodyElements(item.card).find((element) => JSON.stringify(element).includes("📂 工作区："))
      const text = JSON.stringify(footer)
      expect(text).toContain(item.footer)
      expect(text).toContain("📋 会话：当前会话")
      expect(text).toContain(directory)
      expect(text).toContain('"text_size":"notation"')
    }
  })

  test("文本字段给出输入按钮，布尔字段给出是/否", () => {
    const view: FormView = {
      formID: "form_1",
      sessionID: "ses_1",
      sessionTitle: "部署",
      title: "请确认部署参数",
      fields: [
        { key: "region", title: "区域", type: "string", required: true },
        { key: "confirm", title: "确认", type: "boolean", required: true },
      ],
      answers: {},
      selections: {},
      isFocus: true,
    }
    const card = questionCard(view)
    expect((card.header as any).template).toBe("yellow")
    expect((card.header as any).title.content).toBe("🎯⌨️ · 部署")
    expect(JSON.stringify(bodyElements(card))).toContain("🎯 焦点 · ⌨️ 需要回答")
    const items = buttons(card)
    expect(JSON.stringify(items)).toContain("fi")
    expect(items.some((item) => JSON.stringify(item.text).includes("是"))).toBe(true)
    expect(items.some((item) => JSON.stringify(item.text).includes("否"))).toBe(true)
    expect(JSON.stringify(items)).toContain("fs")
  })

  test("回答后的提问卡先显示问题再显示答案，且只有一个提交按钮", () => {
    const view: FormView = {
      formID: "form_order",
      sessionID: "ses_1",
      sessionTitle: "顺序",
      title: "Questions",
      fields: [
        {
          key: "q0",
          title: "故事氛围",
          type: "string",
          required: false,
          description: "刚才这段鬼故事的氛围如何？",
          options: [{ value: "good", label: "很到位" }],
          custom: true,
        },
        {
          key: "q1",
          title: "权限测试",
          type: "multiselect",
          required: false,
          description: "接下来希望我按哪些方式触发权限申请？",
          options: [
            { value: "a", label: "读取配置" },
            { value: "b", label: "执行命令" },
          ],
          custom: true,
        },
      ],
      answers: { q0: "good", q1: ["a"] },
      selections: {},
      isFocus: true,
    }
    const card = questionCard(view)
    const body = bodyElements(card)
    const answered = body
      .map((item) => String((item as any).content ?? ""))
      .find((text) => text.includes("刚才这段鬼故事的氛围如何？"))
    expect(answered).toBe("刚才这段鬼故事的氛围如何？\n故事氛围：✅ 很到位")

    // 多选只记录选择，不再出现每个字段自己的确认按钮。
    expect(JSON.stringify(card)).not.toContain("确认本项")
    const submits = buttons(card).filter((item) => JSON.stringify(item.behaviors).includes('"a":"fs"'))
    expect(submits).toHaveLength(1)
    expect((submits[0]?.text as any)?.content).toBe("提交回答")
  })

  test("带选项的字段保留选项按钮，并提供自定义输入", () => {
    const view: FormView = {
      formID: "form_3",
      sessionID: "ses_1",
      sessionTitle: "测试提问",
      title: "选择任务",
      fields: [
        {
          key: "q0",
          title: "任务",
          type: "string",
          required: false,
          custom: true,
          options: [
            { value: "写代码", label: "写代码" },
            { value: "排查", label: "排查" },
          ],
        },
        {
          key: "q1",
          title: "检查项",
          type: "multiselect",
          required: false,
          custom: true,
          options: [
            { value: "Diff", label: "Diff" },
            { value: "Subagent", label: "Subagent" },
          ],
        },
      ],
      answers: {},
      selections: { q1: ["Diff", "自定义项"] },
      isFocus: true,
    }
    const card = questionCard(view)
    const items = JSON.stringify(buttons(card))

    expect(items).toContain("写代码")
    expect(items).toContain("自定义回答")
    expect(items).toContain("自定义选项")
    expect(items).toContain("fs")
    expect(JSON.stringify(bodyElements(card))).toContain("自定义：自定义项")
  })

  test("已结束的提问卡变灰，回答按钮禁用但保留会话切换", () => {
    const view: FormView = {
      formID: "form_4",
      sessionID: "ses_2",
      sessionTitle: "测试提问",
      title: "选择任务",
      fields: [
        {
          key: "q0",
          title: "任务",
          type: "string",
          required: false,
          custom: true,
          options: [
            { value: "写代码", label: "写代码" },
            { value: "排查", label: "排查" },
          ],
        },
        { key: "q1", title: "备注", type: "boolean", required: false },
      ],
      answers: { q0: "写代码" },
      selections: {},
      isFocus: false,
    }
    const card = questionCard(view, "已回复")
    expect((card.header as any).template).toBe("grey")
    expect((card.header as any).title.content).toBe("💬⚪ · 测试提问")
    expect(JSON.stringify(bodyElements(card))).toContain("💬 其他 · ⚪ 已回复")

    const items = buttons(card)
    expect(JSON.stringify(items)).toContain('"disabled":true')
    const focus = items.find((item) => JSON.stringify(item).includes('"a":"focus"'))
    expect(focus).toBeDefined()
    expect(focus?.disabled).toBeUndefined()
    expect(JSON.stringify(bodyElements(card))).toContain("✅ 写代码")
  })

  test("非焦点的提问卡带切换按钮", () => {
    const view: FormView = {
      formID: "form_2",
      sessionID: "ses_2",
      sessionTitle: "部署",
      title: "请确认部署参数",
      fields: [],
      answers: {},
      selections: {},
      isFocus: false,
    }
    const text = JSON.stringify(buttons(questionCard(view)))
    expect(text).toContain("切换到会话：部署")
    expect(text).toContain("ses_2")
  })

  test("会话列表按钮携带会话 ID，并只显示可用的翻页按钮", () => {
    const card = sessionsCard({
      sessions: [{ id: "ses_9", title: "会话", directory: "E:/p", agent: "build" }],
      focusSessionID: undefined,
      page: 0,
      total: 15,
      hasPrevious: false,
      hasNext: true,
    })
    const text = JSON.stringify(buttons(card))
    expect(text).toContain("ses_9")
    expect(text).toContain("切换到")
    expect(text).toContain("下一页")
    expect(text).not.toContain("上一页")
    expect(text).toContain("sp")
    expect(JSON.stringify(card)).toContain("1. 会话")
    expect(JSON.stringify(card)).toContain("第 1 / 2 页")
    expect(JSON.stringify(card)).toContain("共 15 个会话")
  })

  test("列表行把切换按钮与会话内容放在同一行", () => {
    const card = sessionsCard({
      sessions: [{ id: "ses_9", title: "会话", directory: "E:/p" }],
      page: 0,
      total: 1,
      hasPrevious: false,
      hasNext: false,
    })
    const row = bodyElements(card).find((item) => item.tag === "column_set") as Record<string, unknown>
    const columns = row.columns as Record<string, unknown>[]
    expect(columns).toHaveLength(2)
    expect((columns[0]?.elements as Record<string, unknown>[])[0]?.tag).toBe("button")
    expect((columns[1]?.elements as Record<string, unknown>[])[0]?.tag).toBe("markdown")
  })

  test("模型列表：最近使用优先标记、序号连续、当前模型置灰", () => {
    const models = Array.from({ length: 12 }, (_, index) => ({
      providerID: "p",
      id: `m${index + 1}`,
      name: `Model ${index + 1}`,
      context: 1024,
    }))
    const card = modelsCard({
      models,
      current: { providerID: "p", id: "m1" },
      recent: [{ providerID: "p", id: "m2" }],
      page: 0,
    })
    const text = JSON.stringify(card)
    expect(text).toContain("第 1 / 2 页")
    expect(text).toContain("共 12 个可用模型")
    expect(text).toContain("1. `p/m1`")
    expect(text).toContain("2. `p/m2` 🕘")
    expect(text).toContain("当前已在该模型")
    expect(text).toContain("上下文 1,024")
    const items = buttons(card)
    const current = items.find((item) => JSON.stringify(item).includes("m1"))
    expect(current?.disabled).toBe(true)
    expect(JSON.stringify(items)).toContain("下一页")
    expect(JSON.stringify(items)).not.toContain("上一页")
  })

  test("模型列表最后一页只给上一页，序号按完整列表继续", () => {
    const models = Array.from({ length: 12 }, (_, index) => ({
      providerID: "p",
      id: `m${index + 1}`,
      name: `Model ${index + 1}`,
    }))
    const card = modelsCard({ models, recent: [], page: 1 })
    const text = JSON.stringify(card)
    expect(text).toContain("第 2 / 2 页")
    expect(text).toContain("11. `p/m11`")
    expect(text).toContain("12. `p/m12`")
    expect(text).not.toContain("1. `p/m1`")
    const items = JSON.stringify(buttons(card))
    expect(items).toContain("上一页")
    expect(items).not.toContain("下一页")
  })

  test("模型列表为空时给出说明", () => {
    const card = modelsCard({ models: [], recent: [], page: 0 })
    expect(JSON.stringify(card)).toContain("当前没有可用模型")
  })

  test("会话列表标注范围：全部项目或当前工作区", () => {
    const all = sessionsCard({ sessions: [], page: 0, total: 0, hasPrevious: false, hasNext: false, all: true })
    expect(JSON.stringify(all)).toContain("范围：全部项目")

    const scoped = sessionsCard({ sessions: [], page: 0, total: 0, hasPrevious: false, hasNext: false, workspace: "E:/repo" })
    expect(JSON.stringify(scoped)).toContain("范围：`E:/repo`")

    const fallback = sessionsCard({ sessions: [], page: 0, total: 0, hasPrevious: false, hasNext: false })
    expect(JSON.stringify(fallback)).toContain("范围：当前工作区")
  })

  test("焦点会话与工作区列表一致：带对勾的置灰按钮，正文不再重复勾选", () => {
    const card = sessionsCard({
      sessions: [
        { id: "ses_1", title: "焦点会话", directory: "E:/p" },
        { id: "ses_2", title: "其他会话", directory: "E:/p" },
      ],
      focusSessionID: "ses_1",
      page: 0,
      total: 2,
      hasPrevious: false,
      hasNext: false,
    })
    const items = buttons(card)
    expect(items[0]?.text).toEqual({ tag: "plain_text", content: "✅ 已选择" })
    expect(items[0]?.disabled).toBe(true)
    expect((items[0]?.disabled_tips as any)?.content).toContain("当前已在该会话")
    expect(items[1]?.text).toEqual({ tag: "plain_text", content: "切换到" })
    expect(items[1]?.disabled).toBeUndefined()
    const text = JSON.stringify(bodyElements(card))
    expect(text).toContain("1. 焦点会话")
    expect(text).not.toContain("✅ 焦点会话")
  })

  test("会话列表中间页同时显示上一页与下一页", () => {
    const card = sessionsCard({
      sessions: [],
      page: 2,
      total: 25,
      hasPrevious: true,
      hasNext: true,
    })
    const text = JSON.stringify(buttons(card))
    expect(text).toContain("上一页")
    expect(text).toContain("下一页")
    expect(JSON.stringify(card)).toContain("第 3 / 3 页")
  })

  test("目录浏览器把子目录做成按钮，下一步只进入确认", () => {
    const card = directoryBrowserCard({
      directory: "E:/repo",
      parent: "E:/",
      entries: [
        { name: "src", path: "E:/repo/src" },
        { name: "test", path: "E:/repo/test" },
      ],
      total: 2,
      truncated: false,
      workspace: "E:/repo",
    })
    const items = buttons(card)
    const text = JSON.stringify(items)
    expect(text).toContain("E:/")
    expect(text).toContain("E:/repo/src")
    expect(text).toContain("E:/repo/test")
    expect(text).toContain("dn")
    expect(text).toContain("dc")
    expect(text).not.toContain("don")
    expect(text).toContain("下一步：确认此目录")
    expect(JSON.stringify(card)).toContain("不会切换工作区或新建会话")
  })

  test("目录截断时提示剩余数量", () => {
    const card = directoryBrowserCard({
      directory: "E:/repo",
      entries: [{ name: "src", path: "E:/repo/src" }],
      total: 15,
      truncated: true,
    })
    expect(JSON.stringify(card)).toContain("还有 14 个目录未展示")
  })

  test("确认卡片展示历史会话与新建入口", () => {
    const card = workspaceConfirmCard({
      directory: "E:/repo",
      workspace: "E:/other",
      total: 3,
      recent: [{ id: "ses_1", title: "修复登录", directory: "E:/repo" }],
    })
    const text = JSON.stringify(card)
    expect(text).toContain("该目录已有 3 个会话")
    expect(text).toContain("E:/other")
    expect(text).toContain("dos")
    expect(text).toContain("don")
    expect(text).toContain("db")
    expect(text).toContain("dx")
    expect(text).toContain("1. 修复登录")
    expect(text).toContain("切换到")
  })

  test("没有历史的确认卡片提示将新建会话", () => {
    const card = workspaceConfirmCard({ directory: "E:/repo", total: 0, recent: [] })
    const text = JSON.stringify(card)
    expect(text).toContain("还没有会话")
    expect(text).not.toContain("dos")
  })

  test("读取历史失败的确认卡片如实提示", () => {
    const card = workspaceConfirmCard({ directory: "E:/repo", total: 0, recent: [], historyError: "timeout" })
    const text = JSON.stringify(card)
    expect(text).toContain("读取该目录的会话历史失败")
    expect(text).toContain("timeout")
  })

  test("选择结束卡片不再提供操作按钮", () => {
    const card = workspaceResultCard({ notice: "✅ 已新建会话「新会话」并打开工作区", directory: "E:/repo" })
    expect(buttons(card)).toHaveLength(0)
    expect(JSON.stringify(card)).toContain("E:/repo")
  })

  test("失败卡片说明原因并提供重新选择入口", () => {
    const card = targetFailureCard({
      reason: "切换会话或工作区失败",
      detail: "会话不存在",
      directory: "E:/repo",
      hasWorkspace: true,
    })
    const text = JSON.stringify(card)
    expect(text).toContain("切换会话或工作区失败")
    expect(text).toContain("会话不存在")
    expect(text).toContain("E:/repo")
    expect(text).toContain("rw")
    expect(text).toContain("rl")
    expect(text).toContain("rs")
  })

  test("没有工作区时失败卡片不提供会话列表入口", () => {
    const card = targetFailureCard({ reason: "焦点会话已不存在", hasWorkspace: false })
    const text = JSON.stringify(card)
    expect(text).toContain("选择工作区")
    expect(text).not.toContain('"rs"')
  })

  test("工作区超过 12 个时截断并提示", () => {
    const workspaces = Array.from({ length: 15 }, (_item, index) => `E:/p${index}`)
    const card = workspacesCard({ workspaces })
    expect(bodyElements(card).length).toBeLessThan(40)
    expect(bodyElements(card).filter((item) => item.tag === "column_set")).toHaveLength(12)
    expect(JSON.stringify(card)).toContain("还有 3 个工作区")
  })

  test("工作区列表带序号，方便与对话里提到的条目对照", () => {
    const card = workspacesCard({ workspaces: ["E:/a", "E:/b"] })
    const text = JSON.stringify(bodyElements(card))
    expect(text).toContain("1. `E:/a`")
    expect(text).toContain("2. `E:/b`")
  })

  test("工作区列表末尾提示可用 /ls 与 /cd 指定其他目录", () => {
    const card = workspacesCard({ workspaces: ["E:/a"] })
    const text = JSON.stringify(bodyElements(card))
    expect(text).toContain("/ls")
    expect(text).toContain("/cd")
    expect(text).toContain("任意指定工作区")
  })

  test("当前工作区显示为置灰的已选择按钮，其余仍可切换", () => {
    const card = workspacesCard({ workspaces: ["E:/a", "E:/b"], current: "E:/b" })
    const items = buttons(card)
    expect(items).toHaveLength(2)
    expect(items[0]?.type).toBe("default")
    expect(items[0]?.text).toEqual({ tag: "plain_text", content: "切换到" })
    expect(items[0]?.disabled).toBeUndefined()
    expect(items[1]?.type).toBe("default")
    expect(items[1]?.text).toEqual({ tag: "plain_text", content: "✅ 已选择" })
    expect(items[1]?.disabled).toBe(true)
    expect((items[1]?.disabled_tips as any)?.content).toContain("当前已在该工作区")
    expect((items[1]?.behaviors as any[])[0]?.value).toEqual({ a: ACTION.workspaceCurrent })
  })

  test("切换完成后冻结工作区卡片并补一行结果说明", () => {
    const card = workspacesCard({ workspaces: ["E:/a", "E:/b"], current: "E:/b", done: true })
    const items = buttons(card)
    expect(items[0]?.disabled).toBe(true)
    expect((items[0]?.disabled_tips as any)?.content).toContain("本次选择已完成")
    expect(items[1]?.type).toBe("default")
    expect(items[1]?.disabled).toBe(true)
    expect(items[1]?.text).toEqual({ tag: "plain_text", content: "✅ 已选择" })
    expect(JSON.stringify(card)).toContain("已切换到指定工作区，现在可以直接发送消息开始对话。")
  })

  test("状态卡展示版本与活跃统计，不显示开关和连接", () => {
    const card = statusCard({
      focus: "修复登录",
      workspace: "E:/repo",
      pluginVersion: "0.1.0",
      opencodeVersion: "2.5.1",
      activity: {
        runningSessions: 2,
        runningWorkspaces: 1,
        windows: [
          { minutes: 30, sessions: 5, workspaces: 2 },
          { minutes: 240, sessions: 8, workspaces: 3 },
          { minutes: 1440, sessions: 12, workspaces: 4 },
        ],
        unviewedSessions: 3,
      },
    })
    const text = JSON.stringify(card)
    expect(text).toContain("插件版本：0.1.0")
    expect(text).toContain("OpenCode 版本：2.5.1")
    expect(text).toContain("会话 2 个 · 工作区 1 个")
    expect(text).toContain("最近 30 分钟有更新：会话 5 个 · 工作区 2 个")
    expect(text).toContain("最近 4 小时有更新：会话 8 个 · 工作区 3 个")
    expect(text).toContain("最近 24 小时有更新：会话 12 个 · 工作区 4 个")
    expect(text).toContain("计算机本地 OpenCode 端未查看过：3 个会话")
    expect(text).not.toContain("开关")
    expect(text).not.toContain("连接")
  })

  test("状态卡展示思考开关的临时覆盖值", () => {
    const card = statusCard({ pluginVersion: "0.1.0", thinking: false })
    expect(JSON.stringify(card)).toContain("🧠思考过程展示：已关闭")
  })

  test("状态卡按两位小数展示系统内存已用/总量", () => {
    const card = statusCard({
      pluginVersion: "0.1.0",
      memory: { used: 12.5 * 1024 ** 3, total: 32 * 1024 ** 3 },
    })
    expect(JSON.stringify(card)).toContain("💾系统内存：12.50/32.00 GiB")
  })

  test("状态卡把工作区与执行中放在顶部，计算机本地 OpenCode 端未查看默认折叠", () => {
    const card = statusCard({
      focus: "修复登录",
      workspace: "E:/repo",
      pluginVersion: "0.1.0",
      opencodeVersion: "2.5.1",
      activity: {
        runningSessions: 2,
        runningWorkspaces: 1,
        windows: [{ minutes: 30, sessions: 5, workspaces: 2 }],
        unviewedSessions: 3,
      },
    })
    const head = bodyElements(card)[0]!
    const detail = bodyElements(card)[1]!
    const headText = String(head.content)
    for (const key of ["焦点会话", "工作区", "执行中"]) {
      expect(headText).toContain(key)
    }
    expect(headText.indexOf("工作区")).toBeLessThan(headText.indexOf("执行中"))
    expect(headText).not.toContain("插件版本")
    expect(headText).not.toContain("计算机本地 OpenCode 端未查看")
    expect(detail.tag).toBe("collapsible_panel")
    expect(detail.expanded).toBe(false)
    expect(JSON.stringify(detail)).toContain("计算机本地 OpenCode 端未查看过：3 个会话")
  })

  test("活跃统计读取失败时给出说明", () => {
    const card = statusCard({ pluginVersion: "0.1.0" })
    expect(JSON.stringify(card)).toContain("活跃统计：读取失败")
  })

  test("切换回执与 /status 用同一张卡，活跃统计失败时给出说明", () => {
    const card = statusCard({ focus: "修复登录", workspace: "E:/repo", pluginVersion: "0.1.0" })
    const text = JSON.stringify(card)
    expect(text).toContain("修复登录")
    expect(text).toContain("E:/repo")
    expect(text).toContain("活跃统计：读取失败")
  })
})

describe("结果与用户消息卡片", () => {
  test("结果卡按 maxChars 截断并报告省略字数", () => {
    const config = { ...DEFAULT_CONFIG, result: { ...DEFAULT_CONFIG.result, maxChars: 5 } }
    const card = resultCard({
      sessionID: "ses_1",
      sessionTitle: "修复登录",
      isFocus: true,
      text: "abcdefgh",
      config,
      usage: { durationMs: 1000 },
    })
    const text = JSON.stringify(card)
    expect(text).toContain("abcde")
    expect(text).toContain("已省略 3 字")
    expect(text).not.toContain("abcdefgh")
  })

  test("超长结果按 maxChars 拆成多张卡片，最后一张带用量", () => {
    const config = { ...DEFAULT_CONFIG, result: { ...DEFAULT_CONFIG.result, maxChars: 100 } }
    const cards = resultCards({
      sessionID: "ses_1",
      sessionTitle: "修复登录",
      isFocus: true,
      text: "a".repeat(250),
      config,
      usage: { durationMs: 1000 },
      directory: "E:/repo",
    })

    expect(cards).toHaveLength(3)
    expect(JSON.stringify(cards[0])).toContain("1 / 3")
    expect(JSON.stringify(cards[2])).toContain("3 / 3")
    expect(JSON.stringify(cards[2])).toContain("1s")

    // 每一张分片都要能认出所属会话与工作区，而不只是最后一张。
    for (const card of cards) {
      const footer = bodyElements(card).find((element) => JSON.stringify(element).includes("📂 工作区："))
      expect(JSON.stringify(footer)).toContain("🎯 焦点 · 🟢 完成")
      expect(JSON.stringify(footer)).toContain("📋 会话：修复登录")
      expect(JSON.stringify(footer)).toContain("E:/repo")
    }
  })

  test("没有文本输出时显示占位说明", () => {
    const card = resultCard({
      sessionID: "ses_1",
      sessionTitle: "修复登录",
      isFocus: true,
      text: "   ",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
    })
    expect(JSON.stringify(card)).toContain("（本轮没有文本输出）")
  })

  test("非焦点的用户输入卡带文件列表与切换按钮", () => {
    const card = userMessageCard({
      sessionID: "ses_1",
      sessionTitle: "另一个会话",
      isFocus: false,
      text: "看下这个文件",
      files: ["E:/repo/a.png"],
    })
    const text = JSON.stringify(card)
    expect(text).toContain("💬🎤 · 另一个会话")
    expect(text).toContain("💬 其他 · 🎤 用户输入")
    expect(text).toContain("E:/repo/a.png")
    expect(text).toContain("切换到会话：另一个会话")
  })

  test("非焦点的计划卡保留带标题的切换按钮与用量行", () => {
    const card = planCard({
      sessionID: "ses_1",
      sessionTitle: "修复登录",
      isFocus: false,
      text: "先跑测试",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
    })
    const text = JSON.stringify(card)
    expect(text).toContain("先跑测试")
    expect(text).toContain("ses_1")
    expect(text).toContain("切换到会话：修复登录")
    expect(text).toContain("1s")
  })
})

describe("卡片预算", () => {
  test("元素超过上限时裁掉中段并留下提示", () => {
    const elements = Array.from({ length: 300 }, (_item, index) => md(`第 ${index} 行`))
    const card = buildCard({ title: "长卡片", template: "grey", elements })
    const list = bodyElements(card)

    expect(list.length).toBeLessThanOrEqual(190)
    expect(JSON.stringify(card)).toContain("部分内容已省略")
  })

  test("单元素超过 3 万字符时截断并提示", () => {
    const card = buildCard({ title: "长元素", template: "grey", elements: [md("a".repeat(40_000))] })
    const content = String(bodyElements(card)[0]?.content)

    expect(content.length).toBeLessThan(30_000)
    expect(content).toContain("内容过长，已截断")
  })

  test("JSON 体积超过 27KB 时继续裁剪", () => {
    const card = buildCard({
      title: "超大卡片",
      template: "grey",
      elements: [md("x".repeat(29_000)), md("y".repeat(29_000))],
    })

    expect(Buffer.byteLength(JSON.stringify(card), "utf8")).toBeLessThanOrEqual(27_000)
    expect(JSON.stringify(card)).toContain("内容过长")
  })
})

describe("卡片外壳", () => {
  test("共享卡片使用 2.0 结构，摘要默认取标题", () => {
    const card = buildCard({ title: "标题", template: "red", elements: [] })
    expect(card.schema).toBe("2.0")
    expect((card.config as any).update_multi).toBe(true)
    expect((card.config as any).summary.content).toBe("标题")
    expect((card.header as any).template).toBe("red")
  })

  test("按钮回调值原样写入 behaviors", () => {
    const element = button("允许", { a: "perm", r: "req_1" }, "primary")
    expect(element.type).toBe("primary")
    expect((element.behaviors as any[])[0]).toEqual({ type: "callback", value: { a: "perm", r: "req_1" } })
  })
})

import { describe, expect, setSystemTime, test } from "bun:test"
import { DEFAULT_CONFIG } from "../src/config"
import { ProgressCard } from "../src/cards/progress"

function elements(card: Record<string, unknown>): Record<string, unknown>[] {
  const body = card.body as { elements?: Record<string, unknown>[] } | undefined
  return body?.elements ?? []
}

describe("过程卡", () => {
  test("运行中展示思考面板且保持展开", () => {
    const card = new ProgressCard("ses_1", { title: "修复登录", isFocus: true, agent: "build" })
    card.appendReasoning("先看代码\n再改测试")
    card.toolStarted("call_1", "read")
    card.toolCalled("call_1", { filePath: "src/a.ts" })

    const rendered = card.render(DEFAULT_CONFIG)
    expect((rendered.header as any).template).toBe("grey")
    expect((rendered.header as any).title.content).toBe("🎯⏳ · 修复登录")
    expect((rendered.header as any).title.content).toContain("修复登录")
    const panel = elements(rendered).find((item) => item.tag === "collapsible_panel")
    expect(panel?.expanded).toBe(true)
    expect(JSON.stringify(panel)).toContain("先看代码")
    expect(JSON.stringify(rendered)).toContain("read")
  })

  test("执行过程也是可折叠面板，运行中默认展开", () => {
    const card = new ProgressCard("ses_1", { title: "修复登录", isFocus: true })
    card.appendReasoning("先看代码")
    card.toolStarted("call_1", "read")
    card.toolCalled("call_1", { filePath: "src/a.ts" })

    const panels = elements(card.render(DEFAULT_CONFIG)).filter((item) => item.tag === "collapsible_panel")
    expect(panels).toHaveLength(2)
    expect((panels[1]?.header as any).title.content).toContain("执行过程")
    expect((panels[1]?.header as any).title.content).toContain("1 项")
    expect(panels[1]?.expanded).toBe(true)
  })

  test("关闭自动展开后两个面板在运行中也保持折叠", () => {
    const card = new ProgressCard("ses_1", { title: "修复登录", isFocus: true })
    card.appendReasoning("先看代码")
    card.toolStarted("call_1", "read")
    const config = {
      ...DEFAULT_CONFIG,
      mirror: { ...DEFAULT_CONFIG.mirror, reasoningExpanded: false, toolsExpanded: false },
    }
    const panels = elements(card.render(config)).filter((item) => item.tag === "collapsible_panel")
    expect(panels.map((item) => item.expanded)).toEqual([false, false])
    expect(JSON.stringify(panels)).toContain("已折叠")
  })

  test("完成后执行面板折叠，标题保留数量与折叠提示", () => {
    const card = new ProgressCard("ses_1", { title: "修复登录", isFocus: true })
    card.toolStarted("call_1", "bash")
    card.finish("done")
    const panels = elements(card.render(DEFAULT_CONFIG)).filter((item) => item.tag === "collapsible_panel")
    expect(panels[0]?.expanded).toBe(false)
    expect((panels[0]?.header as any).title.content).toContain("执行过程")
    expect((panels[0]?.header as any).title.content).toContain("已折叠")
  })

  test("关闭执行过程展示后不渲染执行面板", () => {
    const card = new ProgressCard("ses_1", { title: "工具", isFocus: true })
    card.toolStarted("call_1", "bash")
    const config = { ...DEFAULT_CONFIG, mirror: { ...DEFAULT_CONFIG.mirror, tools: "none" as const } }
    const rendered = JSON.stringify(card.render(config))
    expect(rendered).not.toContain("执行过程 ·")
    expect(elements(card.render(config)).some((item) => item.tag === "collapsible_panel")).toBe(false)
  })

  test("所有状态的标题都用灰色，状态图标区分结果并与底部归属一致", () => {
    const cases: { status: "running" | "done" | "error" | "cancelled"; icon: string; footer: string }[] = [
      { status: "running", icon: "⏳", footer: "🎯 焦点 · ⏳ 工作中 · 执行过程" },
      { status: "done", icon: "⭕", footer: "🎯 焦点 · ⭕ 完成 · 执行过程" },
      { status: "error", icon: "🔴", footer: "🎯 焦点 · 🔴 出错 · 执行过程" },
      { status: "cancelled", icon: "⚪", footer: "🎯 焦点 · ⚪ 已取消 · 执行过程" },
    ]
    for (const item of cases) {
      const card = new ProgressCard("ses_1", { title: "修复登录", isFocus: true })
      card.finish(item.status)
      const rendered = card.render(DEFAULT_CONFIG)
      expect((rendered.header as any).template).toBe("grey")
      expect((rendered.header as any).title.content).toBe(`🎯${item.icon} · 修复登录`)
      expect(JSON.stringify(elements(rendered))).toContain(item.footer)
    }
  })

  test("完成后折叠思考并显示完成图标", () => {
    const card = new ProgressCard("ses_1", { title: "修复登录", isFocus: true })
    card.appendReasoning("很长的思考")
    card.appendText("最终回答")
    card.finish("done")

    const rendered = card.render(DEFAULT_CONFIG)
    expect((rendered.header as any).template).toBe("grey")
    expect((rendered.header as any).title.content).toBe("🎯⭕ · 修复登录")
    const panel = elements(rendered).find((item) => item.tag === "collapsible_panel")
    expect(panel?.expanded).toBe(false)
    expect(JSON.stringify(panel)).toContain("已折叠")
    expect(card.finalText()).toBe("最终回答")
  })

  test("结果单独发送后，过程卡移除重复的回答正文", () => {
    const card = new ProgressCard("ses_1", { title: "修复登录", isFocus: true })
    card.appendReasoning("先看代码")
    card.appendText("这是一段最终回答正文")
    card.finish("done")

    expect(card.markResultDelivered()).toBe(true)
    expect(card.markResultDelivered()).toBe(false)
    const rendered = card.render(DEFAULT_CONFIG)
    expect(JSON.stringify(rendered)).not.toContain("这是一段最终回答正文")
    expect(JSON.stringify(rendered)).not.toContain("最终回答已单独发送")
    expect(JSON.stringify(rendered)).toContain("先看代码")
  })

  test("正文投影到交互卡片后只移除已投影部分，后续追加仍会展示", () => {
    const card = new ProgressCard("ses_1", { title: "修复登录", isFocus: true })
    card.appendReasoning("思考内容")
    card.appendText("执行前的说明", "msg_1")

    const snapshot = card.undeliveredText()
    expect(snapshot.text).toBe("执行前的说明")
    expect(card.markTextDelivered(snapshot.end)).toBe(true)
    expect(card.markTextDelivered(snapshot.end)).toBe(false)

    // 同一条助手消息继续追加：新内容属于新的上下文，不能被一起隐藏。
    card.appendText("，继续执行", "msg_1")
    const rendered = JSON.stringify(card.render(DEFAULT_CONFIG))
    expect(rendered).not.toContain("执行前的说明")
    expect(rendered).toContain("，继续执行")
    expect(rendered).toContain("思考内容")
  })

  test("切换到新的助手消息后重新展示新正文", () => {
    const card = new ProgressCard("ses_1", { title: "修复登录", isFocus: true })
    card.appendText("上一段回答", "msg_1")
    card.markTextDelivered()

    card.appendText("新问题的回答", "msg_2")
    const rendered = JSON.stringify(card.render(DEFAULT_CONFIG))
    expect(rendered).not.toContain("上一段回答")
    expect(rendered).toContain("新问题的回答")
  })

  test("非焦点会话带醒目提示与切换按钮", () => {
    const card = new ProgressCard("ses_2", { title: "另一个会话", isFocus: false })
    const rendered = card.render(DEFAULT_CONFIG)
    expect((rendered.header as any).title.content).toBe("💬⏳ · 另一个会话")
    const text = JSON.stringify(elements(rendered))
    expect(text).toContain("切换到会话：另一个会话")
    expect(text).toContain("ses_2")
  })

  test("会话名与工作区以灰色小字展示在用量下面、切换按钮上面", () => {
    const card = new ProgressCard("ses_2", {
      title: "另一个会话",
      isFocus: false,
      directory: "E:/very/long/workspace/path",
    })
    const items = elements(card.render(DEFAULT_CONFIG))
    const footerIndex = items.findIndex((item) => JSON.stringify(item).includes("E:/very/long/workspace/path"))
    expect(footerIndex).toBeGreaterThanOrEqual(0)
    // 用量行与归属信息之间用分隔线隔开。
    expect(items[footerIndex - 1]?.tag).toBe("hr")
    const footer = JSON.stringify(items[footerIndex])
    expect(footer).toContain("💬 其他 · ⏳ 工作中 · 执行过程")
    expect(footer).toContain("📋 会话：另一个会话")
    expect(footer).toContain("📂 工作区：")
    expect(footer).toContain('"text_size":"notation"')
    expect(footer).toContain('"text_color":"grey"')
    expect(items[footerIndex + 1]?.tag).toBe("button")
  })

  test("焦点会话的过程卡用靶子图标标注归属且不提供切换按钮", () => {
    const card = new ProgressCard("ses_1", { title: "当前会话", isFocus: true })
    const text = JSON.stringify(elements(card.render(DEFAULT_CONFIG)))
    expect(text).not.toContain("切换到")
    expect(text).toContain("🎯 焦点 · ⏳ 工作中 · 执行过程")
    expect(text).toContain("📋 会话：当前会话")
  })

  test("每条工具都带状态图标与身份图标", () => {
    const card = new ProgressCard("ses_1", { title: "工具", isFocus: true })
    card.toolStarted("call_1", "read")
    card.toolCalled("call_1", { filePath: "src/a.ts" })
    card.toolFinished("call_1", false, "ok", 100)
    card.toolStarted("call_2", "write")
    card.toolCalled("call_2", { filePath: "src/b.ts" })
    card.toolStarted("call_3", "grep")
    card.toolCalled("call_3", { pattern: "TODO" })

    const rendered = JSON.stringify(elements(card.render(DEFAULT_CONFIG)))
    expect(rendered).toContain("✅ 📖 `read` · src/a.ts")
    expect(rendered).toContain("🔄 📝 `write` · src/b.ts")
    expect(rendered).toContain("🔄 🔍 `grep` · TODO")
  })

  test("工具超过上限时只保留尾部并标注省略", () => {
    const card = new ProgressCard("ses_3", { title: "工具", isFocus: true })
    for (let index = 0; index < 5; index += 1) {
      card.toolStarted(`call_${index}`, "bash")
      card.toolCalled(`call_${index}`, { command: `echo ${index}` })
    }
    const config = { ...DEFAULT_CONFIG, mirror: { ...DEFAULT_CONFIG.mirror, toolMaxItems: 2 } }
    const rendered = JSON.stringify(card.render(config))
    expect(rendered).toContain("前 3 条已省略")
    expect(rendered).toContain("echo 4")
    expect(rendered).not.toContain("echo 0")
  })

  test("同一条助手消息追加正文，切换到新消息时重置", () => {
    const card = new ProgressCard("ses_1", { title: "正文", isFocus: true })
    card.appendText("旧回答", "msg_1")
    card.appendText("追加", "msg_1")
    expect(card.text).toBe("旧回答追加")

    card.appendText("新回答", "msg_2")
    expect(card.text).toBe("新回答")
  })

  test("关闭思考展示后不渲染思考面板", () => {
    const card = new ProgressCard("ses_1", { title: "思考", isFocus: true })
    card.appendReasoning("隐藏的思考")
    const config = { ...DEFAULT_CONFIG, mirror: { ...DEFAULT_CONFIG.mirror, reasoning: false } }
    const rendered = JSON.stringify(card.render(config))
    expect(rendered).not.toContain("思考过程")
    expect(rendered).not.toContain("隐藏的思考")
  })

  test("full 模式展示工具输出并标注截断", () => {
    const card = new ProgressCard("ses_1", { title: "工具", isFocus: true })
    card.toolStarted("call_1", "bash")
    card.toolCalled("call_1", { command: "echo hi" })
    card.toolFinished("call_1", false, "输出内容", 100)
    const config = {
      ...DEFAULT_CONFIG,
      mirror: { ...DEFAULT_CONFIG.mirror, tools: "full" as const, toolOutputMaxChars: 3 },
    }
    const rendered = JSON.stringify(card.render(config))
    expect(rendered).toContain("```")
    expect(rendered).toContain("输出内")
    expect(rendered).toContain("输出省略 1 字")
  })

  test("summary 模式只展示失败工具的输出", () => {
    const card = new ProgressCard("ses_1", { title: "工具", isFocus: true })
    card.toolStarted("call_1", "bash")
    card.toolCalled("call_1", { command: "false" })
    card.toolFinished("call_1", true, "错误详情", 100)
    const rendered = JSON.stringify(card.render(DEFAULT_CONFIG))
    expect(rendered).toContain("> 错误详情")
  })

  test("完成状态只结算一次", () => {
    const card = new ProgressCard("ses_1", { title: "状态", isFocus: true })
    card.finish("done")
    card.finish("error")
    expect(card.status).toBe("done")
  })

  test("上下文只取最近一次请求的五项合计，并展示已用与上限", () => {
    const card = new ProgressCard("ses_5", { title: "上下文", isFocus: true })
    card.setUsage({ input: 1000, cacheRead: 3000, cacheWrite: 200, output: 800, reasoning: 100 })
    card.setUsage({ input: 500, cacheRead: 5000, cacheWrite: 0, output: 200, reasoning: 50 })
    card.setContextLimit(200_000)

    expect(card.usageInfo().contextUsed).toBe(5750)
    expect(card.usageInfo().contextLimit).toBe(200_000)
    const rendered = JSON.stringify(card.render(DEFAULT_CONFIG))
    expect(rendered).toContain("上下文 5,750/200,000")
  })

  test("没有模型上下文上限时不展示上下文占用", () => {
    const card = new ProgressCard("ses_6", { title: "会话", isFocus: true })
    card.setUsage({ input: 1000, cacheRead: 3000 })
    expect(JSON.stringify(card.render(DEFAULT_CONFIG))).not.toContain("上下文 ")
  })

  test("速率只统计生成阶段与产出的 token", () => {
    const base = new Date("2026-01-01T00:00:00Z").getTime()
    setSystemTime(base)
    try {
      const card = new ProgressCard("ses_4", { title: "速率", isFocus: true })
      card.stepStarted()
      setSystemTime(base + 500)
      card.stepFirstToken()
      setSystemTime(base + 2500)
      card.stepStreamed()
      card.setUsage({ input: 200_000, output: 800, reasoning: 200 })
      card.stepEnded()

      // 200k 输入不参与速率，只有 800 可见输出 + 200 思考，生成窗口 2 秒
      expect(Math.round(card.tokensPerSecond())).toBe(500)
      expect(card.usage().tokens).toBe(200_800)
      expect(JSON.stringify(card.render(DEFAULT_CONFIG))).toContain("500 tok/s")
    } finally {
      setSystemTime()
    }
  })
})

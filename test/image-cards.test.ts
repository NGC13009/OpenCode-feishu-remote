import { describe, expect, test } from "bun:test"
import { DEFAULT_CONFIG } from "../src/config"
import { ACTION } from "../src/cards/actions"
import { cardToMarkdown } from "../src/cards/fallback"
import {
  assistantContextCards,
  historyCards,
  permissionCard,
  planCard,
  questionCard,
  resultCard,
  resultCards,
  statusCard,
} from "../src/cards/events"

function collectElements(card: Record<string, unknown>): Record<string, unknown>[] {
  const output: Record<string, unknown>[] = []
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    if (typeof value !== "object" || value === null) return
    const record = value as Record<string, unknown>
    if (typeof record.tag === "string") output.push(record)
    for (const child of Object.values(record)) walk(child)
  }
  walk((card.body as Record<string, unknown> | undefined)?.elements)
  return output
}

function buttonsOf(card: Record<string, unknown>): Record<string, unknown>[] {
  return collectElements(card).filter((item) => item.tag === "button")
}

function resendButton(card: Record<string, unknown>): Record<string, unknown> | undefined {
  return buttonsOf(card).find((item) =>
    Array.isArray(item.behaviors) && (item.behaviors as any[]).some((behavior) => behavior?.value?.a === ACTION.resendImages),
  )
}

const omitted = [
  { path: "./初音未来.png", alt: "初音未来", reason: "图片超过 10MB 上限" },
  { path: "C:/outside/secret.png", alt: "外链", reason: "图片不在会话工作区内" },
]

describe("缺失图片展示与快捷回复按钮", () => {
  test("结果卡带分隔线、缺失清单、路径和快捷回复按钮", () => {
    const card = resultCard({
      sessionID: "ses_1",
      sessionTitle: "画画",
      isFocus: true,
      text: "画好了",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
      omittedImages: omitted,
    })
    const json = JSON.stringify(card)
    expect(json).toContain("部分图片未能显示在飞书中")
    expect(json).toContain("./初音未来.png")
    expect(json).toContain("图片超过 10MB 上限")
    expect(json).toContain("C:/outside/secret.png")
    const tags = collectElements(card).map((item) => item.tag)
    expect(tags).toContain("hr")
    const button = resendButton(card)
    expect(button).toBeDefined()
    expect(button?.text).toEqual({ tag: "plain_text", content: "📨 让 AI 重新发送图片" })
    const value = (button?.behaviors as any[])[0]?.value
    expect(value).toEqual({
      a: ACTION.resendImages,
      sid: "ses_1",
      paths: ["./初音未来.png", "C:/outside/secret.png"],
    })
  })

  test("没有缺失图片时结果卡不出现分隔说明与按钮", () => {
    const card = resultCard({
      sessionID: "ses_1",
      sessionTitle: "画画",
      isFocus: true,
      text: "画好了",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
    })
    const json = JSON.stringify(card)
    expect(json).not.toContain("部分图片未能显示")
    expect(resendButton(card)).toBeUndefined()
  })

  test("结果正文拆分多张卡时提示与按钮只出现在最后一张", () => {
    const cards = resultCards({
      sessionID: "ses_1",
      sessionTitle: "长文",
      isFocus: true,
      text: "长内容".repeat(120),
      config: { ...DEFAULT_CONFIG, result: { ...DEFAULT_CONFIG.result, maxChars: 180 } },
      usage: { durationMs: 1000 },
      omittedImages: omitted,
    })
    expect(cards.length).toBeGreaterThan(1)
    expect(JSON.stringify(cards[0])).not.toContain("部分图片未能显示")
    expect(resendButton(cards[0]!)).toBeUndefined()
    expect(JSON.stringify(cards.at(-1))).toContain("部分图片未能显示")
    expect(resendButton(cards.at(-1)!)).toBeDefined()
  })

  test("计划卡带缺失说明与按钮", () => {
    const card = planCard({
      sessionID: "ses_1",
      sessionTitle: "计划",
      isFocus: true,
      text: "计划内容",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
      omittedImages: omitted,
    })
    expect(JSON.stringify(card)).toContain("部分图片未能显示")
    expect(resendButton(card)).toBeDefined()
  })

  test("历史卡最后一页展示缺失说明与按钮", () => {
    const cards = historyCards({
      sessionID: "ses_1",
      sessionTitle: "历史",
      isFocus: true,
      turns: [
        { user: "第一轮", assistant: ["第一段".repeat(80)] },
        { user: "第二轮", assistant: ["第二段".repeat(80)] },
      ],
      config: { ...DEFAULT_CONFIG, result: { ...DEFAULT_CONFIG.result, maxChars: 200 } },
      omittedImages: omitted,
    })
    expect(cards.length).toBeGreaterThan(1)
    expect(JSON.stringify(cards[0])).not.toContain("部分图片未能显示")
    expect(JSON.stringify(cards.at(-1))).toContain("部分图片未能显示")
    expect(resendButton(cards.at(-1)!)).toBeDefined()
  })

  test("AI 上下文卡带缺失说明与按钮", () => {
    const cards = assistantContextCards({
      sessionID: "ses_1",
      sessionTitle: "上下文",
      isFocus: true,
      text: "上下文正文",
      config: DEFAULT_CONFIG,
      omittedImages: omitted,
    })
    expect(JSON.stringify(cards.at(-1))).toContain("部分图片未能显示")
    expect(resendButton(cards.at(-1)!)).toBeDefined()
  })

  test("权限卡与提问卡在上下文缺失图片时带说明与按钮", () => {
    const permission = permissionCard({
      requestID: "req_1",
      sessionID: "ses_1",
      sessionTitle: "权限",
      isFocus: true,
      action: "shell",
      resources: ["ls"],
      context: "前文",
      contextOmittedImages: omitted,
    })
    expect(JSON.stringify(permission)).toContain("部分图片未能显示")
    expect(resendButton(permission)).toBeDefined()

    const question = questionCard({
      formID: "form_1",
      sessionID: "ses_1",
      sessionTitle: "提问",
      isFocus: true,
      title: "选择",
      fields: [],
      answers: {},
      selections: {},
      context: "前文",
      contextOmittedImages: omitted,
    })
    expect(JSON.stringify(question)).toContain("部分图片未能显示")
    expect(resendButton(question)).toBeDefined()
  })

  test("缺失路径列表超出上限时截断显示但仍给出按钮", () => {
    const many = Array.from({ length: 15 }, (_, index) => ({
      path: `./image-${index}.png`,
      reason: "图片文件不存在",
    }))
    const card = resultCard({
      sessionID: "ses_1",
      sessionTitle: "多图",
      isFocus: true,
      text: "正文",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
      omittedImages: many,
    })
    const json = JSON.stringify(card)
    expect(json).toContain("还有 3 张图片未列出")
    const button = resendButton(card)
    expect(button).toBeDefined()
    const value = (button?.behaviors as any[])[0]?.value
    expect(value.paths).toHaveLength(15)
  })

  test("状态卡展示错误/警告提醒开关状态", () => {
    const on = JSON.stringify(statusCard({ pluginVersion: "1.1.1", errorAlerts: true }))
    const off = JSON.stringify(statusCard({ pluginVersion: "1.1.1", errorAlerts: false }))
    expect(on).toContain("错误/警告提醒：已开启")
    expect(off).toContain("错误/警告提醒：已关闭")
  })

  test("卡片文本降级能提取标题、正文、面板与按钮", () => {
    const card = resultCard({
      sessionID: "ses_1",
      sessionTitle: "会话标题",
      isFocus: true,
      text: "回答正文",
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
      omittedImages: omitted,
    })
    const text = cardToMarkdown(card)
    expect(text).toContain("会话标题")
    expect(text).toContain("回答正文")
    expect(text).toContain("部分图片未能显示")
    expect(text).toContain("[📨 让 AI 重新发送图片]")
  })
})

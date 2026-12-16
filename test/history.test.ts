import { describe, expect, test } from "bun:test"
import { DEFAULT_CONFIG } from "../src/config"
import { historyCards } from "../src/cards/events"
import { collectHistory, paginateHistory } from "../src/history"

function bodyElements(card: Record<string, unknown>): Record<string, unknown>[] {
  const body = card.body as { elements?: Record<string, unknown>[] } | undefined
  return body?.elements ?? []
}

function cardText(card: Record<string, unknown>): string {
  return JSON.stringify(card)
}

describe("历史轮次摘要", () => {
  test("按用户消息分轮，只收集助手可见文本并归并同一轮的多次回复", () => {
    const turns = collectHistory([
      { type: "system", text: "system prompt" },
      { type: "user", text: "先看看测试为什么失败" },
      {
        type: "assistant",
        content: [
          { type: "reasoning", text: "内部推理" },
          { type: "text", text: "我先运行测试。" },
          { type: "tool", name: "bash", state: { status: "completed" } },
        ],
      },
      {
        type: "assistant",
        content: [{ type: "text", text: "测试通过了。" }],
      },
      { type: "user", text: "再看看类型检查" },
      { type: "assistant", content: [{ type: "tool", name: "bash" }] },
    ])

    expect(turns).toEqual([
      { user: "先看看测试为什么失败", assistant: ["我先运行测试。", "测试通过了。"] },
      { user: "再看看类型检查", assistant: [] },
    ])
    expect(JSON.stringify(turns)).not.toContain("内部推理")
  })

  test("没有用户消息时也不丢失助手输出", () => {
    const turns = collectHistory([
      { type: "assistant", content: [{ type: "text", text: "直接产生的回答" }] },
    ])
    expect(turns).toEqual([{ user: "", assistant: ["直接产生的回答"] }])
  })

  test("同一页内的多轮之间插入分隔线", () => {
    const pages = paginateHistory([
      { user: "第一问", assistant: ["第一答"] },
      { user: "第二问", assistant: ["第二答"] },
    ], 2000)
    expect(pages).toHaveLength(1)
    expect(pages[0]).toContain("第一答\n\n---\n\n**第 2 轮**")
    expect(pages[0]!.startsWith("---")).toBe(false)
  })

  test("单轮过长时在页内切开，并在续页标注轮次", () => {
    const pages = paginateHistory([
      { user: "长问题".repeat(60), assistant: ["长回答".repeat(60)] },
    ], 180)
    expect(pages.length).toBeGreaterThan(1)
    expect(pages[0]).toContain("第 1 轮")
    expect(pages[1]).toContain("第 1 轮 · 续")
  })
})

describe("历史卡片", () => {
  test("超过单卡预算时拆成多张并标注页码", () => {
    const turns = [
      { user: "第一问", assistant: ["第一答".repeat(120)] },
      { user: "第二问", assistant: ["第二答".repeat(120)] },
    ]
    const cards = historyCards({
      sessionID: "ses_1",
      sessionTitle: "修复登录",
      isFocus: true,
      turns,
      config: { ...DEFAULT_CONFIG, result: { ...DEFAULT_CONFIG.result, maxChars: 600 } },
      directory: "E:/workspace",
    })

    expect(cards.length).toBeGreaterThan(1)
    expect(cardText(cards[0]!)).not.toContain("第 2 轮")
    cards.forEach((card, index) => {
      expect(cardText(card)).toContain(`🎯📜 · 修复登录 · ${index + 1}/${cards.length}`)
      expect(cardText(card)).toContain(`第 ${index + 1} / ${cards.length} 页`)
      expect(cardText(card)).toContain("🎯 焦点 · 📜 历史")
      expect(cardText(card)).toContain("📋 会话：修复登录")
      expect(cardText(card)).toContain("📂 工作区：`E:/workspace`")
    })
  })

  test("没有历史时给出一张说明卡", () => {
    const cards = historyCards({
      sessionID: "ses_1",
      sessionTitle: "修复登录",
      isFocus: true,
      turns: [],
      config: DEFAULT_CONFIG,
    })
    expect(cards).toHaveLength(1)
    expect(cardText(cards[0]!)).toContain("当前会话还没有历史记录")
    expect(bodyElements(cards[0]!)).toHaveLength(2)
  })

  test("指令回显只出现在第一张卡片", () => {
    const cards = historyCards({
      sessionID: "ses_1",
      sessionTitle: "修复登录",
      isFocus: true,
      turns: [
        { user: "第一问", assistant: ["第一答".repeat(120)] },
        { user: "第二问", assistant: ["第二答".repeat(120)] },
      ],
      config: { ...DEFAULT_CONFIG, result: { ...DEFAULT_CONFIG.result, maxChars: 600 } },
      command: { name: "history", typed: "hist" },
    })
    expect(cardText(cards[0]!)).toContain("已执行")
    expect(cardText(cards[0]!)).toContain("/history")
    expect(cards.slice(1).every((card) => !cardText(card).includes("/history"))).toBe(true)
  })
})

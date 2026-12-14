import { describe, expect, test } from "bun:test"
import { formatContextSize, formatRate, formatUsageLine, summarizeToolInput, summarizeToolOutput, tailLines, toolEmoji, toolStatusIcon, truncateHead, truncateTail } from "../src/bridge/format"

describe("文本截断", () => {
  test("保留开头并报告省略字数", () => {
    const result = truncateHead("abcdef", 3)
    expect(result.text).toBe("abc")
    expect(result.omitted).toBe(3)
  })

  test("保留结尾并报告省略字数", () => {
    const result = truncateTail("abcdef", 3)
    expect(result.text).toBe("def")
    expect(result.omitted).toBe(3)
  })

  test("思考区只保留最后若干行", () => {
    const result = tailLines("a\nb\nc\nd", 2)
    expect(result.text).toBe("c\nd")
    expect(result.omittedLines).toBe(2)
  })
})

describe("平均速率", () => {
  test("十位以上取整，低速保留一位小数", () => {
    expect(formatRate(176.4)).toBe("176 tok/s")
    expect(formatRate(2.46)).toBe("2.5 tok/s")
  })

  test("缺失或非正数时省略", () => {
    expect(formatRate(0)).toBe("")
    expect(formatRate(Number.NaN)).toBe("")
  })
})

describe("上下文长度", () => {
  test("始终展示原始 token 数并按千位加逗号，不做 k/M 换算", () => {
    expect(formatContextSize(999)).toBe("999")
    expect(formatContextSize(3999)).toBe("3,999")
    expect(formatContextSize(12_345)).toBe("12,345")
    expect(formatContextSize(1_048_576)).toBe("1,048,576")
  })

  test("缺失或非正数显示 0", () => {
    expect(formatContextSize(0)).toBe("0")
    expect(formatContextSize(Number.NaN)).toBe("0")
  })
})

describe("用量行", () => {
  const usage = { model: "lbz/deepseek", agent: "build", durationMs: 51_000, tokens: 9000, rate: 176, cost: 0.012 }

  test("完整展示模型、agent、耗时、tokens、速率与费用", () => {
    expect(formatUsageLine(usage, true)).toBe("lbz/deepseek · agent build · 51s · 9.0k tokens · 176 tok/s · $0.01")
  })

  test("有已用与总上下文时在 tokens 后展示上下文占用", () => {
    const withContext = { ...usage, contextUsed: 12_345, contextLimit: 1_048_576 }
    expect(formatUsageLine(withContext, true)).toBe(
      "lbz/deepseek · agent build · 51s · 9.0k tokens · 上下文 12,345/1,048,576 · 176 tok/s · $0.01",
    )
  })

  test("缺少上下文上限时省略上下文占用", () => {
    expect(formatUsageLine({ ...usage, contextUsed: 12_345 }, true)).not.toContain("上下文")
  })

  test("关闭用量详情时只保留模型、agent 与耗时", () => {
    expect(formatUsageLine(usage, false)).toBe("lbz/deepseek · agent build · 51s")
  })
})

describe("工具摘要", () => {
  test("bash 取命令", () => {
    expect(summarizeToolInput("bash", { command: "bun test", description: "跑测试" })).toBe("bun test")
  })

  test("grep 组合模式与路径", () => {
    expect(summarizeToolInput("grep", { pattern: "TODO", path: "src" })).toBe("TODO src")
  })

  test("未知工具回退为 JSON 摘要", () => {
    expect(summarizeToolInput("custom", { foo: "bar", n: 1 })).toContain('"foo":"bar"')
  })

  test("工具输出数组拍平", () => {
    expect(summarizeToolOutput([{ type: "text", text: "ok" }, "done"], 100)).toContain("ok")
  })
})

describe("工具图标", () => {
  test("内置工具按身份给出固定图标", () => {
    expect(toolEmoji("read")).toBe("📖")
    expect(toolEmoji("write")).toBe("📝")
    expect(toolEmoji("edit")).toBe("✏️")
    expect(toolEmoji("grep")).toBe("🔍")
    expect(toolEmoji("glob")).toBe("🔎")
    expect(toolEmoji("shell")).toBe("💻")
    expect(toolEmoji("execute")).toBe("⚡")
    expect(toolEmoji("webfetch")).toBe("🌐")
    expect(toolEmoji("websearch")).toBe("🌍")
    expect(toolEmoji("todowrite")).toBe("📋")
    expect(toolEmoji("skill")).toBe("🧩")
    expect(toolEmoji("question")).toBe("❓")
  })

  test("MCP 工具按最靠后的片段识别", () => {
    expect(toolEmoji("playwright_browser_click")).toBe("🖱️")
    expect(toolEmoji("playwright_browser_take_screenshot")).toBe("📸")
    expect(toolEmoji("ocu_type_text")).toBe("⌨️")
    expect(toolEmoji("ocu_get_app_state")).toBe("📸")
    expect(toolEmoji("mcp__playwright__browser_navigate")).toBe("🧭")
    expect(toolEmoji("browserClick")).toBe("🖱️")
  })

  test("未知工具回退为通用图标", () => {
    expect(toolEmoji("custom")).toBe("⚙️")
    expect(toolEmoji("")).toBe("⚙️")
  })

  test("状态图标区分运行中、完成与失败", () => {
    expect(toolStatusIcon("running")).toBe("🔄")
    expect(toolStatusIcon("done")).toBe("✅")
    expect(toolStatusIcon("error")).toBe("❌")
  })
})

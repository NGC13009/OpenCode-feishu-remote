import { describe, expect, test } from "bun:test"
import { DEFAULT_CONFIG } from "../src/config"
import { normalizeCardMarkdown, splitCardMarkdown } from "../src/cards/card-markdown"
import { buildCard, md } from "../src/cards/schema"
import { assistantContextCards, planCard, resultCard, resultCards } from "../src/cards/events"
import { paginateHistory } from "../src/history"

function markdownContents(card: Record<string, unknown>): string[] {
  const output: string[] = []
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    if (typeof value !== "object" || value === null) return
    const record = value as Record<string, unknown>
    if (record.tag === "markdown" && typeof record.content === "string") {
      output.push(record.content)
      return
    }
    for (const child of Object.values(record)) walk(child)
  }
  walk(card)
  return output
}

const nestedCodeSample = [
  "2. 也可以用 CLI 配置：",
  "   ```bash",
  "   npm trust demo --allow-publish",
  "   ```",
  "3. 在仓库中添加 `.github/workflows/publish.yml`：",
  "   ```yaml",
  "   name: Publish",
  "   on:",
  "     push:",
  "       tags: ['v*']",
  "   ```",
].join("\n")

describe("卡片 Markdown 代码块规范化", () => {
  test("列表项中缩进的围栏代码块会提升到行首并保留代码相对缩进", () => {
    const output = normalizeCardMarkdown(nestedCodeSample)
    expect(output).toContain("```bash\nnpm trust demo --allow-publish\n```")
    expect(output).toContain("```yaml\nname: Publish\non:\n  push:\n    tags: ['v*']\n```")
    const fenceLines = output.split("\n").filter((line) => line.trimStart().startsWith("```"))
    expect(fenceLines.length).toBeGreaterThan(0)
    expect(fenceLines.every((line) => line.startsWith("```"))).toBe(true)
  })

  test("行首围栏代码块保持原样且规范化是幂等的", () => {
    const input = "说明\n\n```ts\nconst a = 1\n```\n\n结尾"
    expect(normalizeCardMarkdown(input)).toBe(input)
    expect(normalizeCardMarkdown(normalizeCardMarkdown(input))).toBe(input)
  })

  test("未闭合的代码围栏会在末尾补上闭合围栏", () => {
    expect(normalizeCardMarkdown("正文\n\n```ts\nconst x = 1")).toBe("正文\n\n```ts\nconst x = 1\n```")
  })

  test("普通四空格缩进代码块里的围栏标记不会被误当成列表代码块", () => {
    const input = "说明：\n\n    ```\n    示例文本\n    ```\n"
    expect(normalizeCardMarkdown(input)).toBe(input)
  })

  test("围栏代码块内缩进四空格的围栏标记不会被误当作闭合围栏", () => {
    const input = "```markdown\n    ```\n    code\n```"
    expect(normalizeCardMarkdown(input)).toBe(input)
  })

  test("buildCard 先规范化缩进代码块，再清洗代码中的图片语法", () => {
    const card = buildCard({
      title: "测试",
      template: "grey",
      elements: [md("10. 示例：\n    ```markdown\n    ![示例](./a.png)\n    ```")],
    })
    const content = markdownContents(card)[0] ?? ""
    expect(content).toContain("```markdown\n![示例](./a.png)\n```")
    expect(content).not.toContain("🖼️")
  })
})

describe("卡片 Markdown 分片", () => {
  test("短文本不拆分", () => {
    expect(splitCardMarkdown("短文本", 100)).toEqual(["短文本"])
  })

  test("普通长文本按最大长度拆分且不丢失内容", () => {
    const input = "a".repeat(250)
    const chunks = splitCardMarkdown(input, 100)
    expect(chunks).toEqual(["a".repeat(100), "a".repeat(100), "a".repeat(50)])
    expect(chunks.join("")).toBe(input)
  })

  test("超长代码块跨片时每片围栏闭合且保留语言与全部代码", () => {
    const codeLines = Array.from({ length: 12 }, (_item, index) => `const value_${index} = ${index};`)
    const input = `\`\`\`ts\n${codeLines.join("\n")}\n\`\`\``
    const chunks = splitCardMarkdown(input, 100)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(100)
      const lines = chunk.split("\n")
      expect(lines[0]).toBe("```ts")
      expect(lines.at(-1)).toBe("```")
    }
    const recovered = chunks.flatMap((chunk) => chunk.split("\n").slice(1, -1)).join("\n")
    expect(recovered).toBe(codeLines.join("\n"))
  })

  test("代码块内的超长单行也会在围栏内安全切分", () => {
    const longLine = "x".repeat(230)
    const input = `\`\`\`js\n${longLine}\n\`\`\``
    const chunks = splitCardMarkdown(input, 100)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(100)
      expect(chunk.startsWith("```js\n")).toBe(true)
      expect(chunk.endsWith("\n```")).toBe(true)
    }
    const recovered = chunks.map((chunk) => chunk.split("\n").slice(1, -1).join("\n")).join("")
    expect(recovered).toBe(longLine)
  })
})

describe("结果与历史卡片的代码块渲染", () => {
  test("结果卡保留列表项中的围栏代码块并把围栏放在行首", () => {
    const card = resultCard({
      sessionID: "ses_1",
      sessionTitle: "发布说明",
      isFocus: true,
      text: nestedCodeSample,
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
    })
    const content = markdownContents(card)[0] ?? ""
    expect(content).toContain("```bash\nnpm trust demo --allow-publish\n```")
    expect(content).toContain("```yaml\nname: Publish\non:\n  push:\n    tags: ['v*']\n```")
  })

  test("结果卡跨片代码块每片围栏成对", () => {
    const codeLines = Array.from({ length: 20 }, (_item, index) => `const line${index} = ${index};`)
    const cards = resultCards({
      sessionID: "ses_1",
      sessionTitle: "长代码",
      isFocus: true,
      text: `\`\`\`ts\n${codeLines.join("\n")}\n\`\`\``,
      config: { ...DEFAULT_CONFIG, result: { ...DEFAULT_CONFIG.result, maxChars: 100 } },
      usage: { durationMs: 1000 },
    })
    expect(cards.length).toBeGreaterThan(1)
    for (const card of cards) {
      const content = markdownContents(card)[0] ?? ""
      expect(content.length).toBeLessThanOrEqual(100)
      expect(content.startsWith("```ts")).toBe(true)
      expect(content.endsWith("```")).toBe(true)
      expect(content.split("\n").filter((line) => line.startsWith("```")).length).toBe(2)
    }
  })

  test("AI 回复卡拆分长代码块时每片围栏成对", () => {
    const codeLines = Array.from({ length: 16 }, (_item, index) => `const item${index} = ${index};`)
    const cards = assistantContextCards({
      sessionID: "ses_1",
      sessionTitle: "上下文",
      isFocus: true,
      text: `\`\`\`ts\n${codeLines.join("\n")}\n\`\`\``,
      config: { ...DEFAULT_CONFIG, result: { ...DEFAULT_CONFIG.result, maxChars: 100 } },
    })
    expect(cards.length).toBeGreaterThan(1)
    for (const card of cards) {
      const content = markdownContents(card)[0] ?? ""
      expect(content.split("\n").filter((line) => line.startsWith("```")).length).toBe(2)
    }
  })

  test("结果卡和计划卡截断在代码块中间时会自动闭合围栏", () => {
    const text = `\`\`\`yaml\n${Array.from({ length: 30 }, (_item, index) => `key${index}: value${index}`).join("\n")}\n\`\`\``
    const config = { ...DEFAULT_CONFIG, result: { ...DEFAULT_CONFIG.result, maxChars: 80 } }
    const result = resultCard({
      sessionID: "ses_1",
      sessionTitle: "截断",
      isFocus: true,
      text,
      config,
      usage: { durationMs: 1000 },
    })
    const plan = planCard({
      sessionID: "ses_1",
      sessionTitle: "计划",
      isFocus: true,
      text,
      config,
      usage: { durationMs: 1000 },
    })
    for (const content of [markdownContents(result)[0] ?? "", markdownContents(plan)[0] ?? ""]) {
      expect(content.startsWith("```yaml\n")).toBe(true)
      expect(content.endsWith("\n```")).toBe(true)
    }
  })

  test("历史分页拆分长代码块时每页围栏闭合", () => {
    const codeLines = Array.from({ length: 18 }, (_item, index) => `print("line ${index}")`)
    const pages = paginateHistory([
      { user: "写一段脚本", assistant: [`\`\`\`python\n${codeLines.join("\n")}\n\`\`\``] },
    ], 160)
    expect(pages.length).toBeGreaterThan(1)
    for (const page of pages) {
      const fenceCount = page.split("\n").filter((line) => line.trimStart().startsWith("```")).length
      expect(fenceCount % 2).toBe(0)
    }
    expect(pages.join("\n")).toContain('print("line 17")')
  })
})

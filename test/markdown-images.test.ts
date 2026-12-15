import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  imagePlaceholder,
  isFeishuImageKey,
  replaceMarkdownImages,
  sanitizeCard,
  sanitizeMarkdownImages,
  scanMarkdownImages,
} from "../src/cards/markdown-images"
import { buildCard, md, panel } from "../src/cards/schema"
import { resultCard } from "../src/cards/events"
import { ProgressCard } from "../src/cards/progress"
import { DEFAULT_CONFIG } from "../src/config"

const root = resolve(".temp", `markdown-images-test-${crypto.randomUUID()}`)

beforeAll(() => {
  mkdirSync(root, { recursive: true })
  process.env.OPENCODE_FEISHU_REMOTE_LOG = join(root, "test.log")
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  delete process.env.OPENCODE_FEISHU_REMOTE_LOG
})

function cardText(card: Record<string, unknown>): string {
  const body = card.body as { elements?: unknown[] } | undefined
  return JSON.stringify(body?.elements ?? [])
}

describe("Markdown 图片扫描与清洗", () => {
  test("合法 image_key 保留，普通链接不变", () => {
    const text = "![图](img_v3_abc123) 和 [链接](./a.png)"
    const result = sanitizeMarkdownImages(text)
    expect(result.text).toBe(text)
    expect(result.removed).toHaveLength(0)
    expect(isFeishuImageKey("img_v3_abc123")).toBe(true)
    expect(isFeishuImageKey("./a.png")).toBe(false)
  })

  test("本地相对路径、Windows 绝对路径和公网 URL 都降级为占位符", () => {
    const inputs = [
      "![初音未来](./初音未来.png)",
      "![图表](C:\\Users\\me\\chart.png)",
      "![外链](https://example.com/a.png)",
      "![数据](data:image/png;base64,AAAA)",
    ]
    for (const input of inputs) {
      const result = sanitizeMarkdownImages(input)
      expect(result.text).not.toContain("![")
      expect(result.text).toContain("🖼️")
      expect(result.removed).toHaveLength(1)
    }
    expect(sanitizeMarkdownImages("![初音未来](./初音未来.png)").text).toContain("./初音未来.png")
  })

  test("带空格路径与带标题的图片语法也能解析", () => {
    const spaced = sanitizeMarkdownImages("![图](<./my image.png>)")
    expect(spaced.removed[0]?.target).toBe("./my image.png")
    expect(spaced.text).not.toContain("![")

    const titled = sanitizeMarkdownImages('![图](./a.png "标题")')
    expect(titled.removed[0]?.target).toBe("./a.png")
    expect(titled.text).not.toContain("![")
  })

  test("多个图片混合时只替换非法项并保留正文", () => {
    const input = "前文\n\n![本地](./a.png)\n\n![合法](img_v3_valid_key)\n\n后文"
    const result = sanitizeMarkdownImages(input)
    expect(result.text).toContain("前文")
    expect(result.text).toContain("后文")
    expect(result.text).toContain("![合法](img_v3_valid_key)")
    expect(result.text).not.toContain("![本地](./a.png)")
    expect(result.removed.map((item) => item.target)).toEqual(["./a.png"])
  })

  test("闭合代码块与行内代码中的图片语法保持原样，代码外仍被清洗", () => {
    const input = [
      "`![行内](./inline.png)`",
      "",
      "```markdown",
      "![代码块](./block.png)",
      "```",
      "",
      "![真实图片](./real.png)",
    ].join("\n")
    const result = sanitizeMarkdownImages(input)
    expect(result.text).toContain("`![行内](./inline.png)`")
    expect(result.text).toContain("![代码块](./block.png)")
    expect(result.text).not.toContain("![真实图片](./real.png)")
    expect(result.removed).toHaveLength(1)
  })

  test("未闭合反引号不保护后续图片语法", () => {
    const result = sanitizeMarkdownImages("`未闭合 ![图](./a.png)")
    expect(result.text).not.toContain("![")
    expect(result.removed).toHaveLength(1)
  })

  test("流式输出中的未闭合代码围栏按代码处理", () => {
    const input = "正文\n```md\n![示例](./a.png)\n未结束"
    const result = sanitizeMarkdownImages(input)
    expect(result.text).toContain("![示例](./a.png)")
    expect(result.removed).toHaveLength(0)
  })

  test("扫描返回原始偏移，替换能精确还原", () => {
    const input = "a ![x](./x.png) b ![y](img_v3_yyyy) c"
    const images = scanMarkdownImages(input)
    expect(images).toHaveLength(2)
    const output = replaceMarkdownImages(input, images, (image) =>
      image.key ? undefined : imagePlaceholder(image),
    )
    expect(output).toBe("a 🖼️ x（`./x.png`） b ![y](img_v3_yyyy) c")
  })

  test("空目标图片语法同样会被清洗", () => {
    const result = sanitizeMarkdownImages("![空]()")
    expect(result.text).not.toContain("![")
    expect(result.removed).toHaveLength(1)
  })
})

describe("卡片统一清洗", () => {
  test("buildCard 会清洗折叠面板内的 Markdown，同时保留合法图片 key", () => {
    const card = buildCard({
      title: "测试",
      template: "grey",
      elements: [
        panel("面板", [md("![本地](./a.png)"), md("![合法](img_v3_abcdef)")], true),
      ],
    })
    const text = cardText(card)
    expect(text).not.toContain("![本地](./a.png)")
    expect(text).toContain("🖼️")
    expect(text).toContain("![合法](img_v3_abcdef)")
  })

  test("sanitizeCard 能剥离所有图片 key（用于图片失效后的重试）", () => {
    const card = buildCard({
      title: "测试",
      template: "grey",
      elements: [md("![合法](img_v3_abcdef)")],
    })
    sanitizeCard(card, { stripKeys: true })
    expect(cardText(card)).not.toContain("![")
    expect(cardText(card)).toContain("img_v3_abcdef")
  })

  test("过程卡流式渲染本地图片时只显示占位符", () => {
    const card = new ProgressCard("ses_1", { title: "画画", isFocus: true })
    card.appendText("画好了\n\n![初音未来](./初音未来.png)", "msg_1")
    const rendered = JSON.stringify(card.render(DEFAULT_CONFIG))
    expect(rendered).not.toContain("![初音未来](./初音未来.png)")
    expect(rendered).toContain("🖼️")
    expect(rendered).toContain("./初音未来.png")
  })

  test("结果卡渲染原始故障文本时不再包含非法图片语法", () => {
    const text = "画好了，成品已保存在 [初音未来.png](./初音未来.png)。\n\n![初音未来](./初音未来.png)"
    const card = resultCard({
      sessionID: "ses_1",
      sessionTitle: "画画",
      isFocus: true,
      text,
      config: DEFAULT_CONFIG,
      usage: { durationMs: 1000 },
    })
    const json = cardText(card)
    expect(json).not.toContain("![初音未来](./初音未来.png)")
    expect(json).toContain("画好了")
    expect(json).toContain("./初音未来.png")
  })
})

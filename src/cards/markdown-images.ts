/**
 * 飞书卡片 Markdown 图片语法处理。
 *
 * 飞书卡片的 `![alt](target)` 只接受上传接口返回的 image_key；本地路径、公网 URL
 * 等都会被判为非法图片 key 并拒绝整张卡片。这里统一扫描、降级或替换图片语法，
 * 同时保护代码块与行内代码，避免篡改正文中的代码示例。
 */

export interface MarkdownImage {
  start: number
  end: number
  /** 原始 Markdown 文本。 */
  raw: string
  alt: string
  /** 去掉尖括号后的目标值。 */
  target: string
  /** 目标是否已经是飞书图片 key。 */
  key: boolean
}

interface Range {
  start: number
  end: number
}

const FEISHU_IMAGE_KEY = /^img_[A-Za-z0-9_-]{4,}$/

export function isFeishuImageKey(value: string): boolean {
  return FEISHU_IMAGE_KEY.test(value.trim())
}

/** 行内代码安全转义：内容里出现反引号时加长围栏并留空格。 */
export function markdownInlineCode(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  if (longest === 0) return `\`${text}\``
  const fence = "`".repeat(longest + 1)
  return `${fence} ${text} ${fence}`
}

/** 代码围栏（``` / ~~~）与闭合行内代码跨度；未闭合的反引号不保护后续图片语法。 */
function protectedRanges(markdown: string): Range[] {
  const ranges: Range[] = []
  const lines: { start: number; end: number; text: string }[] = []
  let lineStart = 0
  for (let index = 0; index <= markdown.length; index += 1) {
    if (index === markdown.length || markdown[index] === "\n") {
      lines.push({ start: lineStart, end: index, text: markdown.slice(lineStart, index) })
      lineStart = index + 1
    }
  }

  let fence: { char: string; length: number; start: number } | undefined
  const inlineSegments: Range[] = []
  for (const line of lines) {
    if (fence) {
      const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line.text)
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length) {
        ranges.push({ start: fence.start, end: line.end })
        fence = undefined
      }
      continue
    }
    const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line.text)
    if (open) {
      fence = { char: open[1]![0]!, length: open[1]!.length, start: line.start }
      continue
    }
    inlineSegments.push({ start: line.start, end: line.end })
  }
  if (fence) {
    // 流式输出截断在代码块中间时，后续内容仍按代码字面量处理。
    ranges.push({ start: fence.start, end: markdown.length })
  }

  for (const segment of inlineSegments) {
    // 跳过落在已保护围栏里的行
    if (ranges.some((range) => segment.start >= range.start && segment.start < range.end)) continue
    let cursor = segment.start
    while (cursor < segment.end) {
      const char = markdown[cursor]
      if (char !== "`") {
        cursor += 1
        continue
      }
      let runEnd = cursor
      while (runEnd < segment.end && markdown[runEnd] === "`") runEnd += 1
      const runLength = runEnd - cursor
      let search = runEnd
      let matchedEnd = -1
      while (search < segment.end) {
        if (markdown[search] !== "`") {
          search += 1
          continue
        }
        let closeEnd = search
        while (closeEnd < segment.end && markdown[closeEnd] === "`") closeEnd += 1
        if (closeEnd - search === runLength) {
          matchedEnd = closeEnd
          break
        }
        search = closeEnd
      }
      if (matchedEnd > 0) {
        ranges.push({ start: cursor, end: matchedEnd })
        cursor = matchedEnd
      } else {
        // 未闭合的反引号按普通文本处理，后面的图片语法仍会被清洗。
        cursor = runEnd
      }
    }
  }

  ranges.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: Range[] = []
  for (const range of ranges) {
    const last = merged[merged.length - 1]
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end)
    else merged.push({ ...range })
  }
  return merged
}

function unescapeMarkdown(text: string): string {
  return text.replace(/\\([\\`*_{}[\]()#+\-.!<>"'])/g, "$1")
}

/** 图片目标只去 Markdown 结构转义，保留 Windows 路径里的反斜杠（例如 \.temp）。 */
function unescapeTarget(text: string): string {
  return text.replace(/\\([\\()<> ])/g, "$1")
}

/** 解析从一个 `![` 开始的完整 Markdown 图片；失败时返回 undefined。 */
function parseImageAt(markdown: string, start: number): Omit<MarkdownImage, "key"> | undefined {
  if (markdown[start] !== "!" || markdown[start + 1] !== "[") return undefined
  let cursor = start + 2
  let altEnd = -1
  while (cursor < markdown.length) {
    const char = markdown[cursor]
    if (char === "\\") {
      cursor += 2
      continue
    }
    if (char === "]") {
      altEnd = cursor
      break
    }
    if (char === "\n" && markdown[cursor + 1] === "\n") return undefined
    cursor += 1
  }
  if (altEnd < 0 || markdown[altEnd + 1] !== "(") return undefined
  const alt = markdown.slice(start + 2, altEnd)
  cursor = altEnd + 2
  while (cursor < markdown.length && /\s/.test(markdown[cursor]!)) cursor += 1
  let targetRaw = ""
  if (markdown[cursor] === "<") {
    cursor += 1
    const targetStart = cursor
    let closed = false
    while (cursor < markdown.length) {
      const char = markdown[cursor]
      if (char === "\\" && cursor + 1 < markdown.length) {
        cursor += 2
        continue
      }
      if (char === ">") {
        closed = true
        break
      }
      if (char === "\n") return undefined
      cursor += 1
    }
    if (!closed) return undefined
    targetRaw = markdown.slice(targetStart, cursor)
    cursor += 1
  } else {
    const targetStart = cursor
    let depth = 0
    while (cursor < markdown.length) {
      const char = markdown[cursor]
      if (char === "\\" && cursor + 1 < markdown.length) {
        cursor += 2
        continue
      }
      if (char === "(") {
        depth += 1
        cursor += 1
        continue
      }
      if (char === ")") {
        if (depth === 0) break
        depth -= 1
        cursor += 1
        continue
      }
      if (/\s/.test(char ?? "") && depth === 0) break
      if (char === "\n") return undefined
      cursor += 1
    }
    targetRaw = markdown.slice(targetStart, cursor)
  }

  while (cursor < markdown.length && /\s/.test(markdown[cursor]!)) cursor += 1
  if (markdown[cursor] === '"' || markdown[cursor] === "'" || markdown[cursor] === "(") {
    const opener = markdown[cursor]!
    const closer = opener === "(" ? ")" : opener
    cursor += 1
    while (cursor < markdown.length) {
      const char = markdown[cursor]
      if (char === "\\" && cursor + 1 < markdown.length) {
        cursor += 2
        continue
      }
      if (char === closer) {
        cursor += 1
        break
      }
      if (char === "\n" && markdown[cursor + 1] === "\n") return undefined
      cursor += 1
    }
    while (cursor < markdown.length && /\s/.test(markdown[cursor]!)) cursor += 1
  }
  if (markdown[cursor] !== ")") return undefined
  const end = cursor + 1
  return {
    start,
    end,
    raw: markdown.slice(start, end),
    alt: unescapeMarkdown(alt.trim()),
    target: unescapeTarget(targetRaw.trim()),
  }
}

/**
 * 宽松兜底：解析失败但形态确实像 `![alt](target)` 时也视为图片语法，
 * 避免模型输出不规范语法（例如裸空格路径）被飞书拒绝。
 */
function parseLenientImageAt(markdown: string, start: number): Omit<MarkdownImage, "key"> | undefined {
  const slice = markdown.slice(start)
  const match = /^!\[([^\]\n]*)\]\(([^)\n]*)\)/.exec(slice)
  if (!match) return undefined
  const inner = match[2]!.trim()
  const target = inner.startsWith("<") && inner.endsWith(">") ? inner.slice(1, -1) : inner
  const raw = match[0]
  return {
    start,
    end: start + raw.length,
    raw,
    alt: unescapeMarkdown((match[1] ?? "").trim()),
    target: unescapeTarget(target.trim()),
  }
}

/** 扫描代码之外的 Markdown 图片；位置按原始文本偏移给出。 */
export function scanMarkdownImages(markdown: string): MarkdownImage[] {
  if (!markdown.includes("![")) return []
  const ranges = protectedRanges(markdown)
  const images: MarkdownImage[] = []
  const inProtected = (index: number): boolean =>
    ranges.some((range) => index >= range.start && index < range.end)
  let cursor = 0
  while (cursor < markdown.length) {
    const start = markdown.indexOf("![", cursor)
    if (start < 0) break
    if (inProtected(start)) {
      cursor = start + 2
      continue
    }
    const parsed = parseImageAt(markdown, start) ?? parseLenientImageAt(markdown, start)
    if (!parsed) {
      cursor = start + 2
      continue
    }
    images.push({ ...parsed, key: isFeishuImageKey(parsed.target) })
    cursor = parsed.end
  }
  return images
}

/** 按扫描结果重建文本；replacer 返回 undefined 表示保留原样。 */
export function replaceMarkdownImages(
  markdown: string,
  images: readonly MarkdownImage[],
  replacer: (image: MarkdownImage) => string | undefined,
): string {
  if (images.length === 0) return markdown
  let output = ""
  let cursor = 0
  for (const image of images) {
    if (image.start < cursor) continue
    const replacement = replacer(image)
    if (replacement === undefined) continue
    output += markdown.slice(cursor, image.start) + replacement
    cursor = image.end
  }
  return output + markdown.slice(cursor)
}

/** 非图片 key 的 Markdown 图片统一占位符：保留 alt 与原始路径，便于用户知道缺了什么。 */
export function imagePlaceholder(image: { alt?: string; target: string }): string {
  const alt = (image.alt ?? "").replace(/\s+/g, " ").trim()
  const label = alt.length > 0 ? ` ${alt}` : ""
  const target = image.target.trim()
  return `🖼️${label}${target ? `（${markdownInlineCode(target)}）` : ""}`
}

export interface SanitizeResult {
  text: string
  removed: MarkdownImage[]
}

/**
 * 清洗任意卡片 Markdown：保留真实 image_key，其余图片语法降级为占位符。
 * `stripKeys` 为 true 时把所有图片（包括 image_key）都降级，用于飞书判定图片失效后的重试。
 */
export function sanitizeMarkdownImages(markdown: string, options: { stripKeys?: boolean } = {}): SanitizeResult {
  const images = scanMarkdownImages(markdown)
  const removed: MarkdownImage[] = []
  const text = replaceMarkdownImages(markdown, images, (image) => {
    if (image.key && !options.stripKeys) return undefined
    removed.push(image)
    return imagePlaceholder(image)
  })
  return { text, removed }
}

/** 遍历卡片 JSON，统一清洗所有 Markdown / lark_md 文本节点。 */
export function sanitizeCard(card: Record<string, unknown>, options: { stripKeys?: boolean } = {}): Record<string, unknown> {
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    if (typeof value !== "object" || value === null) return
    const record = value as Record<string, unknown>
    const tag = record.tag
    if ((tag === "markdown" || tag === "lark_md") && typeof record.content === "string") {
      record.content = sanitizeMarkdownImages(record.content, options).text
    }
    for (const key of Object.keys(record)) walk(record[key])
  }
  walk(card)
  return card
}

/**
 * 飞书卡片 Markdown 的代码围栏规范化与安全分片。
 *
 * 飞书卡片要求代码围栏位于行首；模型输出在列表项里的围栏常带缩进，
 * 直接发送会导致整个代码块不显示。这里统一去掉列表缩进、补全未闭合围栏，
 * 并在超长正文分片时把代码块切成各自闭合的片段。
 */

export interface FenceSpec {
  /** 原始围栏标记，如 ``` 或 ~~~。 */
  marker: string
  char: string
  length: number
  info: string
}

export interface FenceOpening {
  indent: string
  fence: FenceSpec
}

export interface FenceBlock {
  /** 起始偏移（开围栏行首）。 */
  start: number
  /** 结束偏移（闭围栏行尾；未闭合时为文本末尾）。 */
  end: number
  indent: string
  fence: FenceSpec
  closed: boolean
}

interface LineSlice {
  start: number
  end: number
  text: string
}

interface TextBlock {
  kind: "text"
  lines: string[]
}

interface FenceBlockLines {
  kind: "fence"
  opener: string
  closer: string
  contentLines: string[]
}

type MarkdownBlock = TextBlock | FenceBlockLines

function stripCarriageReturn(text: string): string {
  return text.endsWith("\r") ? text.slice(0, -1) : text
}

function splitLinesWithOffsets(markdown: string): LineSlice[] {
  const lines: LineSlice[] = []
  let lineStart = 0
  for (let index = 0; index <= markdown.length; index += 1) {
    if (index === markdown.length || markdown[index] === "\n") {
      lines.push({ start: lineStart, end: index, text: markdown.slice(lineStart, index) })
      lineStart = index + 1
    }
  }
  return lines
}

/** 解析一行是否是围栏代码块的起始行（允许列表项缩进）。 */
export function parseFenceOpening(line: string): FenceOpening | undefined {
  const text = stripCarriageReturn(line)
  const match = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(text)
  if (!match) return undefined
  const indent = match[1] ?? ""
  const marker = match[2]!
  const info = match[3] ?? ""
  const char = marker[0]!
  if (char === "`" && info.includes("`")) return undefined
  return { indent, fence: { marker, char, length: marker.length, info } }
}

/** 判断一行是否闭合给定围栏；闭合围栏最多比开围栏多缩进 3 个空白。 */
export function isFenceClosing(line: string, fence: Pick<FenceSpec, "char" | "length">, maxIndent = 3): boolean {
  const text = stripCarriageReturn(line)
  const match = /^([ \t]*)(`{3,}|~{3,})[ \t]*$/.exec(text)
  if (!match) return false
  const marker = match[2]!
  if (marker[0] !== fence.char || marker.length < fence.length) return false
  return (match[1]?.length ?? 0) <= maxIndent
}

function parseListMarker(line: string): { contentIndent: number } | undefined {
  const match = /^([ \t]*)([-+*]|\d{1,9}[.)])(?:([ \t]+)|$)/.exec(line)
  if (!match) return undefined
  const leading = match[1]?.length ?? 0
  const marker = match[2] ?? ""
  const spacing = match[3] ?? " "
  return { contentIndent: leading + marker.length + spacing.length }
}

function trimListStack(stack: number[], maxIndent: number): void {
  while (stack.length > 0 && stack[stack.length - 1]! > maxIndent) stack.pop()
}

function updateListStack(stack: number[], line: string): void {
  const text = stripCarriageReturn(line)
  if (text.trim().length === 0) return
  const marker = parseListMarker(text)
  if (marker) {
    trimListStack(stack, marker.contentIndent)
    if (stack[stack.length - 1] !== marker.contentIndent) stack.push(marker.contentIndent)
    return
  }
  const leading = /^[ \t]*/.exec(text)?.[0].length ?? 0
  trimListStack(stack, leading)
}

/**
 * 1～3 空格的缩进是标准围栏语法；4 个及以上空格只有在列表项的内容缩进范围内
 * 才视为列表内代码围栏，避免误改普通的四空格缩进代码块。
 */
function fenceAllowedInContext(open: FenceOpening, listStack: readonly number[]): boolean {
  const indent = open.indent.length
  if (indent <= 3) return true
  return listStack.some((base) => indent >= base && indent <= base + 3)
}

/** 扫描 Markdown 中所有 fenced code block，偏移按原始文本计算。 */
export function scanFencedCodeBlocks(markdown: string): FenceBlock[] {
  const blocks: FenceBlock[] = []
  const listStack: number[] = []
  let active: { start: number; indent: string; fence: FenceSpec; closeMaxIndent: number } | undefined
  for (const line of splitLinesWithOffsets(markdown)) {
    const text = stripCarriageReturn(line.text)
    if (active) {
      if (isFenceClosing(text, active.fence, active.closeMaxIndent)) {
        blocks.push({ start: active.start, end: line.end, indent: active.indent, fence: active.fence, closed: true })
        active = undefined
      }
      continue
    }
    const open = parseFenceOpening(text)
    if (open && fenceAllowedInContext(open, listStack)) {
      trimListStack(listStack, open.indent.length)
      active = { start: line.start, indent: open.indent, fence: open.fence, closeMaxIndent: open.indent.length + 3 }
      continue
    }
    updateListStack(listStack, text)
  }
  if (active) {
    blocks.push({ start: active.start, end: markdown.length, indent: active.indent, fence: active.fence, closed: false })
  }
  return blocks
}

/** 按列表缩进移除每行开头至多 indent 长度的空白，保留代码自身的相对缩进。 */
function dedentBy(line: string, indent: string): string {
  if (!indent || line.length === 0) return line
  if (line.startsWith(indent)) return line.slice(indent.length)
  let index = 0
  while (index < line.length && index < indent.length && (line[index] === " " || line[index] === "\t")) {
    index += 1
  }
  return line.slice(index)
}

/**
 * 规范化飞书卡片 Markdown 中的代码围栏：
 * - 去掉围栏及其内容的列表缩进，让开闭围栏落在行首；
 * - 流式输出或被截断的正文如果停在代码块内，自动补上闭合围栏。
 * 输出可再次传入并保持不变。
 */
export function normalizeCardMarkdown(markdown: string): string {
  if (!markdown.includes("```") && !markdown.includes("~~~")) return markdown
  const source = markdown.includes("\r") ? markdown.replace(/\r\n?/g, "\n") : markdown
  const lines = source.split("\n")
  const output: string[] = []
  const listStack: number[] = []
  let active: { indent: string; fence: FenceSpec; closeMaxIndent: number } | undefined
  for (const line of lines) {
    if (active) {
      if (isFenceClosing(line, active.fence, active.closeMaxIndent)) {
        output.push(line.trimStart())
        active = undefined
      } else {
        output.push(dedentBy(line, active.indent))
      }
      continue
    }
    const open = parseFenceOpening(line)
    if (open && fenceAllowedInContext(open, listStack)) {
      trimListStack(listStack, open.indent.length)
      output.push(line.slice(open.indent.length))
      active = { indent: open.indent, fence: open.fence, closeMaxIndent: open.indent.length + 3 }
    } else {
      updateListStack(listStack, line)
      output.push(line)
    }
  }
  if (active) output.push(active.fence.marker)
  return output.join("\n")
}

function splitMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.split("\n")
  const blocks: MarkdownBlock[] = []
  let textLines: string[] = []
  const flushText = (): void => {
    if (textLines.length === 0) return
    blocks.push({ kind: "text", lines: textLines })
    textLines = []
  }

  let index = 0
  while (index < lines.length) {
    const line = lines[index]!
    const parsedOpen = parseFenceOpening(line)
    const open = parsedOpen && parsedOpen.indent.length === 0 ? parsedOpen : undefined
    if (open) {
      flushText()
      const blockLines: string[] = [line]
      index += 1
      while (index < lines.length) {
        const current = lines[index]!
        blockLines.push(current)
        index += 1
        if (isFenceClosing(current, open.fence)) break
      }
      const closer = isFenceClosing(blockLines.at(-1) ?? "", open.fence) ? blockLines.at(-1)! : open.fence.marker
      blocks.push({
        kind: "fence",
        opener: blockLines[0]!,
        closer,
        contentLines: blockLines.slice(1, blockLines.length - 1),
      })
      continue
    }
    if (line.trim().length === 0) {
      flushText()
      index += 1
      continue
    }
    textLines.push(line)
    index += 1
  }
  flushText()
  return blocks
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

/** 按字符数硬切，尽量避免把代理对拆成两半。 */
function splitByLength(text: string, size: number): string[] {
  const limit = Math.max(1, Math.floor(size))
  const chunks: string[] = []
  let offset = 0
  while (offset < text.length) {
    let end = Math.min(text.length, offset + limit)
    if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) {
      end -= 1
      if (end === offset) end = Math.min(text.length, offset + 2)
    }
    chunks.push(text.slice(offset, end))
    offset = end
  }
  return chunks.length > 0 ? chunks : [""]
}

function splitFenceBlock(block: FenceBlockLines, limit: number): string[] {
  const full = [block.opener, ...block.contentLines, block.closer].join("\n")
  if (full.length <= limit) return [full]

  const overhead = block.opener.length + block.closer.length + 2
  const available = Math.max(1, limit - overhead)
  const groups: string[][] = []
  let current: string[] = []
  let currentLength = 0
  const flush = (): void => {
    if (current.length === 0) return
    groups.push(current)
    current = []
    currentLength = 0
  }

  for (const line of block.contentLines) {
    if (line.length > available) {
      flush()
      const pieces = splitByLength(line, available)
      pieces.forEach((piece, pieceIndex) => {
        if (pieceIndex < pieces.length - 1) {
          groups.push([piece])
        } else {
          current = [piece]
          currentLength = piece.length
        }
      })
      continue
    }
    if (current.length > 0 && currentLength + 1 + line.length > available) flush()
    if (current.length === 0) {
      current = [line]
      currentLength = line.length
    } else {
      current.push(line)
      currentLength += 1 + line.length
    }
  }
  flush()
  if (groups.length === 0) groups.push([])
  return groups.map((lines) => [block.opener, ...lines, block.closer].join("\n"))
}

function splitTextBlock(block: TextBlock, limit: number): string[] {
  const full = block.lines.join("\n")
  if (full.length <= limit) return [full]
  const pieces: string[] = []
  let current: string[] = []
  let currentLength = 0
  const flush = (): void => {
    if (current.length === 0) return
    pieces.push(current.join("\n"))
    current = []
    currentLength = 0
  }

  for (const line of block.lines) {
    if (line.length > limit) {
      flush()
      const parts = splitByLength(line, limit)
      parts.forEach((part, partIndex) => {
        if (partIndex < parts.length - 1) {
          pieces.push(part)
        } else {
          current = [part]
          currentLength = part.length
        }
      })
      continue
    }
    if (current.length > 0 && currentLength + 1 + line.length > limit) flush()
    if (current.length === 0) {
      current = [line]
      currentLength = line.length
    } else {
      current.push(line)
      currentLength += 1 + line.length
    }
  }
  flush()
  return pieces.length > 0 ? pieces : [full]
}

/**
 * 按卡片字符预算拆分 Markdown：
 * - 优先在 Markdown 块边界拆分；
 * - 代码块超长时切成多片，每片都带完整的开闭围栏和原来的语言标记。
 * 返回的每一片都可以直接作为一张卡片的正文。
 */
export function splitCardMarkdown(markdown: string, maxChars: number): string[] {
  const limit = Math.max(100, Math.floor(Number.isFinite(maxChars) ? maxChars : 100))
  const normalized = normalizeCardMarkdown(markdown)
  if (normalized.length <= limit) return [normalized]

  const pieces: string[] = []
  for (const block of splitMarkdownBlocks(normalized)) {
    if (block.kind === "fence") pieces.push(...splitFenceBlock(block, limit))
    else pieces.push(...splitTextBlock(block, limit))
  }

  const chunks: string[] = []
  let current = ""
  for (const piece of pieces) {
    if (piece.length === 0) continue
    if (current.length === 0) {
      current = piece
      continue
    }
    if (current.length + 2 + piece.length <= limit) {
      current = `${current}\n\n${piece}`
    } else {
      chunks.push(current)
      current = piece
    }
  }
  if (current.length > 0) chunks.push(current)
  return chunks.length > 0 ? chunks : [normalized]
}

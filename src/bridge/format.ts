/** 指令结果统一回显实际执行的指令；前缀匹配时附带用户的原始输入。 */
export interface CommandEcho {
  /** 实际执行的指令名，不含斜杠。 */
  name: string
  /** 用户输入的原始前缀；与 name 相同或省略时不展示。 */
  typed?: string
}

function commandEchoSuffix(echo: CommandEcho, typedMarkdown: boolean): string {
  const typed = echo.typed?.trim()
  if (!typed || typed.toLowerCase() === echo.name.toLowerCase()) return ""
  return typedMarkdown ? `（由 \`/${typed}\` 匹配）` : `（由 /${typed} 匹配）`
}

/** 纯文本消息使用的回显行，例如“已执行 /status（由 /stat 匹配）”。 */
export function commandEchoText(echo: CommandEcho): string {
  return `已执行 /${echo.name}${commandEchoSuffix(echo, false)}`
}

/** 卡片使用的回显行，指令名与原始输入都按行内代码渲染。 */
export function commandEchoMarkdown(echo: CommandEcho): string {
  return `**已执行** \`/${echo.name}\`${commandEchoSuffix(echo, true)}`
}

export function oneLine(text: string, max = 200): string {
  const normalized = text.replace(/\s+/g, " ").trim()
  return normalized.length <= max ? normalized : `${normalized.slice(0, max - 1)}…`
}

/** 保留开头，超出时截断并标注省略的字符数。 */
export function truncateHead(text: string, max: number): { text: string; omitted: number } {
  if (max <= 0 || text.length <= max) return { text, omitted: 0 }
  return { text: text.slice(0, max), omitted: text.length - max }
}

/** 保留结尾，适合流式输出与思考过程。 */
export function truncateTail(text: string, max: number): { text: string; omitted: number } {
  if (max <= 0 || text.length <= max) return { text, omitted: 0 }
  return { text: text.slice(text.length - max), omitted: text.length - max }
}

/** 保留最后 maxLines 行，返回被省略的行数与内容。 */
export function tailLines(text: string, maxLines: number): { text: string; omittedLines: number } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n")
  if (lines.length <= maxLines) return { text: lines.join("\n"), omittedLines: 0 }
  return { text: lines.slice(lines.length - maxLines).join("\n"), omittedLines: lines.length - maxLines }
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "-"
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  if (minutes < 60) return rest === 0 ? `${minutes}m` : `${minutes}m${rest}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h${minutes % 60}m`
}

export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0"
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`
  return String(Math.round(tokens))
}

/** 上下文长度的统一展示规则：不足 4k 用原始值，否则以 k 为单位保留两位小数。 */
export function formatContextSize(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0"
  if (tokens < 4000) return String(Math.round(tokens))
  return `${(tokens / 1000).toFixed(2)}k`
}

/** 生成阶段的平均速率，单位 token/s。 */
export function formatRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return ""
  return `${rate >= 10 ? Math.round(rate) : rate.toFixed(1)} tok/s`
}

export function formatCost(cost: number): string {
  if (!Number.isFinite(cost) || cost <= 0) return ""
  if (cost < 0.01) return `$${cost.toFixed(4)}`
  return `$${cost.toFixed(2)}`
}

/** 卡片底部的用量快照。tokens 含输入的展示值，rate 只取生成阶段。 */
export interface UsageInfo {
  model?: string
  agent?: string
  durationMs: number
  tokens?: number
  /** 最近一次模型调用结束时的上下文窗口占用，与 TUI 一致：input + output + reasoning + cache。 */
  contextUsed?: number
  /** 模型声明的上下文上限。 */
  contextLimit?: number
  rate?: number
  cost?: number
}

/** 所有结果类卡片共用的底部用量行：模型 · agent · 耗时 · tokens · 上下文 · 速率 · 费用。 */
export function formatUsageLine(input: UsageInfo, details: boolean): string {
  const parts: string[] = []
  if (input.model) parts.push(input.model)
  if (input.agent) parts.push(`agent ${input.agent}`)
  parts.push(formatDuration(input.durationMs))
  if (details) {
    if (input.tokens) parts.push(`${formatTokens(input.tokens)} tokens`)
    if (input.contextUsed && input.contextLimit) {
      parts.push(`上下文 ${formatContextSize(input.contextUsed)}/${formatContextSize(input.contextLimit)}`)
    }
    const rate = formatRate(input.rate ?? 0)
    if (rate) parts.push(rate)
    const cost = formatCost(input.cost ?? 0)
    if (cost) parts.push(cost)
  }
  return parts.join(" · ")
}

const TOOL_STATUS_ICONS: Record<string, string> = {
  running: "🔄",
  done: "✅",
  error: "❌",
}

/** 状态图标：表达这一步是否还在跑、成功还是失败。 */
export function toolStatusIcon(status: "running" | "done" | "error"): string {
  return TOOL_STATUS_ICONS[status] ?? "•"
}

/** 工具名片段对应的身份图标，越靠后的片段越具体（如 browser_click 取 click）。 */
const TOOL_TOKEN_EMOJIS: Record<string, string> = {
  read: "📖",
  cat: "📖",
  open: "📖",
  write: "📝",
  create: "📝",
  save: "📝",
  mkdir: "📝",
  touch: "📝",
  append: "📝",
  edit: "✏️",
  multiedit: "✏️",
  replace: "✏️",
  modify: "✏️",
  rename: "✏️",
  patch: "🩹",
  delete: "🗑️",
  remove: "🗑️",
  rm: "🗑️",
  trash: "🗑️",
  grep: "🔍",
  search: "🔍",
  codesearch: "🔍",
  find: "🔍",
  query: "🔍",
  lookup: "🔍",
  glob: "🔎",
  list: "📁",
  ls: "📁",
  dir: "📁",
  folder: "📁",
  shell: "💻",
  bash: "💻",
  exec: "💻",
  execute: "⚡",
  codemode: "⚡",
  command: "💻",
  cmd: "💻",
  run: "💻",
  terminal: "💻",
  powershell: "💻",
  webfetch: "🌐",
  fetch: "🌐",
  download: "🌐",
  http: "🌐",
  url: "🌐",
  page: "🌐",
  browser: "🌐",
  playwright: "🌐",
  websearch: "🌍",
  web: "🌍",
  navigate: "🧭",
  goto: "🧭",
  click: "🖱️",
  tap: "🖱️",
  mouse: "🖱️",
  hover: "🖱️",
  type: "⌨️",
  typing: "⌨️",
  keyboard: "⌨️",
  key: "⌨️",
  press: "⌨️",
  screenshot: "📸",
  snapshot: "📸",
  capture: "📸",
  state: "📸",
  scroll: "🖲️",
  drag: "✋",
  drop: "✋",
  task: "🤖",
  subagent: "🤖",
  agent: "🤖",
  delegate: "🤖",
  todo: "📋",
  todos: "📋",
  todowrite: "📋",
  todoread: "📋",
  plan: "📋",
  skill: "🧩",
  question: "❓",
  ask: "❓",
  confirm: "❓",
  wait: "⏱️",
  sleep: "⏱️",
  delay: "⏱️",
  timer: "⏱️",
  lsp: "🧭",
  symbol: "🧭",
  diagnostic: "🧭",
  feishu: "📨",
  lark: "📨",
  message: "📨",
  notify: "📨",
  email: "📨",
  mail: "📨",
  memory: "💾",
  remember: "💾",
  image: "🎨",
  draw: "🎨",
  paint: "🎨",
  video: "🎬",
  apps: "🪟",
  app: "🪟",
  window: "🪟",
}

/**
 * 工具身份图标：与状态图标并列，用来一眼分辨这一步在读取、编辑还是搜索。
 * 名字按 `_`、`-`、`.`、`:` 与驼峰拆成片段，从后往前匹配，未知工具回退为 ⚙️。
 */
export function toolEmoji(name: string): string {
  const normalized = name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
  if (normalized.length === 0) return "⚙️"
  const segments = normalized.split(/[^a-z0-9]+/).filter((segment) => segment.length > 0)
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const emoji = TOOL_TOKEN_EMOJIS[segments[index]!]
    if (emoji) return emoji
  }
  return "⚙️"
}

function pick(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === "string" && value.length > 0) return value
  }
  return undefined
}

function parseInput(input: unknown): Record<string, unknown> | undefined {
  if (typeof input === "object" && input !== null) return input as Record<string, unknown>
  if (typeof input !== "string") return undefined
  try {
    const parsed: unknown = JSON.parse(input)
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/** 从工具输入中提取一行可读摘要；未知工具回退为截断后的原始输入。 */
export function summarizeToolInput(name: string, input: unknown, max = 160): string {
  const record = parseInput(input)
  if (!record) {
    if (typeof input === "string" && input.trim().length > 0) return oneLine(input, max)
    return ""
  }

  const command = pick(record, ["command", "cmd"])
  if (command) return oneLine(command, max)
  const path = pick(record, ["filePath", "file_path", "path", "file", "directory", "notebook_path"])
  const pattern = pick(record, ["pattern", "query", "url"])
  const description = pick(record, ["description", "title", "subject"])

  if (name === "grep" && pattern) return oneLine(path ? `${pattern}  ${path}` : pattern, max)
  if (path && pattern) return oneLine(`${pattern}  ${path}`, max)
  if (path) return oneLine(path, max)
  if (pattern) return oneLine(pattern, max)
  if (description) return oneLine(description, max)

  try {
    return oneLine(JSON.stringify(record), max)
  } catch {
    return ""
  }
}

/** 把工具输出压缩成可放在卡片里的短文本。 */
export function summarizeToolOutput(content: unknown, max: number): string {
  if (typeof content === "string") return oneLine(content, max)
  if (!Array.isArray(content)) return ""
  const parts: string[] = []
  for (const item of content) {
    if (typeof item === "string") {
      parts.push(item)
      continue
    }
    if (typeof item === "object" && item !== null) {
      const record = item as Record<string, unknown>
      if (typeof record.text === "string") parts.push(record.text)
      else if (typeof record.uri === "string") parts.push(record.uri)
    }
  }
  return oneLine(parts.join(" "), max)
}

/** 估算一段文本的展示长度，用于卡片预算。 */
export function displayLength(text: string): number {
  return text.length
}

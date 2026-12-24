import { oneLine } from "../bridge/format"
import { sanitizeCard } from "./markdown-images"

export type CardElement = Record<string, unknown>

export type HeaderColor =
  | "blue"
  | "wathet"
  | "turquoise"
  | "green"
  | "yellow"
  | "orange"
  | "red"
  | "carmine"
  | "violet"
  | "purple"
  | "indigo"
  | "grey"
  | "default"

export const COLORS = {
  progress: "grey",
  permission: "purple",
  done: "green",
  error: "red",
  question: "yellow",
  info: "grey",
  cancelled: "grey",
  plan: "orange",
  warning: "orange",
} as const satisfies Record<string, HeaderColor>

export interface CardSpec {
  title: string
  template: HeaderColor
  elements: CardElement[]
  summary?: string
}

/** 飞书卡片的硬限制上界；留一点余量，避免平台侧按更严格口径拒绝。 */
export const CARD_LIMITS = {
  maxElements: 190,
  maxJsonBytes: 27_000,
  maxElementChars: 29_000,
} as const

const CLIP_NOTICE = "\n\n…（内容过长，已截断）"
const DROP_NOTICE = "…（内容过多，部分内容已省略）"

function clampStrings(value: unknown, maxChars: number): void {
  if (Array.isArray(value)) {
    for (const item of value) clampStrings(item, maxChars)
    return
  }
  if (typeof value !== "object" || value === null) return
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    const child = record[key]
    if (typeof child === "string") {
      if (child.length > maxChars) record[key] = `${child.slice(0, maxChars)}${CLIP_NOTICE}`
    } else {
      clampStrings(child, maxChars)
    }
  }
}

interface StringHolder {
  holder: Record<string, unknown> | unknown[]
  key: string | number
  value: string
}

function findLongestString(value: unknown, best: StringHolder | undefined): StringHolder | undefined {
  if (typeof value === "string") return best
  if (Array.isArray(value)) {
    let current = best
    for (let index = 0; index < value.length; index += 1) {
      const item = value[index]
      if (typeof item === "string") {
        if (!current || item.length > current.value.length) current = { holder: value, key: index, value: item }
      } else {
        current = findLongestString(item, current)
      }
    }
    return current
  }
  if (typeof value !== "object" || value === null) return best
  const record = value as Record<string, unknown>
  let current = best
  for (const key of Object.keys(record)) {
    const item = record[key]
    if (typeof item === "string") {
      if (!current || item.length > current.value.length) current = { holder: record, key, value: item }
    } else {
      current = findLongestString(item, current)
    }
  }
  return current
}

/**
 * 把卡片裁到飞书元素数、JSON 体积与单元素字符数预算内。
 * 优先丢弃中段内容（过程卡的历史工具、提问卡的多余字段），保留标题与尾部状态。
 */
export function fitCard(
  card: Record<string, unknown>,
  limits: { maxElements: number; maxJsonBytes: number; maxElementChars: number } = CARD_LIMITS,
): Record<string, unknown> {
  clampStrings(card, limits.maxElementChars)
  const body = card.body as { elements?: unknown[] } | undefined
  const elements = body?.elements
  if (!Array.isArray(elements)) return card

  let dropped = false
  while (elements.length > limits.maxElements) {
    const index = elements.length > 4 ? 2 : elements.length - 2
    if (index < 1) break
    elements.splice(index, 1)
    dropped = true
  }

  let guard = 0
  while (Buffer.byteLength(JSON.stringify(card), "utf8") > limits.maxJsonBytes && guard < 200) {
    guard += 1
    if (elements.length > 4) {
      elements.splice(2, 1)
      dropped = true
      continue
    }
    const holder = findLongestString(card, undefined)
    if (!holder || holder.value.length <= 300) break
    const next = `${holder.value.slice(0, Math.max(200, Math.floor(holder.value.length * 0.6)))}${CLIP_NOTICE}`
    ;(holder.holder as Record<string | number, unknown>)[holder.key] = next
  }

  if (dropped) {
    // 用提示占据一个已被裁掉的位置，不再额外增加元素数。
    const index = Math.min(2, Math.max(0, elements.length - 1))
    elements.splice(index, 1, md(DROP_NOTICE))
  }
  return card
}

/** 统一的 Card 2.0 外壳。共享卡片、可更新、全宽。 */
export function buildCard(spec: CardSpec): Record<string, unknown> {
  return fitCard(sanitizeCard({
    schema: "2.0",
    config: {
      update_multi: true,
      width_mode: "fill",
      summary: { content: spec.summary ?? spec.title },
    },
    header: {
      template: spec.template,
      title: { tag: "plain_text", content: spec.title },
    },
    body: { elements: spec.elements },
  }))
}

export function md(content: string): CardElement {
  return { tag: "markdown", content }
}

export interface SessionCardStatus {
  /** 状态图标；标题与底部归属行共用。 */
  icon: string
  /** 底部归属行的简短状态文案。 */
  label: string
  /** 底部归属行附加的类别，例如过程卡的“执行过程”。 */
  kind?: string
  /** 标题末尾的分页进度，例如 1/3。 */
  page?: string
}

/** 会话卡片状态的单一真相源：标题只取图标，底部归属行取图标与简短文案。 */
export const SESSION_STATUS = {
  progressRunning: { icon: "⏳", label: "工作中", kind: "执行过程" },
  progressSubagent: { icon: "⚪", label: "子任务运行中", kind: "执行过程" },
  progressDone: { icon: "⭕", label: "完成", kind: "执行过程" },
  progressError: { icon: "🔴", label: "出错", kind: "执行过程" },
  progressCancelled: { icon: "⚪", label: "已取消", kind: "执行过程" },
  resultDone: { icon: "🟢", label: "完成" },
  planDone: { icon: "🟠", label: "计划完成" },
  error: { icon: "🔴", label: "出错" },
  cancelled: { icon: "⚪", label: "已取消" },
  permission: { icon: "🟣", label: "权限请求" },
  question: { icon: "⌨️", label: "需要回答" },
  assistantReply: { icon: "💬", label: "AI 回复" },
  userInput: { icon: "🎤", label: "用户输入" },
  newSession: { icon: "🆕", label: "新会话" },
  history: { icon: "📜", label: "历史" },
  retryRetrying: { icon: "🟠", label: "重试中" },
  retryRecovered: { icon: "🟢", label: "已恢复" },
  retryFailed: { icon: "🔴", label: "未恢复" },
  retryCancelled: { icon: "⚪", label: "已取消" },
} as const satisfies Record<string, SessionCardStatus>

/** 焦点会话统一用靶子图标，其余会话用对话气泡；标题与底部归属行必须一致。 */
export function sessionScopeIcon(isFocus: boolean): string {
  return isFocus ? "🎯" : "💬"
}

/** 底部归属行的会话范围文案，与标题里的范围图标同源。 */
function sessionScopeLabel(isFocus: boolean): string {
  return `${sessionScopeIcon(isFocus)} ${isFocus ? "焦点" : "其他"}`
}

/** 会话卡片标题固定为“范围图标+状态图标 · 会话标题”，简洁且在聊天列表里容易定位。 */
export function sessionCardTitle(input: { isFocus: boolean; status: SessionCardStatus; sessionTitle: string }): string {
  const page = input.status.page ? ` · ${input.status.page}` : ""
  return `${sessionScopeIcon(input.isFocus)}${input.status.icon} · ${input.sessionTitle}${page}`
}

/** lark_md 的行内代码：内容里出现反引号时加长围栏并留空格，避免提前闭合。 */
function inlineCode(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  if (longest === 0) return `\`${text}\``
  const fence = "`".repeat(longest + 1)
  return `${fence} ${text} ${fence}`
}

/**
 * 会话卡片底部的归属信息：范围与状态、会话标题、工作区路径。
 * 用 12px 灰色小字和行内代码，比代码块省纵向空间；长路径仍完整展示，也不影响复制。
 */
export function sessionFooter(input: {
  sessionTitle?: string
  directory?: string
  isFocus?: boolean
  status?: SessionCardStatus
}): CardElement | undefined {
  const title = input.sessionTitle ? oneLine(input.sessionTitle, 120) : ""
  const directory = input.directory?.trim()
  const lines: string[] = []
  if (input.status && input.isFocus !== undefined) {
    const kind = input.status.kind ? ` · ${input.status.kind}` : ""
    lines.push(`${sessionScopeLabel(input.isFocus)} · ${input.status.icon} ${input.status.label}${kind}`)
  }
  if (title) lines.push(`📋 会话：${title}`)
  if (directory) lines.push(`📂 工作区：${inlineCode(directory)}`)
  if (lines.length === 0) return undefined
  return {
    tag: "div",
    text: { tag: "lark_md", content: lines.join("\n"), text_size: "notation", text_color: "grey" },
  }
}

export function panel(title: string, elements: CardElement[], expanded: boolean): CardElement {
  return {
    tag: "collapsible_panel",
    expanded,
    header: { title: { tag: "plain_text", content: title } },
    elements,
  }
}

export type ButtonType = "primary" | "default" | "danger"

export interface ButtonOptions {
  /** 置灰并阻止点击；飞书按钮的 disabled 字段。 */
  disabled?: boolean
  /** 禁用后点击时的说明文案。 */
  disabledTips?: string
}

export function button(
  text: string,
  value: Record<string, unknown>,
  type: ButtonType = "default",
  options: ButtonOptions = {},
): CardElement {
  const element: CardElement = {
    tag: "button",
    text: { tag: "plain_text", content: text },
    type,
    behaviors: [{ type: "callback", value }],
  }
  if (options.disabled) {
    element.disabled = true
    if (options.disabledTips) {
      element.disabled_tips = { tag: "plain_text", content: options.disabledTips }
    }
  }
  return element
}

/**
 * 列表行：操作按钮与说明文字同处一行。
 * 按钮在左列按内容宽度自适应，说明在右列占满剩余宽度，
 * 避免按钮悬空在两条内容之间导致对应关系不清。
 * flex_mode 固定 none：窄屏也不把两列拆成上下堆叠。
 */
export function listRow(action: CardElement, content: CardElement): CardElement {
  return {
    tag: "column_set",
    flex_mode: "none",
    horizontal_spacing: "8px",
    columns: [
      { tag: "column", width: "auto", elements: [action] },
      { tag: "column", width: "weighted", weight: 5, elements: [content] },
    ],
  }
}

export function hr(): CardElement {
  return { tag: "hr" }
}

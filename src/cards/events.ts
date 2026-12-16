import type { RemoteConfig } from "../config"
import type { ActivityStats } from "../activity"
import type { DirectoryEntry } from "../directory"
import type { HistoryTurn } from "../history"
import { paginateHistory } from "../history"
import { formatSystemMemory, type SystemMemory } from "../system"
import { commandEchoMarkdown, formatContextSize, formatUsageLine, oneLine, truncateHead, type CommandEcho, type UsageInfo } from "../bridge/format"
import { formatRetryWait } from "../session-error"
import { BUILTIN_HELP, type BuiltinHelp } from "../help"
import { MODEL_PAGE_SIZE, modelKey, modelPageCount, recentKeys, type ModelRef, type ModelSummary } from "../models"
import { ACTION, focusButton } from "./actions"
import { normalizeCardMarkdown, splitCardMarkdown } from "./card-markdown"
import { markdownInlineCode } from "./markdown-images"
import type { OmittedImage } from "../card-images"
import { buildCard, button, COLORS, hr, listRow, md, panel, sessionCardTitle, sessionFooter, SESSION_STATUS, type ButtonType, type CardElement, type HeaderColor, type SessionCardStatus } from "./schema"

export interface SessionSummary {
  id: string
  title: string
  directory: string
  agent?: string
  busy?: boolean
}

/** 会话列表每页条数；卡片的翻页按钮与 hub 的取页逻辑共用这个值。 */
export const SESSION_PAGE_SIZE = 10

export function sessionPageCount(total: number): number {
  return Math.max(1, Math.ceil(total / SESSION_PAGE_SIZE))
}

export interface FormFieldView {
  key: string
  title: string
  type: string
  required: boolean
  description?: string
  options?: { value: string; label: string; description?: string }[]
  /** 带选项的字段仍允许自定义文本（提问工具固定开启）。 */
  custom?: boolean
  minItems?: number
  maxItems?: number
}

export interface FormView {
  formID: string
  sessionID: string
  sessionTitle: string
  directory?: string
  title: string
  fields: FormFieldView[]
  answers: Record<string, string | number | boolean | string[]>
  selections: Record<string, string[]>
  isFocus: boolean
  /** AI 在提问前的正文；短内容直接嵌在提问卡里。 */
  context?: string
  /** 正文过长时已作为单独卡片发送，提问卡只留一行提示。 */
  contextSeparate?: boolean
  /** 正文里未能内嵌到飞书的图片。 */
  contextOmittedImages?: OmittedImage[]
}

/** 交互卡片内嵌 AI 正文的上限；超过时单独发送，避免操作卡被撑大。 */
export const CONTEXT_INLINE_MAX_CHARS = 800
const CONTEXT_PANEL_TITLE = "💬 AI 之前的回复"

/** 权限请求对应的工具调用；资源为通配符时用来展示 AI 实际尝试执行的内容。 */
export interface PermissionToolCall {
  name: string
  input?: unknown
}

/** 权限请求的完整内容；结算时用它重绘，保留批准/拒绝前看到的细节。 */
export interface PermissionView {
  requestID: string
  sessionID: string
  sessionTitle: string
  isFocus: boolean
  action: string
  resources: string[]
  message?: string
  metadata?: Record<string, unknown>
  /** 工具调用来源对应的名称与输入；仅当权限资源无法给出具体范围时补充。 */
  toolCall?: PermissionToolCall
  directory?: string
  /** AI 在请求权限前的正文；短内容直接嵌入，过长时由调用方单独发送。 */
  context?: string
  contextSeparate?: boolean
  /** 正文里未能内嵌到飞书的图片。 */
  contextOmittedImages?: OmittedImage[]
}

/** 权限卡详情（路径、命令、diff、工具输入）各自的上限，避免单张卡片超出飞书预算。 */
const PERMISSION_DETAIL_MAX_CHARS = 4_000
const PERMISSION_DIFF_MAX_FILES = 4
const PERMISSION_EXTRA_MAX_ITEMS = 12

const PERMISSION_ACTION_LABELS: Record<string, string> = {
  shell: "执行命令",
  read: "读取文件",
  edit: "修改文件",
  external_directory: "访问工作区以外的路径",
  webfetch: "访问网址",
  websearch: "联网搜索",
}

const PERMISSION_METADATA_LABELS: Record<string, string> = {
  root: "根目录",
  path: "路径",
  include: "文件匹配",
  literal: "按字面匹配",
  caseSensitive: "区分大小写",
  hidden: "包含隐藏项",
  limit: "数量上限",
  reason: "原因",
  url: "网址",
  format: "格式",
  query: "查询",
  timeout: "超时（毫秒）",
  kind: "类型",
  server: "MCP 服务器",
  uri: "MCP 资源",
  app: "MCP 应用",
}

/** 资源字段的含义随权限动作变化，标签要跟着变，用户才知道自己在批准什么。 */
function permissionResourceLabel(action: string): string {
  switch (action) {
    case "shell": return "命令"
    case "webfetch": return "网址"
    case "websearch": return "查询"
    case "glob":
    case "grep": return "搜索条件"
    case "read":
    case "edit":
    case "external_directory": return "路径"
    default: return "请求资源"
  }
}

function permissionActionText(action: string): string {
  const label = PERMISSION_ACTION_LABELS[action]
  return label ? `${action}（${label}）` : action
}

/** 指令结果卡片在顶部回显实际执行的指令；普通卡片不传 command 时保持原样。 */
function commandEchoElements(command?: CommandEcho): CardElement[] {
  return command ? [md(commandEchoMarkdown(command))] : []
}

/** 权限/提问卡片顶部的 AI 正文：短内容直接展示，长内容只留一行指向独立卡片。 */
function contextElements(input: { text?: string; separate?: boolean }): CardElement[] {
  const text = input.text?.trim()
  if (text) return [panel(CONTEXT_PANEL_TITLE, [md(text)], true)]
  if (input.separate) return [md("*💬 AI 之前的回复较长，已单独发送。*")]
  return []
}

const OMITTED_IMAGE_LIST_MAX = 12
const OMITTED_IMAGE_BUTTON_MAX = 20

/**
 * 未能内嵌到飞书的图片：在正文之后给出分隔线、缺失清单和快捷回复按钮。
 * 按钮由 Hub 以用户口吻向原会话发送指令，让模型改用 send_feishu 工具投递。
 */
function omittedImageElements(sessionID: string, omitted?: OmittedImage[]): CardElement[] {
  if (!omitted || omitted.length === 0) return []
  const shown = omitted.slice(0, OMITTED_IMAGE_LIST_MAX)
  const lines = shown.map((item) => {
    const path = oneLine(item.path, 200)
    return `- ${markdownInlineCode(path)}${item.reason ? `：${oneLine(item.reason, 120)}` : ""}`
  })
  if (omitted.length > shown.length) lines.push(`- …（还有 ${omitted.length - shown.length} 张图片未列出）`)
  const paths = [...new Set(omitted.map((item) => item.path).filter((item) => item.length > 0))].slice(0, OMITTED_IMAGE_BUTTON_MAX)
  const elements: CardElement[] = [
    hr(),
    md(`⚠️ **部分图片未能显示在飞书中，正文对应位置已用占位符替代**\n${lines.join("\n")}`),
  ]
  if (paths.length > 0) {
    elements.push(button("📨 让 AI 重新发送图片", { a: ACTION.resendImages, sid: sessionID, paths }))
  }
  return elements
}

/** 防止正文里的 ``` 提前闭合代码块。 */
function fenceSafe(text: string): string {
  return text.replace(/```/g, "``\u200b`")
}

function permissionCode(language: string, content: string): string {
  const text = content.replace(/\r\n?/g, "\n").trim()
  const shown = text.length <= PERMISSION_DETAIL_MAX_CHARS
    ? text
    : `${text.slice(0, PERMISSION_DETAIL_MAX_CHARS)}\n…（已截断 ${text.length - PERMISSION_DETAIL_MAX_CHARS} 字）`
  return `\`\`\`${language}\n${fenceSafe(shown)}\n\`\`\``
}

/** 把元数据里的值压成一行；对象和数组回退到 JSON，避免把卡片撑爆。 */
function permissionValue(value: unknown, max = 400): string | undefined {
  if (typeof value === "string") return value.trim() ? oneLine(value, max) : undefined
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (value === null || value === undefined) return undefined
  try {
    const json: unknown = JSON.stringify(value)
    return typeof json === "string" ? oneLine(json, max) : undefined
  } catch {
    return undefined
  }
}

function permissionJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    return String(value)
  }
}

/** 文件改动内容：优先用 metadata.files 里的 diff，没有时退回 metadata.diff / patch。 */
function permissionDiffText(metadata: Record<string, unknown>): string | undefined {
  const files = Array.isArray(metadata.files) ? metadata.files : []
  const blocks: string[] = []
  let shown = 0
  for (const item of files) {
    if (shown >= PERMISSION_DIFF_MAX_FILES) break
    if (typeof item !== "object" || item === null) continue
    const record = item as Record<string, unknown>
    if (typeof record.patch !== "string" || record.patch.trim().length === 0) continue
    shown += 1
    const file = typeof record.file === "string" ? record.file : `改动 ${shown}`
    const additions = typeof record.additions === "number" ? ` +${record.additions}` : ""
    const deletions = typeof record.deletions === "number" ? ` -${record.deletions}` : ""
    blocks.push(`**${file}**${additions}${deletions}\n\n${permissionCode("diff", record.patch)}`)
  }
  if (blocks.length === 0) {
    const diff = typeof metadata.diff === "string" ? metadata.diff : typeof metadata.patch === "string" ? metadata.patch : undefined
    if (diff) blocks.push(permissionCode("diff", diff))
  } else if (files.length > shown) {
    blocks.push(`…（还有 ${files.length - shown} 个文件的改动未展示）`)
  }
  return blocks.length > 0 ? blocks.join("\n\n") : undefined
}

/** 权限资源只有通配符时，OpenCode 没有识别出具体范围，需要用实际工具调用补充确认信息。 */
function isWildcardResources(resources: readonly string[]): boolean {
  return resources.length > 0 && resources.every((item) => item.trim() === "*")
}

/** 通配符权限对应的工具调用：命令类工具放进 shell 代码块，其余工具放进 JSON 代码块。 */
function permissionToolCallElements(call: PermissionToolCall | undefined): CardElement[] {
  if (!call) return []
  let parsed: unknown = call.input
  if (typeof parsed === "string") {
    try {
      const candidate: unknown = JSON.parse(parsed)
      if (typeof candidate === "object" && candidate !== null) parsed = candidate
    } catch {
      // 不是 JSON 的原始输入按字符串展示。
    }
  }
  const record =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  const command = record
    ? [record.command, record.cmd].find((value): value is string => typeof value === "string" && value.trim().length > 0)
    : undefined
  const tool = call.name.trim() ? `（工具 \`${oneLine(call.name, 80)}\`）` : ""
  if (command) {
    return [md(`**AI 尝试执行的指令**${tool}\n\n${permissionCode("shell", command)}`)]
  }
  if (parsed === undefined || parsed === null || (typeof parsed === "string" && parsed.trim().length === 0)) {
    return call.name.trim() ? [md(`**AI 尝试调用的工具**：\`${oneLine(call.name, 80)}\``)] : []
  }
  const content = typeof parsed === "string" ? parsed : permissionJson(parsed)
  return [md(`**AI 尝试执行的内容**${tool}\n\n${permissionCode("json", content)}`)]
}

/** 元数据里的细节：工具输入、命令、diff 与其余键值，尽量让用户看到完整上下文。 */
function permissionMetadataElements(metadata: Record<string, unknown> | undefined): CardElement[] {
  if (!metadata) return []
  const elements: CardElement[] = []

  if (metadata.input !== undefined) {
    elements.push(md(`**工具输入**\n\n${permissionCode("json", permissionJson(metadata.input))}`))
  }
  const command = typeof metadata.command === "string" ? metadata.command : undefined
  if (command) elements.push(md(`**命令**\n\n${permissionCode("shell", command)}`))
  const diff = permissionDiffText(metadata)
  if (diff) elements.push(md(`**改动内容**\n\n${diff}`))

  const skip = new Set(["input", "command", "files", "diff", "patch", "filepath", "required"])
  const extras: string[] = []
  for (const [key, value] of Object.entries(metadata)) {
    if (skip.has(key)) continue
    const text = permissionValue(value)
    if (!text) continue
    extras.push(`- ${PERMISSION_METADATA_LABELS[key] ?? key}：\`${text}\``)
    if (extras.length >= PERMISSION_EXTRA_MAX_ITEMS) break
  }
  if (extras.length > 0) elements.push(md(`**其他信息**\n${extras.join("\n")}`))
  return elements
}

export function permissionCard(input: PermissionView, settled?: string): Record<string, unknown> {
  const elements: CardElement[] = [
    ...contextElements({ text: input.context, separate: input.contextSeparate }),
    ...omittedImageElements(input.sessionID, input.contextOmittedImages),
  ]
  elements.push(md(`**动作**：${permissionActionText(input.action)}`))
  const wildcard = isWildcardResources(input.resources)
  if (input.resources.length > 0) {
    if (wildcard) {
      elements.push(md("**权限范围**：`*`（通配符，OpenCode 无法识别具体范围）"))
    } else if (input.action === "shell") {
      elements.push(md(`**命令**\n\n${permissionCode("shell", input.resources.join("\n\n"))}`))
    } else {
      const shown = input.resources.slice(0, 20)
      const lines = shown.map((item) => `- \`${oneLine(item, 400)}\``)
      if (input.resources.length > shown.length) lines.push(`- …（还有 ${input.resources.length - shown.length} 项）`)
      elements.push(md(`**${permissionResourceLabel(input.action)}**\n${lines.join("\n")}`))
    }
  }
  elements.push(...permissionToolCallElements(input.toolCall))
  if (input.message) elements.push(md(`**说明**：${input.message}`))
  elements.push(...permissionMetadataElements(input.metadata))
  if (settled) {
    elements.push(md(`**${settled}**（可能来自本地 TUI 或其他客户端）`))
  } else {
    elements.push(
      button("✅ 允许一次", { a: ACTION.permission, r: input.requestID, d: "once" }, "primary"),
      button("♾️ 始终允许", { a: ACTION.permission, r: input.requestID, d: "always" }),
      button("⛔ 拒绝", { a: ACTION.permission, r: input.requestID, d: "reject" }, "danger"),
      button("🚫 取消待处理", { a: ACTION.cancel }),
    )
  }
  const status: SessionCardStatus = settled ? { icon: "⚪", label: settled } : SESSION_STATUS.permission
  const footer = sessionFooter({ sessionTitle: input.sessionTitle, directory: input.directory, isFocus: input.isFocus, status })
  if (footer) elements.push(footer)
  if (!input.isFocus) elements.push(focusButton(input.sessionID, input.sessionTitle))
  return buildCard({
    title: sessionCardTitle({
      isFocus: input.isFocus,
      status,
      sessionTitle: input.sessionTitle,
    }),
    template: settled ? "grey" : COLORS.permission,
    elements,
  })
}

function optionsOf(field: FormFieldView): { value: string; label: string }[] {
  return (field.options ?? []).map((option) => ({ value: option.value, label: option.label }))
}

/**
 * 提问卡。传入 settled 时表示提问已经结束（回答、取消、失效）：
 * 卡片转为灰色，所有回答类按钮置灰不可点，但保留题目与已选答案供回看；
 * 会话切换按钮属于导航，不随提问结束失效。
 */
export function questionCard(view: FormView, settled?: string): Record<string, unknown> {
  const elements: CardElement[] = [
    ...contextElements({ text: view.context, separate: view.contextSeparate }),
    ...omittedImageElements(view.sessionID, view.contextOmittedImages),
    md(view.title),
  ]
  const answerButton = (text: string, value: Record<string, unknown>, type: ButtonType = "default") =>
    button(text, value, type, settled ? { disabled: true, disabledTips: `${settled}，此问题已结束` } : {})

  for (const field of view.fields) {
    const answered = view.answers[field.key]
    const title = `${field.required ? "**" : ""}${field.title || field.key}${field.required ? "**" : ""}`
    const description = field.description ? `\n${field.description}` : ""
    if (answered !== undefined) {
      const labelOf = (item: string) => field.options?.find((option) => option.value === item)?.label ?? item
      const value = Array.isArray(answered) ? answered.map((item) => labelOf(String(item))).join("、") : labelOf(String(answered))
      // 回答放在问题之后，方便回看“问了什么、答了什么”。
      const question = field.description ? `${field.description}\n` : ""
      elements.push(md(`${question}${title}：✅ ${oneLine(value, 200)}`))
      continue
    }
    elements.push(md(`${title}${description}`))

    if (field.type === "boolean") {
      elements.push(
        answerButton("是", { a: ACTION.formAnswer, f: view.formID, k: field.key, v: true }, "primary"),
        answerButton("否", { a: ACTION.formAnswer, f: view.formID, k: field.key, v: false }),
      )
      continue
    }

    const options = optionsOf(field).slice(0, 8)
    if (options.length > 0) {
      const chosen = new Set(view.selections[field.key] ?? [])
      const multi = field.type === "multiselect"
      for (const option of options) {
        const selected = chosen.has(option.value)
        const label = multi ? `${selected ? "☑️" : "☐"} ${option.label}` : option.label
        elements.push(
          answerButton(label, { a: ACTION.formToggle, f: view.formID, k: field.key, v: option.value }, selected ? "primary" : "default"),
        )
      }
      if (multi && chosen.size > 0) {
        const extra = [...chosen].filter((value) => !options.some((option) => option.value === value))
        if (extra.length > 0) elements.push(md(`自定义：${extra.map((value) => oneLine(value, 80)).join("、")}`))
      }
      // 提问工具给每个字段都开了 custom，用户需要能输入选项以外的答案。
      if (field.custom) {
        elements.push(answerButton(`✏️ 自定义${multi ? "选项" : "回答"}`, { a: ACTION.formInput, f: view.formID, k: field.key }))
      }
      continue
    }

    elements.push(answerButton(`✏️ 输入 ${field.title || field.key}`, { a: ACTION.formInput, f: view.formID, k: field.key }))
  }

  elements.push(
    answerButton("提交回答", { a: ACTION.formSubmit, f: view.formID }, "primary"),
    answerButton("🚫 取消提问", { a: ACTION.cancel }),
  )
  const status: SessionCardStatus = settled ? { icon: "⚪", label: settled } : SESSION_STATUS.question
  const footer = sessionFooter({ sessionTitle: view.sessionTitle, directory: view.directory, isFocus: view.isFocus, status })
  if (footer) elements.push(footer)
  if (!view.isFocus) elements.push(focusButton(view.sessionID, view.sessionTitle))
  return buildCard({
    title: sessionCardTitle({
      isFocus: view.isFocus,
      status,
      sessionTitle: view.sessionTitle,
    }),
    template: settled ? COLORS.info : COLORS.question,
    elements,
  })
}

export function resultCard(input: {
  sessionID: string
  sessionTitle: string
  isFocus: boolean
  text: string
  config: RemoteConfig
  usage: UsageInfo
  directory?: string
  omittedImages?: OmittedImage[]
}): Record<string, unknown> {
  const body = input.text.trim().length > 0 ? input.text.trim() : "（本轮没有文本输出）"
  const normalized = normalizeCardMarkdown(body)
  const limited = truncateHead(normalized, input.config.result.maxChars)
  const elements: CardElement[] = [md(limited.text)]
  if (limited.omitted > 0) elements.push(md(`…（已省略 ${limited.omitted} 字，完整内容请在本地查看）`))

  elements.push(md(`*${formatUsageLine(input.usage, input.config.result.includeUsage)}*`))
  elements.push(...omittedImageElements(input.sessionID, input.omittedImages))
  const status = SESSION_STATUS.resultDone
  const footer = sessionFooter({ sessionTitle: input.sessionTitle, directory: input.directory, isFocus: input.isFocus, status })
  if (footer) elements.push(footer)
  if (!input.isFocus) elements.push(focusButton(input.sessionID, input.sessionTitle))

  return buildCard({
    title: sessionCardTitle({ isFocus: input.isFocus, status, sessionTitle: input.sessionTitle }),
    template: COLORS.done,
    elements,
  })
}

/** 结果正文超过单卡预算时拆成多张卡片，最后一张承载用量与切换按钮。 */
export function resultCards(input: {
  sessionID: string
  sessionTitle: string
  isFocus: boolean
  text: string
  config: RemoteConfig
  usage: UsageInfo
  directory?: string
  omittedImages?: OmittedImage[]
}): Record<string, unknown>[] {
  const body = input.text.trim().length > 0 ? input.text.trim() : "（本轮没有文本输出）"
  const size = Math.max(100, input.config.result.maxChars)
  const normalized = normalizeCardMarkdown(body)
  if (normalized.length <= size) return [resultCard({ ...input, text: normalized })]

  const chunks = splitCardMarkdown(normalized, size)
  return chunks.map((chunk, index) => {
    const last = index === chunks.length - 1
    const elements: CardElement[] = [md(chunk), md(`*第 ${index + 1} / ${chunks.length} 部分*`)]
    if (last) {
      elements.push(md(`*${formatUsageLine(input.usage, input.config.result.includeUsage)}*`))
      elements.push(...omittedImageElements(input.sessionID, input.omittedImages))
    }
    const status: SessionCardStatus = { ...SESSION_STATUS.resultDone, page: `${index + 1}/${chunks.length}` }
    const footer = sessionFooter({ sessionTitle: input.sessionTitle, directory: input.directory, isFocus: input.isFocus, status })
    if (footer) elements.push(footer)
    if (!input.isFocus) elements.push(focusButton(input.sessionID, input.sessionTitle))
    return buildCard({
      title: sessionCardTitle({
        isFocus: input.isFocus,
        status,
        sessionTitle: input.sessionTitle,
      }),
      template: COLORS.done,
      elements,
    })
  })
}

/**
 * AI 在权限/提问之前的正文单独成卡：这类内容往往超过交互卡能承受的体量，
 * 单独发送才能既保证完整，又不把操作按钮挤出可视区域。
 */
export function assistantContextCards(input: {
  sessionID: string
  sessionTitle: string
  isFocus: boolean
  text: string
  config: RemoteConfig
  directory?: string
  omittedImages?: OmittedImage[]
}): Record<string, unknown>[] {
  const body = input.text.trim()
  if (body.length === 0) return []
  const size = Math.max(100, input.config.result.maxChars)
  const chunks = splitCardMarkdown(body, size)
  return chunks.map((chunk, index) => {
    const last = index === chunks.length - 1
    const elements: CardElement[] = [md(chunk)]
    if (chunks.length > 1) elements.push(md(`*第 ${index + 1} / ${chunks.length} 部分*`))
    if (last) elements.push(...omittedImageElements(input.sessionID, input.omittedImages))
    const status: SessionCardStatus = {
      ...SESSION_STATUS.assistantReply,
      ...(chunks.length > 1 ? { page: `${index + 1}/${chunks.length}` } : {}),
    }
    const footer = sessionFooter({ sessionTitle: input.sessionTitle, directory: input.directory, isFocus: input.isFocus, status })
    if (footer) elements.push(footer)
    if (!input.isFocus) elements.push(focusButton(input.sessionID, input.sessionTitle))
    return buildCard({
      title: sessionCardTitle({
        isFocus: input.isFocus,
        status,
        sessionTitle: input.sessionTitle,
      }),
      template: COLORS.info,
      elements,
    })
  })
}

export type RetryCardState = "retrying" | "recovered" | "failed" | "cancelled"

const RETRY_CARD_META: Record<RetryCardState, { status: SessionCardStatus; template: HeaderColor; lead: string }> = {
  retrying: {
    status: SESSION_STATUS.retryRetrying,
    template: COLORS.warning,
    lead: "模型请求失败，OpenCode 将自动重试；同一轮后续重试只更新过程卡，不再重复推送。",
  },
  recovered: {
    status: SESSION_STATUS.retryRecovered,
    template: COLORS.done,
    lead: "之前的模型请求失败已重试成功，本轮继续执行。",
  },
  failed: {
    status: SESSION_STATUS.retryFailed,
    template: COLORS.error,
    lead: "自动重试后本轮仍然失败，最终错误见错误卡。",
  },
  cancelled: {
    status: SESSION_STATUS.retryCancelled,
    template: COLORS.cancelled,
    lead: "本轮在等待重试期间已取消。",
  },
}

/** 模型请求重试提醒：首次重试发出，恢复/失败/取消后原地更新同一条消息。 */
export function retryCard(input: {
  sessionID: string
  sessionTitle: string
  isFocus: boolean
  directory?: string
  model?: string
  attempt?: number
  message: string
  waitMs?: number
  state: RetryCardState
}): Record<string, unknown> {
  const meta = RETRY_CARD_META[input.state]
  const lines: string[] = [meta.lead, "", `错误：${oneLine(input.message, 500)}`]
  const schedule: string[] = []
  if (input.attempt !== undefined) schedule.push(`第 ${input.attempt} 次`)
  if (input.state === "retrying" && input.waitMs !== undefined) schedule.push(formatRetryWait(input.waitMs))
  if (schedule.length > 0) lines.push(`${input.state === "retrying" ? "重试安排" : "重试"}：${schedule.join("，")}`)
  if (input.model) lines.push(`模型：\`${input.model}\``)
  const elements: CardElement[] = [md(lines.join("\n"))]
  const footer = sessionFooter({ sessionTitle: input.sessionTitle, directory: input.directory, isFocus: input.isFocus, status: meta.status })
  if (footer) elements.push(footer)
  if (!input.isFocus) elements.push(focusButton(input.sessionID, input.sessionTitle))
  return buildCard({
    title: sessionCardTitle({ isFocus: input.isFocus, status: meta.status, sessionTitle: input.sessionTitle }),
    template: meta.template,
    elements,
  })
}

export function errorCard(input: {
  sessionID: string
  sessionTitle: string
  isFocus: boolean
  message: string
  directory?: string
}): Record<string, unknown> {
  const elements: CardElement[] = [md(input.message)]
  const status = SESSION_STATUS.error
  const footer = sessionFooter({ sessionTitle: input.sessionTitle, directory: input.directory, isFocus: input.isFocus, status })
  if (footer) elements.push(footer)
  if (!input.isFocus) elements.push(focusButton(input.sessionID, input.sessionTitle))
  return buildCard({
    title: sessionCardTitle({ isFocus: input.isFocus, status, sessionTitle: input.sessionTitle }),
    template: COLORS.error,
    elements,
  })
}

export function cancelledCard(input: {
  sessionID: string
  sessionTitle: string
  isFocus: boolean
  reason: string
  directory?: string
}): Record<string, unknown> {
  const elements: CardElement[] = [
    md(input.reason === "user" ? "本轮执行已经被手动中断。" : `执行被中断：${input.reason}`),
  ]
  const status = SESSION_STATUS.cancelled
  const footer = sessionFooter({ sessionTitle: input.sessionTitle, directory: input.directory, isFocus: input.isFocus, status })
  if (footer) elements.push(footer)
  if (!input.isFocus) elements.push(focusButton(input.sessionID, input.sessionTitle))
  return buildCard({
    title: sessionCardTitle({ isFocus: input.isFocus, status, sessionTitle: input.sessionTitle }),
    template: COLORS.cancelled,
    elements,
  })
}

export function planCard(input: {
  sessionID: string
  sessionTitle: string
  isFocus: boolean
  text: string
  config: RemoteConfig
  usage: UsageInfo
  directory?: string
  omittedImages?: OmittedImage[]
}): Record<string, unknown> {
  const body = input.text.trim().length > 0 ? input.text.trim() : "计划已生成。"
  const normalized = normalizeCardMarkdown(body)
  const limited = truncateHead(normalized, input.config.result.maxChars)
  const elements: CardElement[] = [
    md(limited.text),
    md(`*${formatUsageLine(input.usage, input.config.result.includeUsage)}*`),
    ...omittedImageElements(input.sessionID, input.omittedImages),
  ]
  const status = SESSION_STATUS.planDone
  const footer = sessionFooter({ sessionTitle: input.sessionTitle, directory: input.directory, isFocus: input.isFocus, status })
  if (footer) elements.push(footer)
  if (!input.isFocus) elements.push(focusButton(input.sessionID, input.sessionTitle))
  return buildCard({
    title: sessionCardTitle({ isFocus: input.isFocus, status, sessionTitle: input.sessionTitle }),
    template: COLORS.plan,
    elements,
  })
}

export function userMessageCard(input: {
  sessionID: string
  sessionTitle: string
  isFocus: boolean
  text: string
  files: string[]
  /** 状态，默认用户输入；新会话通知复用本卡片。 */
  status?: SessionCardStatus
  directory?: string
}): Record<string, unknown> {
  const elements: CardElement[] = [md(input.text.trim().length > 0 ? input.text : "（无文本）")]
  if (input.files.length > 0) {
    elements.push(md(input.files.map((file) => `- \`${file}\``).join("\n")))
  }
  const status = input.status ?? SESSION_STATUS.userInput
  const footer = sessionFooter({ sessionTitle: input.sessionTitle, directory: input.directory, isFocus: input.isFocus, status })
  if (footer) elements.push(footer)
  if (!input.isFocus) elements.push(focusButton(input.sessionID, input.sessionTitle))
  return buildCard({
    title: sessionCardTitle({
      isFocus: input.isFocus,
      status,
      sessionTitle: input.sessionTitle,
    }),
    template: COLORS.info,
    elements,
  })
}

/**
 * 会话历史卡：按轮次列出用户输入与 AI 文本输出。
 * 正文超过单卡预算时拆成多张，标题与底部都标出页码。
 */
export function historyCards(input: {
  sessionID: string
  sessionTitle: string
  isFocus: boolean
  turns: HistoryTurn[]
  config: RemoteConfig
  directory?: string
  command?: CommandEcho
  omittedImages?: OmittedImage[]
}): Record<string, unknown>[] {
  const total = input.turns.length
  if (total === 0) {
    const status = SESSION_STATUS.history
    const elements: CardElement[] = [...commandEchoElements(input.command), md("当前会话还没有历史记录。")]
    const footer = sessionFooter({ sessionTitle: input.sessionTitle, directory: input.directory, isFocus: input.isFocus, status })
    if (footer) elements.push(footer)
    if (!input.isFocus) elements.push(focusButton(input.sessionID, input.sessionTitle))
    return [
      buildCard({
        title: sessionCardTitle({ isFocus: input.isFocus, status, sessionTitle: input.sessionTitle }),
        template: COLORS.info,
        elements,
      }),
    ]
  }

  const pages = paginateHistory(input.turns, input.config.result.maxChars)
  return pages.map((page, index) => {
    const elements: CardElement[] = [
      ...(index === 0 ? commandEchoElements(input.command) : []),
      md(page),
      md(`*第 ${index + 1} / ${pages.length} 页 · 共 ${total} 轮*`),
    ]
    if (index === pages.length - 1) elements.push(...omittedImageElements(input.sessionID, input.omittedImages))
    const status: SessionCardStatus = { ...SESSION_STATUS.history, page: `${index + 1}/${pages.length}` }
    const footer = sessionFooter({ sessionTitle: input.sessionTitle, directory: input.directory, isFocus: input.isFocus, status })
    if (footer) elements.push(footer)
    if (!input.isFocus) elements.push(focusButton(input.sessionID, input.sessionTitle))
    return buildCard({
      title: sessionCardTitle({
        isFocus: input.isFocus,
        status,
        sessionTitle: input.sessionTitle,
      }),
      template: COLORS.info,
      elements,
    })
  })
}

export function sessionsCard(input: {
  sessions: SessionSummary[]
  focusSessionID?: string
  page: number
  total: number
  hasPrevious: boolean
  hasNext: boolean
  /** true 表示列表覆盖所有项目；否则展示工作区路径。 */
  all?: boolean
  workspace?: string
  /** 由斜杠指令打开时回显执行的指令。 */
  command?: CommandEcho
}): Record<string, unknown> {
  const totalPages = sessionPageCount(input.total)
  const scope = input.all
    ? "范围：全部项目"
    : input.workspace
      ? `范围：\`${oneLine(input.workspace, 90)}\``
      : "范围：当前工作区"
  const elements: CardElement[] = [
    ...commandEchoElements(input.command),
    md(`${scope}\n第 ${input.page + 1} / ${totalPages} 页 · 共 ${input.total} 个会话（每页最多 ${SESSION_PAGE_SIZE} 个）。`),
  ]
  if (input.sessions.length === 0) {
    elements.push(md(input.total === 0 ? "当前工作区还没有会话。" : "这一页没有会话。"))
  }
  input.sessions.forEach((session, index) => {
    const busy = session.busy ? " 🔄" : ""
    const agent = session.agent ? ` · ${session.agent}` : ""
    const label = oneLine(`${session.title}${busy}`, 40)
    const content = md(`${index + 1}. ${label}\n\`${oneLine(session.directory, 80)}\`${agent}`)
    // 焦点会话与工作区列表保持一致：一个带对勾的置灰按钮，而不是纯文本行。
    const action =
      session.id === input.focusSessionID
        ? button("✅ 已选择", { a: ACTION.focus, sid: session.id }, "default", {
            disabled: true,
            disabledTips: "当前已在该会话",
          })
        : button("切换到", { a: ACTION.focus, sid: session.id })
    elements.push(listRow(action, content))
  })
  elements.push(hr())
  if (input.hasPrevious) elements.push(button("⬅️ 上一页", { a: ACTION.sessionPage, d: "prev" }))
  if (input.hasNext) elements.push(button("下一页 ➡️", { a: ACTION.sessionPage, d: "next" }))
  elements.push(
    button("➕ 新建会话", { a: ACTION.newSession }, "primary"),
    button("📁 工作区", { a: ACTION.workspace }),
    button("❓ 帮助", { a: ACTION.help }),
  )
  return buildCard({
    title: "📋 会话列表",
    template: COLORS.info,
    elements,
  })
}

/**
 * 模型列表：最近使用优先，其余按模型目录顺序；每页固定条数，翻页原地刷新。
 * 行格式与会话/工作区列表一致：左侧动作按钮、右侧序号与模型信息。
 */
export function modelsCard(input: {
  models: ModelSummary[]
  current?: ModelRef
  recent: ModelRef[]
  page: number
  /** 由 /model 或 /models 打开时回显执行的指令。 */
  command?: CommandEcho
}): Record<string, unknown> {
  const totalPages = modelPageCount(input.models.length)
  const page = Math.min(Math.max(0, input.page), totalPages - 1)
  const start = page * MODEL_PAGE_SIZE
  const shown = input.models.slice(start, start + MODEL_PAGE_SIZE)
  const recent = recentKeys(input.recent)
  const currentKey = input.current ? modelKey(input.current) : undefined
  const elements: CardElement[] = [
    ...commandEchoElements(input.command),
    md(`第 ${page + 1} / ${totalPages} 页 · 共 ${input.models.length} 个可用模型（🕘 为最近使用，每页最多 ${MODEL_PAGE_SIZE} 个）。`),
  ]
  if (shown.length === 0) {
    elements.push(md("当前没有可用模型，请先在本地 OpenCode 连接模型提供商。"))
  }
  for (const [offset, model] of shown.entries()) {
    const index = start + offset + 1
    const key = modelKey(model)
    const meta = [oneLine(model.name, 60)]
    if (model.context) meta.push(`上下文 ${formatContextSize(model.context)}`)
    const content = md(`${index}. \`${key}\`${recent.has(key) ? " 🕘" : ""}\n${meta.join(" · ")}`)
    const action =
      key === currentKey
        ? button("✅ 已选择", { a: ACTION.model, p: model.providerID, m: model.id }, "default", {
            disabled: true,
            disabledTips: "当前已在该模型",
          })
        : button("切换到", { a: ACTION.model, p: model.providerID, m: model.id })
    elements.push(listRow(action, content))
  }
  elements.push(hr())
  if (page > 0) elements.push(button("⬅️ 上一页", { a: ACTION.modelPage, d: "prev" }))
  if (page + 1 < totalPages) elements.push(button("下一页 ➡️", { a: ACTION.modelPage, d: "next" }))
  elements.push(button("❓ 帮助", { a: ACTION.help }))
  return buildCard({
    title: "🤖 模型列表",
    template: COLORS.info,
    elements,
  })
}

/**
 * 目录浏览器：点击子目录、上级目录只改插件内的候选路径，
 * 不切换工作区也不新建会话；下一步才进入确认阶段。
 */
export function directoryBrowserCard(input: {
  directory: string
  parent?: string
  entries: DirectoryEntry[]
  total: number
  truncated: boolean
  workspace?: string
  /** 由 /ls 打开时回显执行的指令。 */
  command?: CommandEcho
}): Record<string, unknown> {
  const elements: CardElement[] = [
    ...commandEchoElements(input.command),
    md(`当前浏览：\`${input.directory}\`\n当前工作区：\`${input.workspace ?? "未设置"}\``),
    md("浏览目录不会切换工作区或新建会话；选定路径后还需要确认一次。"),
  ]
  if (input.parent) {
    elements.push(button("⬆️ 上级目录", { a: ACTION.dirNavigate, dir: input.parent }))
  }
  for (const entry of input.entries) {
    elements.push(button(`📁 ${oneLine(entry.name, 40)}`, { a: ACTION.dirNavigate, dir: entry.path }))
  }
  if (input.total === 0) elements.push(md("这个目录下没有可进入的子目录。"))
  if (input.truncated) {
    elements.push(md(`…（还有 ${input.total - input.entries.length} 个目录未展示）`))
  }
  elements.push(
    button("➡️ 下一步：确认此目录", { a: ACTION.dirChoose }, "primary"),
    button("🚫 取消选择", { a: ACTION.dirCancel }),
  )
  return buildCard({
    title: "📂 选择工作区",
    template: COLORS.info,
    elements,
  })
}

/**
 * 确认阶段：展示该目录已有的会话历史，让用户决定打开已有会话还是新建。
 * 这里仍然没有对 OpenCode 产生任何改动。
 */
export function workspaceConfirmCard(input: {
  directory: string
  workspace?: string
  total: number
  recent: SessionSummary[]
  historyError?: string
  /** 由 /cd 或 /workspace 打开时回显执行的指令。 */
  command?: CommandEcho
}): Record<string, unknown> {
  const elements: CardElement[] = [
    ...commandEchoElements(input.command),
    md(`即将打开的工作区：\n\`\`\`text\n${input.directory}\n\`\`\``),
  ]
  if (input.workspace && input.workspace !== input.directory) {
    elements.push(md(`当前工作区：\`${input.workspace}\``))
  }
  if (input.historyError) {
    elements.push(md(`读取该目录的会话历史失败：${oneLine(input.historyError, 300)}\n仍可以直接新建会话，或返回浏览其他目录。`))
  } else if (input.total === 0) {
    elements.push(md("该目录还没有会话，确认后会新建一个会话。"))
  } else {
    elements.push(md(`该目录已有 ${input.total} 个会话，可以打开其中一个继续，或新建会话。`))
  }
  input.recent.forEach((session, index) => {
    const content = md(`${index + 1}. ${oneLine(session.title, 60)}${session.busy ? " 🔄" : ""}`)
    elements.push(listRow(button("切换到", { a: ACTION.dirOpenSession, sid: session.id }), content))
  })
  elements.push(
    hr(),
    button("➕ 新建会话并打开", { a: ACTION.dirOpenNew }, "primary"),
    button("⬅️ 返回浏览", { a: ACTION.dirBack }),
    button("🚫 取消", { a: ACTION.dirCancel }),
  )
  return buildCard({
    title: "📂 确认工作区",
    template: COLORS.info,
    elements,
  })
}

/** 选择结束后的收尾卡片：已打开工作区、打开已有会话或取消，都不再提供操作按钮。 */
export function workspaceResultCard(input: {
  title?: string
  notice: string
  directory?: string
  hint?: string
}): Record<string, unknown> {
  const elements: CardElement[] = [md(input.notice)]
  const footer = sessionFooter({ directory: input.directory })
  if (footer) elements.push(footer)
  if (input.hint) elements.push(md(input.hint))
  return buildCard({
    title: input.title ?? "📂 工作区选择",
    template: COLORS.info,
    elements,
  })
}

/**
 * 工作区/会话类失败的统一收尾卡片：说明原因，并给出重新选择的入口。
 * 失败后的恢复入口必须始终可用，不受选择器与待处理交互门禁限制。
 */
export function targetFailureCard(input: {
  reason: string
  detail?: string
  directory?: string
  hasWorkspace: boolean
  /** 由斜杠指令失败触发时回显执行的指令。 */
  command?: CommandEcho
}): Record<string, unknown> {
  const elements: CardElement[] = [...commandEchoElements(input.command), md(`**${input.reason}**`)]
  if (input.detail) elements.push(md(oneLine(input.detail, 600)))
  const footer = sessionFooter({ directory: input.directory })
  if (footer) elements.push(footer)
  elements.push(button("📂 选择工作区", { a: ACTION.recoverWorkspace }, "primary"))
  elements.push(button("📁 工作区列表", { a: ACTION.recoverWorkspaces }))
  if (input.hasWorkspace) elements.push(button("📋 会话列表", { a: ACTION.recoverSessions }))
  return buildCard({
    title: "⚠️ 需要重新选择",
    template: COLORS.plan,
    elements,
  })
}

export function workspacesCard(input: {
  workspaces: string[]
  current?: string
  /** 由 /workspace 打开时回显执行的指令。 */
  command?: CommandEcho
  /** 选择完成后冻结卡片：其余按钮禁用，并在末尾补一行结果说明。 */
  done?: boolean
}): Record<string, unknown> {
  const elements: CardElement[] = [...commandEchoElements(input.command)]
  const shown = input.workspaces.slice(0, 12)
  if (input.workspaces.length === 0) elements.push(md("还没有已知工作区。用 `/workspace add <绝对路径>` 添加。"))
  for (const [index, directory] of shown.entries()) {
    const selected = directory === input.current
    const disabled = input.done ? { disabled: true, disabledTips: "本次选择已完成，请重新发送 /workspace" } : {}
    let action: CardElement
    if (!selected) {
      action = button("切换到", { a: ACTION.workspace, dir: directory }, "default", disabled)
    } else {
      // 与会话、模型列表保持一致：当前项只保留勾选文案，置灰且不可点击。
      action = button("✅ 已选择", { a: ACTION.workspaceCurrent }, "default", {
        disabled: true,
        disabledTips: input.done ? "本次选择已完成，请重新发送 /workspace" : "当前已在该工作区",
      })
    }
    elements.push(listRow(action, md(`${index + 1}. \`${directory}\``)))
  }
  if (input.workspaces.length > shown.length) {
    elements.push(md(`…（还有 ${input.workspaces.length - shown.length} 个工作区，用 \`/workspace add\` 管理）`))
  }
  elements.push(hr())
  if (input.done) {
    elements.push(md("已切换到指定工作区，现在可以直接发送消息开始对话。"))
  } else {
    elements.push(md("也可以使用 `/ls` 浏览目录，或用 `/cd <路径>` 切换到任意指定工作区。"))
  }
  return buildCard({
    title: "📁 工作区",
    template: COLORS.info,
    elements,
  })
}

/**
 * 状态卡：`/status` 与切换会话/工作区的回执共用，只要 `activity` 读取成功，两者内容一致。
 * `activity` 为 `undefined` 表示统计读取失败。
 */
export function statusCard(input: {
  focus?: string
  workspace?: string
  error?: string
  pluginVersion: string
  opencodeVersion?: string
  activity?: ActivityStats
  /** 整机内存用量；省略时不展示。 */
  memory?: SystemMemory
  thinking?: boolean
  /** 当前推送范围文案；省略时不展示。 */
  pushScope?: string
  /** 错误/警告提醒开关；省略时不展示。 */
  errorAlerts?: boolean
  /** 由 /status 触发时回显执行的指令。 */
  command?: CommandEcho
}): Record<string, unknown> {
  const primary = [
    `- ✨焦点会话：${input.focus ? `\`${input.focus}\`` : "未设置"}`,
    `- 📂工作区：${input.workspace ? `\`${input.workspace}\`` : "未设置"}`,
  ]
  if (input.pushScope) primary.push(`- 📣推送范围：${input.pushScope}`)
  const details = [
    `- 插件版本：${input.pluginVersion}`,
    `- OpenCode 版本：${input.opencodeVersion ?? "未知"}`,
  ]
  if (input.memory) details.push(`- 💾系统内存：${formatSystemMemory(input.memory)}（已用/总量）`)
  if (typeof input.thinking === "boolean") {
    details.push(`- 🧠思考过程展示：${input.thinking ? "已开启" : "已关闭"}`)
  }
  if (typeof input.errorAlerts === "boolean") {
    details.push(`- 🔔错误/警告提醒：${input.errorAlerts ? "已开启" : "已关闭"}`)
  }
  if (input.activity) {
    const stats = input.activity
    primary.push(`- ⌛执行中：会话 ${stats.runningSessions} 个 · 工作区 ${stats.runningWorkspaces} 个`)
    details.push(`- 💻计算机本地 OpenCode 端未查看过：${stats.unviewedSessions} 个会话`)
    for (const window of stats.windows) {
      const label = window.minutes >= 60 ? `${window.minutes / 60} 小时` : `${window.minutes} 分钟`
      details.push(`- 🕐最近 ${label}有更新：会话 ${window.sessions} 个 · 工作区 ${window.workspaces} 个`)
    }
  } else if (input.activity === undefined) {
    details.push("- 活跃统计：读取失败")
  }
  if (input.error) details.push(`- 最近错误：${oneLine(input.error, 300)}`)
  return buildCard({
    title: "ℹ️ 状态",
    template: COLORS.info,
    elements: [...commandEchoElements(input.command), md(primary.join("\n")), panel("更详细的内容...", [md(details.join("\n"))], false)],
  })
}

/** 单条指令的详情卡；总览与 `/help <指令名>` 共用同一套指令元数据。 */
export function commandHelpCard(input: {
  title: string
  usage: string
  aliases?: string[]
  summary?: string
  details: string[]
  command?: CommandEcho
}): Record<string, unknown> {
  const elements: CardElement[] = [
    ...commandEchoElements(input.command),
    md(`**用法**：\`${input.usage}\``),
  ]
  if (input.aliases && input.aliases.length > 0) {
    elements.push(md(`**别名**：${input.aliases.map((alias) => `\`/${alias}\``).join("、")}`))
  }
  const body = input.summary ? [input.summary, ...input.details] : input.details
  elements.push(md(body.join("\n\n")))
  return buildCard({
    title: input.title,
    template: COLORS.info,
    elements,
  })
}

/** 飞书内置指令的详情卡。 */
export function builtinHelpCard(entry: BuiltinHelp, command?: CommandEcho): Record<string, unknown> {
  return commandHelpCard({
    title: `❓ ${entry.usage.split(/\s+/)[0] ?? `/${entry.name}`}`,
    usage: entry.usage,
    aliases: entry.aliases,
    summary: entry.summary,
    details: entry.details,
    command,
  })
}

/** 当前项目 OpenCode 服务端指令的详情卡。 */
export function nativeHelpCard(
  native: { name: string; description?: string },
  command?: CommandEcho,
): Record<string, unknown> {
  return commandHelpCard({
    title: `❓ /${native.name}`,
    usage: `/${native.name} [参数]`,
    details: [
      native.description
        ? `**说明**：${native.description}`
        : "当前项目提供的 OpenCode 服务端指令。",
      "由 OpenCode 执行；与飞书内置指令同名时，用 `/oc " + native.name + " [参数]` 强制走服务端指令。",
    ],
    command,
  })
}

export function helpCard(
  nativeCommands: { name: string; description?: string }[] = [],
  command?: CommandEcho,
): Record<string, unknown> {
  const lines = BUILTIN_HELP.map((item) => `- \`${item.usage}\` — ${item.summary}`)
  const elements: CardElement[] = [
    ...commandEchoElements(command),
    md("发送 `/help <指令名>` 查看单条指令的详细说明。\n\n**飞书指令**\n\n" + lines.join("\n")),
  ]

  if (nativeCommands.length > 0) {
    const nativeLines = nativeCommands.map(
      (command) => `- \`/${command.name}\`${command.description ? ` — ${command.description}` : ""}`,
    )
    elements.push(md(`**OpenCode 指令**\n\n${nativeLines.join("\n")}`))
    elements.push(md("直接发送 `/指令 参数` 即可执行；与飞书指令同名时使用 `/oc 指令 参数`。TUI 本地指令（如 `/themes`、`/editor`）无法从飞书执行。\n\n指令支持唯一前缀补全（如 `/stat` 即 `/status`）；前缀同时命中多条指令时只列出候选，不会执行。"))
  } else {
    elements.push(md("当前项目没有可用的服务端 OpenCode 指令。"))
  }

  elements.push(md("普通文本会发送到当前焦点会话；图片和文件会保存到项目的 `.temp/feishu/` 后作为附件发送。"))
  return buildCard({
    title: "❓ 指令",
    template: COLORS.info,
    elements,
  })
}

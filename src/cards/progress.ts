import type { RemoteConfig } from "../config"
import { formatDuration, formatUsageLine, oneLine, summarizeToolInput, summarizeToolOutput, tailLines, toolEmoji, toolStatusIcon, truncateHead, truncateTail, type UsageInfo } from "../bridge/format"
import { formatRetryWait } from "../session-error"
import { buildCard, hr, md, panel, sessionCardTitle, sessionFooter, COLORS, SESSION_STATUS, type CardElement, type SessionCardStatus } from "./schema"
import { focusButton } from "./actions"

export type ProgressStatus = "running" | "done" | "error" | "cancelled"

interface ToolRecord {
  id: string
  name: string
  status: "running" | "done" | "error"
  detail: string
  output?: string
  input?: unknown
  startedAt: number
  endedAt?: number
}

export interface ProgressMeta {
  title: string
  isFocus: boolean
  agent?: string
  model?: string
  directory?: string
}

const STATUS_META: Record<ProgressStatus, SessionCardStatus> = {
  running: SESSION_STATUS.progressRunning,
  done: SESSION_STATUS.progressDone,
  error: SESSION_STATUS.progressError,
  cancelled: SESSION_STATUS.progressCancelled,
}

/**
 * 一轮对话的过程卡状态。渲染是纯函数，节流与发送由 hub 负责。
 * 只保存在内存中，会话结束后丢弃。
 */
export class ProgressCard {
  readonly sessionID: string
  meta: ProgressMeta
  status: ProgressStatus = "running"
  startedAt = Date.now()
  endedAt?: number
  reasoning = ""
  text = ""
  messageID?: string
  /** 父会话模型已暂停、等待后台子任务完成；不是终态，唤醒后会重新回到运行中。 */
  waitingForSubagent = false
  private assistantMessageID?: string
  /** 已投影到权限/提问等卡片的正文字符数；过程卡只表达尚未投影的部分。 */
  private deliveredChars = 0
  private tools = new Map<string, ToolRecord>()
  private inputTokens = 0
  private outputTokens = 0
  private reasoningTokens = 0
  private cost = 0
  /** 最近一次模型调用的上下文占用；轮次内多次调用时取最新值，不累加。 */
  private contextUsed = 0
  private contextLimit?: number
  /** 已结束步骤的生成耗时累计，不含排队与工具等待。 */
  private generationMs = 0
  private stepStartedAt?: number
  private firstTokenAt?: number
  private stepStreamedAt?: number
  private note?: string
  /** 运行中临时告警（重试安排或单步失败）；成功推进或卡片结束时清除。 */
  private warning?: string

  constructor(sessionID: string, meta: ProgressMeta) {
    this.sessionID = sessionID
    this.meta = meta
  }

  get finished(): boolean {
    return this.status !== "running"
  }

  setMeta(meta: Partial<ProgressMeta>): void {
    this.meta = { ...this.meta, ...meta }
  }

  resetText(assistantMessageID?: string): void {
    this.assistantMessageID = assistantMessageID
    this.text = ""
    this.deliveredChars = 0
  }

  appendText(delta: string, assistantMessageID?: string): void {
    if (assistantMessageID && this.assistantMessageID !== assistantMessageID) {
      this.assistantMessageID = assistantMessageID
      this.text = ""
      this.deliveredChars = 0
    }
    this.text += delta
  }

  /**
   * 尚未投影到其他卡片的正文快照。`end` 是快照在正文中的结束位置；
   * 送达后用 markTextDelivered(end) 精确标记，避免把并发追加的新正文一起隐藏。
   */
  undeliveredText(): { text: string; end: number } {
    return { text: this.text.slice(this.deliveredChars), end: this.text.length }
  }

  /** 标记 end 之前的正文已在别处展示；返回是否有新的正文被标记。 */
  markTextDelivered(end = this.text.length): boolean {
    const target = Math.max(this.deliveredChars, Math.min(end, this.text.length))
    if (target <= this.deliveredChars) return false
    this.deliveredChars = target
    return true
  }

  appendReasoning(delta: string): void {
    this.reasoning += delta
  }

  toolStarted(id: string, name: string): void {
    const existing = this.tools.get(id)
    if (existing) {
      existing.name = name
      return
    }
    this.tools.set(id, {
      id,
      name,
      status: "running",
      detail: "",
      startedAt: Date.now(),
    })
  }

  toolInput(id: string, input: unknown): void {
    const tool = this.tools.get(id)
    if (tool) tool.input = input
  }

  toolCalled(id: string, input: unknown, name?: string): void {
    const tool = this.tools.get(id)
    if (!tool) {
      this.tools.set(id, {
        id,
        name: name ?? "tool",
        status: "running",
        detail: summarizeToolInput(name ?? "tool", input),
        input,
        startedAt: Date.now(),
      })
      return
    }
    tool.status = "running"
    tool.input = input
    tool.detail = summarizeToolInput(tool.name, input)
  }

  /** 本条工具调用的名称与输入；权限卡在通配符场景下用它还原 AI 实际尝试执行的内容。 */
  toolCall(id: string): { name: string; input?: unknown } | undefined {
    const tool = this.tools.get(id)
    if (!tool) return undefined
    return { name: tool.name, input: tool.input }
  }

  toolFinished(id: string, failed: boolean, content: unknown, maxOutputChars: number): void {
    const tool = this.tools.get(id)
    if (!tool) return
    tool.status = failed ? "error" : "done"
    tool.endedAt = Date.now()
    tool.output = summarizeToolOutput(content, maxOutputChars)
  }

  setUsage(input: {
    input?: number
    output?: number
    reasoning?: number
    cacheRead?: number
    cacheWrite?: number
    cost?: number
  }): void {
    if (typeof input.input === "number") this.inputTokens += input.input
    if (typeof input.output === "number") this.outputTokens += input.output
    if (typeof input.reasoning === "number") this.reasoningTokens += input.reasoning
    if (typeof input.cost === "number") this.cost += input.cost
    // 上下文是单次请求结束后窗口占用的快照，与 TUI 一致：输入、缓存与生成 token 全部计入，不跨步骤累加。
    const total = [input.input, input.output, input.reasoning, input.cacheRead, input.cacheWrite]
    if (total.some((value) => typeof value === "number")) {
      this.contextUsed = total.reduce<number>((sum, value) => sum + (value ?? 0), 0)
    }
  }

  /** 模型声明的上下文上限；解析不到时保留空值，卡片不展示上下文用量。 */
  setContextLimit(limit?: number): void {
    if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) return
    this.contextLimit = limit
  }

  usage(): { tokens: number; cost: number } {
    return { tokens: this.inputTokens + this.outputTokens, cost: this.cost }
  }

  /** 一次模型调用的开始；started 是服务端的请求发出时间。 */
  stepStarted(started?: number): void {
    this.stepStartedAt = typeof started === "number" && started > 1_000_000_000_000 ? started : Date.now()
    this.firstTokenAt = undefined
    this.stepStreamedAt = undefined
  }

  /** 首 token 到达，生成计时从这一刻起算，排除排队与首字延迟。 */
  stepFirstToken(): void {
    if (this.stepStartedAt !== undefined) this.firstTokenAt = Date.now()
  }

  /** 响应体结束，作为本次生成的结束时间，避免把工具执行算进耗时。 */
  stepStreamed(): void {
    if (this.stepStartedAt !== undefined) this.stepStreamedAt = Date.now()
  }

  stepEnded(): void {
    if (this.stepStartedAt !== undefined) {
      const start = this.firstTokenAt ?? this.stepStartedAt
      const end = this.stepStreamedAt ?? Date.now()
      this.generationMs += Math.max(0, end - start)
    }
    this.stepStartedAt = undefined
    this.firstTokenAt = undefined
    this.stepStreamedAt = undefined
  }

  /** 生成阶段平均速度：只统计模型产出的 token，分母是同批步骤的生成耗时。 */
  tokensPerSecond(): number {
    const generated = this.outputTokens + this.reasoningTokens
    if (generated <= 0) return 0
    const ms = this.generationMs > 0 ? this.generationMs : this.durationMs()
    return ms < 200 ? 0 : generated / (ms / 1000)
  }

  /** 模型请求失败并已安排自动重试；等待期间过程卡保持可见的失败原因。 */
  retryScheduled(input: { attempt?: number; message: string; waitMs?: number }): void {
    const parts: string[] = []
    if (input.attempt !== undefined) parts.push(`第 ${input.attempt} 次`)
    if (input.waitMs !== undefined) parts.push(formatRetryWait(input.waitMs))
    const suffix = parts.length > 0 ? `（${parts.join("，")}）` : ""
    this.warning = `⚠️ 模型请求失败：${oneLine(input.message, 300)}${suffix}`
  }

  /** 单步失败但尚未收到重试安排时，也把错误原因留在过程卡里。 */
  stepFailed(message: string): void {
    this.warning = `⚠️ 模型请求失败：${oneLine(message, 300)}`
  }

  clearWarning(): boolean {
    if (this.warning === undefined) return false
    this.warning = undefined
    return true
  }

  /** 标记/清除等待子任务状态；只影响非终态卡片，返回状态是否变化。 */
  setSubagentWaiting(waiting: boolean): boolean {
    if (this.finished || this.waitingForSubagent === waiting) return false
    this.waitingForSubagent = waiting
    return true
  }

  finish(status: ProgressStatus, note?: string): void {
    if (this.finished) return
    this.status = status
    this.waitingForSubagent = false
    this.endedAt = Date.now()
    this.warning = undefined
    if (note) this.note = note
  }

  /** 结果已作为独立消息发出；此后过程卡不再重复展示回答正文。 */
  markResultDelivered(): boolean {
    return this.markTextDelivered()
  }

  durationMs(): number {
    return Math.max(0, (this.endedAt ?? Date.now()) - this.startedAt)
  }

  finalText(): string {
    return this.text.trim()
  }

  usageInfo(): UsageInfo {
    const usage = this.usage()
    return {
      model: this.meta.model,
      agent: this.meta.agent,
      durationMs: this.durationMs(),
      tokens: usage.tokens,
      contextUsed: this.contextUsed,
      contextLimit: this.contextLimit,
      rate: this.tokensPerSecond(),
      cost: usage.cost,
    }
  }

  usageLine(config: RemoteConfig): string {
    return formatUsageLine(this.usageInfo(), config.result.includeUsage)
  }

  private renderReasoning(config: RemoteConfig): CardElement | undefined {
    if (!config.mirror.reasoning) return undefined
    const value = this.reasoning.trim()
    if (value.length === 0) return undefined

    const limited = tailLines(value, config.mirror.reasoningMaxLines)
    const prefix = limited.omittedLines > 0 ? `…（前 ${limited.omittedLines} 行已省略）\n\n` : ""
    // 运行中按开关展开；结束后只在关闭 reasoningCollapseOnFinish 时保持展开。
    const collapsed = this.finished
      ? config.mirror.reasoningCollapseOnFinish
      : !config.mirror.reasoningExpanded
    const title = `🧠 思考过程 · ${formatDuration(this.durationMs())}${collapsed ? "（已折叠）" : ""}`
    return panel(title, [md(prefix + limited.text)], !collapsed)
  }

  private renderText(config: RemoteConfig): CardElement | undefined {
    const value = this.text.slice(this.deliveredChars).trim()
    if (value.length === 0) return undefined
    const limited = truncateTail(value, config.mirror.textMaxChars)
    const prefix = limited.omitted > 0 ? `…（前 ${limited.omitted} 字已省略）\n\n` : ""
    return md(`${prefix}${limited.text}`)
  }

  /** 执行区与思考区一样是可折叠面板：运行中按开关展开，结束后折叠。 */
  private renderTools(config: RemoteConfig): CardElement | undefined {
    if (config.mirror.tools === "none" || this.tools.size === 0) return undefined
    const all = [...this.tools.values()]
    const shown = all.slice(Math.max(0, all.length - config.mirror.toolMaxItems))
    const lines: string[] = []
    if (all.length > shown.length) lines.push(`…（前 ${all.length - shown.length} 条已省略）`)

    for (const tool of shown) {
      const statusIcon = toolStatusIcon(tool.status)
      const name = tool.name || "tool"
      const detail = tool.detail ? ` · ${tool.detail}` : ""
      lines.push(`- ${statusIcon} ${toolEmoji(name)} \`${name}\`${detail}`)
      if (config.mirror.tools === "full" && tool.output) {
        const trimmed = truncateHead(tool.output, config.mirror.toolOutputMaxChars)
        const fence = "```"
        lines.push(`${fence}\n${trimmed.text.replaceAll(fence, "` ` `")}\n${fence}`)
        if (trimmed.omitted > 0) lines.push(`…（输出省略 ${trimmed.omitted} 字）`)
      } else if (config.mirror.tools === "summary" && tool.status === "error" && tool.output) {
        lines.push(`  > ${tool.output}`)
      }
    }
    const collapsed = this.finished || !config.mirror.toolsExpanded
    const count = all.length > shown.length ? `${shown.length}/${all.length} 项` : `${all.length} 项`
    return panel(`🔧 执行过程 · ${count}${collapsed ? "（已折叠）" : ""}`, [md(lines.join("\n"))], !collapsed)
  }

  render(config: RemoteConfig): Record<string, unknown> {
    const elements: CardElement[] = []
    if (this.warning) elements.push(md(this.warning))
    const reasoning = this.renderReasoning(config)
    if (reasoning) elements.push(reasoning)
    const text = this.renderText(config)
    if (text) elements.push(text)
    const tools = this.renderTools(config)
    if (tools) elements.push(tools)

    const usage = this.usageLine(config)
    const noteParts = [usage]
    if (this.note) noteParts.push(this.note)
    if (noteParts.some((item) => item.length > 0)) {
      elements.push(md(`*${noteParts.filter((item) => item.length > 0).join(" · ")}*`))
    }
    const status =
      this.status === "running" && this.waitingForSubagent && config.notifications.subagentRunning
        ? SESSION_STATUS.progressSubagent
        : STATUS_META[this.status]
    const footer = sessionFooter({
      sessionTitle: this.meta.title,
      directory: this.meta.directory,
      isFocus: this.meta.isFocus,
      status,
    })
    if (footer) {
      if (elements.length > 0) elements.push(hr())
      elements.push(footer)
    }
    if (!this.meta.isFocus) elements.push(focusButton(this.sessionID, this.meta.title))

    const title = sessionCardTitle({
      isFocus: this.meta.isFocus,
      status,
      sessionTitle: this.meta.title,
    })
    return buildCard({
      title,
      template: COLORS.progress,
      elements,
    })
  }
}

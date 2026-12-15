import { errorMessage, logWarn } from "./log"

export interface ErrorAlertInput {
  scene: string
  detail: string
  sessionTitle?: string
  directory?: string
  at?: number
}

export interface ErrorAlertOptions {
  send: (text: string) => Promise<void>
  enabled?: () => boolean
  /** 相同“场景 + 错误摘要”的去重窗口。 */
  dedupeMs?: number
  /** 两条不同告警之间的最小间隔，避免短时间内刷屏。 */
  minIntervalMs?: number
  now?: () => number
}

const DEFAULT_DEDUPE_MS = 60_000
const DEFAULT_MIN_INTERVAL_MS = 1_500
const MAX_REMEMBERED = 200

function oneLine(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim()
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`
}

export function formatErrorAlert(input: ErrorAlertInput): string {
  const at = new Date(input.at ?? Date.now())
  const stamp = Number.isNaN(at.getTime()) ? "" : at.toISOString().replace("T", " ").replace(/\.\d+Z$/, "Z")
  const lines = ["⚠️ 飞书远程发生错误", "", `场景：${input.scene}`]
  if (input.sessionTitle) lines.push(`会话：${oneLine(input.sessionTitle, 120)}`)
  if (input.directory) lines.push(`工作区：${input.directory}`)
  lines.push("", `原因：${oneLine(input.detail, 1200)}`)
  if (stamp) lines.push("", `时间：${stamp}`)
  return lines.join("\n")
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 将运行时错误/警告投递到飞书。发送函数必须是底层直连实现，本类自身不再触发告警，
 * 避免告警发送失败时递归。开关关闭、重复错误或发送失败都只记录本地日志。
 */
export class ErrorAlertNotifier {
  private readonly options: ErrorAlertOptions
  private readonly recent = new Map<string, number>()
  private lastSentAt = 0
  private tail: Promise<unknown> = Promise.resolve()

  constructor(options: ErrorAlertOptions) {
    this.options = options
  }

  private enabled(): boolean {
    return this.options.enabled?.() ?? true
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  /** 返回本次是否实际发送；同一错误在冷却窗口内会被去重。 */
  async report(input: ErrorAlertInput): Promise<boolean> {
    if (!this.enabled()) return false
    const now = this.now()
    const detail = oneLine(input.detail, 500)
    const fingerprint = `${input.scene}\u0000${detail}`
    const last = this.recent.get(fingerprint)
    const dedupeMs = this.options.dedupeMs ?? DEFAULT_DEDUPE_MS
    if (last !== undefined && now - last < dedupeMs) return false

    const minInterval = this.options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS
    const wait = Math.max(0, this.lastSentAt + minInterval - now)
    this.recent.set(fingerprint, now)
    if (this.recent.size > MAX_REMEMBERED) {
      const oldest = this.recent.keys().next().value
      if (oldest !== undefined) this.recent.delete(oldest)
    }

    const task = this.tail.then(async () => {
      if (wait > 0) await sleep(wait)
      if (!this.enabled()) return false
      const sentAt = this.now()
      this.lastSentAt = sentAt
      this.recent.set(fingerprint, sentAt)
      try {
        await this.options.send(formatErrorAlert({ ...input, at: input.at ?? sentAt }))
        return true
      } catch (error) {
        logWarn("发送错误告警失败", errorMessage(error))
        return false
      }
    })
    this.tail = task.catch(() => false)
    return task
  }
}

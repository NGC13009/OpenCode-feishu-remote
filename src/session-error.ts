import { oneLine } from "./bridge/format"

/** OpenCode `session.*.failed` / `session.retry.scheduled` 事件里的结构化错误字段。 */
export interface SessionErrorLike {
  type?: unknown
  message?: unknown
  status?: unknown
  response?: { body?: unknown }
  retryAfterMs?: unknown
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

/**
 * 把会话错误整理成一行可读文本：优先保留 HTTP 状态码与 message，
 * 响应体与其它信息不同时再附加，避免卡片只显示笼统的 unknown error。
 */
export function formatSessionError(error: unknown, max = 600): string {
  if (typeof error === "string") return oneLine(error, max) || "未知错误"
  const data = record(error)
  if (!data) {
    const text = error === undefined || error === null ? "" : String(error)
    return oneLine(text, max) || "未知错误"
  }
  const status =
    typeof data.status === "number" && Number.isInteger(data.status) && data.status >= 100 && data.status <= 599
      ? data.status
      : undefined
  const response = record(data.response)
  const body = nonEmptyString(response?.body)
  const message = nonEmptyString(data.message)
  const type = nonEmptyString(data.type)
  const text = message ?? body ?? type ?? "未知错误"
  const head = status !== undefined ? `HTTP ${status}：${text}` : text
  if (body && body !== text && !text.includes(body)) return oneLine(`${head}（${body}）`, max)
  return oneLine(head, max)
}

/** 优先使用服务端给出的 retryAfterMs；缺失时按事件里的下次重试时间戳估算。 */
export function retryWaitMs(error: unknown, at: unknown, now = Date.now()): number | undefined {
  const fromError = finiteNonNegative(record(error)?.retryAfterMs)
  if (fromError !== undefined) return fromError
  if (typeof at === "number" && Number.isFinite(at) && at > 1_000_000_000_000) return Math.max(0, at - now)
  return undefined
}

/** 重试等待时间的中文短语，例如“约 30 秒后重试”。 */
export function formatRetryWait(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "即将重试"
  if (ms < 1000) return "不到 1 秒后重试"
  const seconds = Math.ceil(ms / 1000)
  if (seconds < 60) return `约 ${seconds} 秒后重试`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest === 0 ? `约 ${minutes} 分钟后重试` : `约 ${minutes} 分 ${rest} 秒后重试`
}

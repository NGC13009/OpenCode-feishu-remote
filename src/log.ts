import { writeLog } from "./debug"

const PREFIX = "[feishu-remote]"

export function logInfo(message: string): void {
  console.log(`${PREFIX} ${message}`)
  writeLog("info", message)
}

export function logWarn(message: string, detail?: unknown): void {
  if (detail === undefined) console.warn(`${PREFIX} ${message}`)
  else console.warn(`${PREFIX} ${message}`, detail)
  writeLog("warn", message, detail)
}

export function logError(message: string, detail?: unknown): void {
  if (detail === undefined) console.error(`${PREFIX} ${message}`)
  else console.error(`${PREFIX} ${message}`, detail)
  writeLog("error", message, detail)
}

/** 结构化错误响应体：飞书 SDK 抛出 Axios 异常时，具体原因通常只在 response.data 里。 */
function responseErrorDetail(error: unknown): string {
  if (typeof error !== "object" || error === null) return ""
  const record = error as Record<string, unknown>
  const response = record.response as Record<string, unknown> | undefined
  const data = response?.data ?? record.data
  if (typeof data === "string") return data.trim()
  if (typeof data !== "object" || data === null) return ""
  const body = data as Record<string, unknown>
  const parts: string[] = []
  const code = body.code
  if (typeof code === "number" || (typeof code === "string" && code.trim().length > 0)) parts.push(`code ${code}`)
  if (typeof body.msg === "string" && body.msg.trim().length > 0) parts.push(body.msg.trim())
  if (typeof body.ext === "string" && body.ext.trim().length > 0) parts.push(body.ext.trim())
  if (parts.length > 0) return parts.join("；")
  try {
    const json = JSON.stringify(body)
    return typeof json === "string" && json.length > 0 && json !== "{}" ? json : ""
  } catch {
    return ""
  }
}

export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error
  const detail = responseErrorDetail(error)
  const base = error instanceof Error
    ? error.message
    : (() => {
      try {
        return JSON.stringify(error) ?? String(error)
      } catch {
        return String(error)
      }
    })()
  if (detail && !base.includes(detail)) return base ? `${base}（${detail}）` : detail
  return base
}

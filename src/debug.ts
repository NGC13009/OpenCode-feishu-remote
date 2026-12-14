import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs"
import { dirname } from "node:path"
import { logPath } from "./paths"

const MAX_BYTES = 2 * 1024 * 1024

export function logFilePath(): string {
  return logPath()
}

/** 同时写入进程日志与独立文件；插件运行在 server 内，stdout 通常不可见。 */
export function writeLog(level: "info" | "warn" | "error", message: string, detail?: unknown): void {
  const line = `${new Date().toISOString()} ${level.toUpperCase()} ${message}${detail === undefined ? "" : ` :: ${format(detail)}`}\n`
  try {
    const path = logFilePath()
    mkdirSync(dirname(path), { recursive: true })
    if (existsSync(path) && statSync(path).size > MAX_BYTES) {
      renameSync(path, `${path}.1`)
    }
    appendFileSync(path, line, "utf8")
  } catch {
    // 日志失败不能影响主流程
  }
}

function format(value: unknown): string {
  if (value instanceof Error) return value.stack ?? value.message
  if (typeof value === "string") return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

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

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "string") return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

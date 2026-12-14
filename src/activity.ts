import type { SessionInfoLike } from "./types"

/** 状态卡展示的「最近有更新」统计窗口。 */
export const ACTIVITY_WINDOWS = [
  { minutes: 30, ms: 30 * 60_000 },
  { minutes: 240, ms: 4 * 60 * 60_000 },
  { minutes: 1440, ms: 24 * 60 * 60_000 },
] as const

export interface ActivityWindowStats {
  minutes: number
  sessions: number
  workspaces: number
}

export interface ActivityStats {
  /** 正在执行的会话数。 */
  runningSessions: number
  /** 正在执行的会话涉及的工作区数。 */
  runningWorkspaces: number
  /** 各时间窗口内有更新的会话与工作区。 */
  windows: ActivityWindowStats[]
  /** 最近一轮执行成功、但尚未在任何 OpenCode 客户端查看过的会话数。 */
  unviewedSessions: number
}

function isRunning(info: SessionInfoLike): boolean {
  const time = info.time ?? {}
  return typeof time.busy === "number" && (time.idle ?? 0) < time.busy
}

function isRecent(info: SessionInfoLike, now: number, windowMs: number): boolean {
  return typeof info.time?.updated === "number" && now - info.time.updated <= windowMs
}

/**
 * 执行成功但尚未在任何 OpenCode 客户端查看过的会话：OpenCode TUI 用 `time.viewed` 与
 * `time.idle` 判断未读，飞书等外部客户端的阅读不会推进 `time.viewed`。
 */
function isUnviewed(info: SessionInfoLike): boolean {
  const time = info.time ?? {}
  if (info.outcome !== "succeeded") return false
  if (typeof time.idle !== "number") return false
  if (isRunning(info)) return false
  return (time.viewed ?? 0) < time.idle
}

function countWorkspaces(sessions: SessionInfoLike[]): number {
  const directories = new Set<string>()
  for (const info of sessions) {
    const directory = info.location?.directory
    if (directory) directories.add(directory)
  }
  return directories.size
}

export function summarizeActivity(sessions: SessionInfoLike[], now = Date.now()): ActivityStats {
  const running = sessions.filter(isRunning)
  return {
    runningSessions: running.length,
    runningWorkspaces: countWorkspaces(running),
    windows: ACTIVITY_WINDOWS.map((window) => {
      const recent = sessions.filter((info) => isRecent(info, now, window.ms))
      return {
        minutes: window.minutes,
        sessions: recent.length,
        workspaces: countWorkspaces(recent),
      }
    }),
    unviewedSessions: sessions.filter(isUnviewed).length,
  }
}

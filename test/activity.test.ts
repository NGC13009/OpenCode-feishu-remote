import { describe, expect, test } from "bun:test"
import { summarizeActivity } from "../src/activity"
import type { SessionInfoLike } from "../src/types"

const NOW = 1_000_000_000

function session(overrides: Partial<SessionInfoLike> & { time?: SessionInfoLike["time"] }): SessionInfoLike {
  return { id: Math.random().toString(36).slice(2), ...overrides }
}

describe("活跃统计", () => {
  test("执行中的会话与工作区按目录去重", () => {
    const stats = summarizeActivity(
      [
        session({ location: { directory: "E:/a" }, time: { busy: NOW - 1000, idle: NOW - 5000 } }),
        session({ location: { directory: "E:/a" }, time: { busy: NOW - 2000, idle: NOW - 6000 } }),
        session({ location: { directory: "E:/b" }, time: { busy: NOW - 1000, idle: NOW - 5000 } }),
        session({ location: { directory: "E:/b" }, time: { busy: NOW - 5000, idle: NOW - 1000 } }),
      ],
      NOW,
    )
    expect(stats.runningSessions).toBe(3)
    expect(stats.runningWorkspaces).toBe(2)
  })

  test("按 30 分钟、4 小时、24 小时窗口统计会话与工作区", () => {
    const stats = summarizeActivity(
      [
        session({ location: { directory: "E:/a" }, time: { updated: NOW - 1_000 } }),
        session({ location: { directory: "E:/b" }, time: { updated: NOW - 2 * 60 * 60_000 } }),
        session({ location: { directory: "E:/c" }, time: { updated: NOW - 10 * 60 * 60_000 } }),
        session({ location: { directory: "E:/d" }, time: { updated: NOW - 25 * 60 * 60_000 } }),
      ],
      NOW,
    )
    expect(stats.windows).toEqual([
      { minutes: 30, sessions: 1, workspaces: 1 },
      { minutes: 240, sessions: 2, workspaces: 2 },
      { minutes: 1440, sessions: 3, workspaces: 3 },
    ])
  })

  test("执行成功且未被查看的会话计为计算机本地 OpenCode 端未查看", () => {
    const stats = summarizeActivity(
      [
        session({ outcome: "succeeded", time: { idle: NOW - 1000, viewed: NOW - 2000 } }),
        session({ outcome: "succeeded", time: { idle: NOW - 1000, viewed: NOW - 500 } }),
        session({ outcome: "succeeded", time: { idle: NOW - 1000 } }),
        session({ outcome: "failed", time: { idle: NOW - 1000 } }),
        session({ outcome: "succeeded", time: { busy: NOW - 500, idle: NOW - 1000 } }),
      ],
      NOW,
    )
    expect(stats.unviewedSessions).toBe(2)
  })
})

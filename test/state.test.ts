import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { DEFAULT_STATE, readState, updateState, writeState } from "../src/state"

const root = resolve(".temp", `state-test-${crypto.randomUUID()}`)
const stateFile = join(root, "state.json")

beforeAll(() => {
  mkdirSync(root, { recursive: true })
  process.env.OPENCODE_FEISHU_REMOTE_STATE = stateFile
  process.env.OPENCODE_FEISHU_REMOTE_LOG = join(root, "test.log")
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  delete process.env.OPENCODE_FEISHU_REMOTE_STATE
  delete process.env.OPENCODE_FEISHU_REMOTE_LOG
})

describe("状态文件", () => {
  test("状态文件不存在时返回默认值", () => {
    rmSync(stateFile, { force: true })
    const state = readState()
    expect(state).toEqual({ ...DEFAULT_STATE, workspaces: [] })
  })

  test("状态文件损坏时回落到默认值并记录警告", () => {
    writeFileSync(stateFile, "{ not json", "utf8")
    const warnings: string[] = []
    const original = console.warn
    console.warn = (...args: any[]) => {
      warnings.push(args.join(" "))
    }
    try {
      expect(readState()).toEqual({ ...DEFAULT_STATE, workspaces: [] })
    } finally {
      console.warn = original
    }
    expect(warnings.join("\n")).toContain("状态文件读取失败")
  })

  test("读取时过滤非法工作区并去重", () => {
    writeFileSync(
      stateFile,
      JSON.stringify({
        schemaVersion: 99,
        enabled: "yes",
        focusSessionID: "",
        workspaceDirectory: "E:/workspace",
        lastChatId: 123,
        receiverOpenId: "ou_1",
        mirrorSessions: "everyone",
        progress: "yes",
        thinking: "yes",
        tools: "no",
        thinkingExpanded: 1,
        toolsExpanded: null,
        workspaces: ["E:/a", "E:/a", "", 5, "E:/b"],
        updatedAt: "later",
      }),
      "utf8",
    )

    const state = readState()
    expect(state.schemaVersion).toBe(1)
    expect(state.enabled).toBe(DEFAULT_STATE.enabled)
    expect(state.focusSessionID).toBeUndefined()
    expect(state.workspaceDirectory).toBe("E:/workspace")
    expect(state.lastChatId).toBeUndefined()
    expect(state.receiverOpenId).toBe("ou_1")
    expect(state.mirrorSessions).toBeUndefined()
    expect(state.progress).toBeUndefined()
    expect(state.thinking).toBeUndefined()
    expect(state.tools).toBeUndefined()
    expect(state.thinkingExpanded).toBeUndefined()
    expect(state.toolsExpanded).toBeUndefined()
    expect(state.workspaces).toEqual(["E:/a", "E:/b"])
    expect(state.updatedAt).toBe(0)
  })

  test("写入后回读保持一致并更新时间戳", () => {
    const written = writeState({
      schemaVersion: 1,
      enabled: false,
      focusSessionID: "ses_1",
      workspaces: ["E:/a"],
      mirrorSessions: "focus",
      progress: false,
      thinking: true,
      tools: false,
      thinkingExpanded: false,
      toolsExpanded: true,
      updatedAt: 0,
    })

    expect(written.schemaVersion).toBe(1)
    expect(written.updatedAt).toBeGreaterThan(0)

    const state = readState()
    expect(state.enabled).toBe(false)
    expect(state.focusSessionID).toBe("ses_1")
    expect(state.workspaces).toEqual(["E:/a"])
    expect(state.mirrorSessions).toBe("focus")
    expect(state.progress).toBe(false)
    expect(state.thinking).toBe(true)
    expect(state.tools).toBe(false)
    expect(state.thinkingExpanded).toBe(false)
    expect(state.toolsExpanded).toBe(true)
  })

  test("旧状态文件缺少错误提醒字段时默认开启", () => {
    writeFileSync(stateFile, JSON.stringify({ schemaVersion: 1, enabled: true, workspaces: [], updatedAt: 0 }), "utf8")
    expect(readState().alertErrors).toBe(true)
  })

  test("错误提醒字段类型异常时回落到默认开启", () => {
    writeFileSync(
      stateFile,
      JSON.stringify({ schemaVersion: 1, enabled: true, alertErrors: "off", workspaces: [], updatedAt: 0 }),
      "utf8",
    )
    expect(readState().alertErrors).toBe(true)
  })

  test("错误提醒开关可以写入状态文件并回读", () => {
    writeState({ ...DEFAULT_STATE, alertErrors: false })
    expect(readState().alertErrors).toBe(false)
    updateState({ alertErrors: true })
    expect(readState().alertErrors).toBe(true)
  })

  test("增量更新保留未覆盖的字段", () => {
    writeState({
      schemaVersion: 1,
      enabled: true,
      focusSessionID: "ses_1",
      workspaces: ["E:/a"],
      updatedAt: 0,
    })

    const next = updateState({ workspaceDirectory: "E:/workspace" })
    expect(next.focusSessionID).toBe("ses_1")
    expect(next.workspaceDirectory).toBe("E:/workspace")
    expect(readState().focusSessionID).toBe("ses_1")
  })
})

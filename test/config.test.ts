import { describe, expect, test } from "bun:test"
import { DEFAULT_CONFIG, mergeConfig, readConfig, resetConfigCache } from "../src/config"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

describe("行为配置合并", () => {
  test("空配置回落默认值", () => {
    expect(mergeConfig({})).toEqual(DEFAULT_CONFIG)
    expect(mergeConfig(null)).toEqual(DEFAULT_CONFIG)
  })

  test("合法字段覆盖默认值", () => {
    const config = mergeConfig({
      mirror: { sessions: "all", reasoningMaxLines: 5, reasoningExpanded: false, tools: "full", toolsExpanded: false },
      result: { mode: "text", includeUsage: false },
      notifications: { complete: false },
      media: { maxDownloadMb: 5 },
    })
    expect(config.mirror.sessions).toBe("all")
    expect(config.mirror.reasoningMaxLines).toBe(5)
    expect(config.mirror.reasoningExpanded).toBe(false)
    expect(config.mirror.tools).toBe("full")
    expect(config.mirror.toolsExpanded).toBe(false)
    expect(config.result.mode).toBe("text")
    expect(config.result.includeUsage).toBe(false)
    expect(config.notifications.complete).toBe(false)
    expect(config.media.maxDownloadMb).toBe(5)
    expect(config.notifications.permission).toBe(true)
  })

  test("非法值回落默认并夹紧范围", () => {
    const config = mergeConfig({
      mirror: { sessions: "nonsense", reasoningMaxLines: 9999 },
      progress: { intervalMs: 10 },
      result: { maxChars: -1 },
    })
    expect(config.mirror.sessions).toBe(DEFAULT_CONFIG.mirror.sessions)
    expect(config.mirror.reasoningMaxLines).toBe(200)
    expect(config.progress.intervalMs).toBe(300)
    expect(config.result.maxChars).toBe(100)
  })

  test("子任务运行中状态默认不发送，可在通知配置中开启", () => {
    expect(DEFAULT_CONFIG.notifications.subagentRunning).toBe(false)
    expect(mergeConfig({}).notifications.subagentRunning).toBe(false)
    expect(mergeConfig({ notifications: { subagentRunning: true } }).notifications.subagentRunning).toBe(true)
  })

  test("连接提示与处理表情可配置", () => {
    const config = mergeConfig({
      notifications: { connect: false, disconnect: false },
      reaction: { enabled: false, emoji: "DONE" },
    })
    expect(config.notifications.connect).toBe(false)
    expect(config.notifications.disconnect).toBe(false)
    expect(config.reaction.enabled).toBe(false)
    expect(config.reaction.emoji).toBe("DONE")
    expect(DEFAULT_CONFIG.reaction.emoji).toBe("Typing")
    expect(mergeConfig({ reaction: { emoji: "  " } }).reaction.emoji).toBe(DEFAULT_CONFIG.reaction.emoji)
  })

  test("配置文件不存在时使用默认值", () => {
    const path = `.temp/missing-config-${crypto.randomUUID()}.json`
    process.env.OPENCODE_FEISHU_REMOTE_CONFIG = path
    resetConfigCache()

    const result = readConfig()
    expect(result.error).toBeUndefined()
    expect(result.path).toBe(path)
    expect(result.config).toEqual(DEFAULT_CONFIG)

    delete process.env.OPENCODE_FEISHU_REMOTE_CONFIG
    resetConfigCache()
  })

  test("读取合法配置并保留未覆盖的默认值", () => {
    const path = `.temp/valid-config-${crypto.randomUUID()}.json`
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ mirror: { sessions: "focus" } }), "utf8")
    process.env.OPENCODE_FEISHU_REMOTE_CONFIG = path
    resetConfigCache()

    const result = readConfig()
    expect(result.error).toBeUndefined()
    expect(result.config.mirror.sessions).toBe("focus")
    expect(result.config.mirror.tools).toBe(DEFAULT_CONFIG.mirror.tools)

    delete process.env.OPENCODE_FEISHU_REMOTE_CONFIG
    resetConfigCache()
    rmSync(path, { force: true })
  })

  test("读取损坏的配置文件时回落到默认值并给出错误", () => {
    const path = ".temp/test-config.json"
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, "{ not json", "utf8")
    process.env.OPENCODE_FEISHU_REMOTE_CONFIG = path
    resetConfigCache()
    const result = readConfig()
    expect(result.error).toBeDefined()
    expect(result.config).toEqual(DEFAULT_CONFIG)
    delete process.env.OPENCODE_FEISHU_REMOTE_CONFIG
    resetConfigCache()
  })
})

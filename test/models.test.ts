import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  modelKey,
  modelPageCount,
  orderModels,
  readRecentModels,
  resolveModelRef,
  type ModelSummary,
} from "../src/models"

const root = resolve(".temp", `models-test-${crypto.randomUUID()}`)

beforeAll(() => {
  mkdirSync(root, { recursive: true })
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

function model(providerID: string, id: string, name = id, context?: number): ModelSummary {
  return context === undefined ? { providerID, id, name } : { providerID, id, name, context }
}

describe("TUI 最近使用模型", () => {
  test("读取 recent 并丢弃重复与非法条目", () => {
    const path = join(root, "model.json")
    writeFileSync(
      path,
      JSON.stringify({
        recent: [
          { providerID: "lbz", modelID: "deepseek-v4.1-flash" },
          { providerID: "lbz", modelID: "deepseek-v4.1-flash" },
          { providerID: "openrouter", modelID: "anthropic/claude-sonnet-4" },
          { providerID: "", modelID: "broken" },
          { providerID: "lbz", modelID: 42 },
          null,
        ],
        favorite: [],
        variant: {},
      }),
    )
    expect(readRecentModels(path)).toEqual([
      { providerID: "lbz", id: "deepseek-v4.1-flash" },
      { providerID: "openrouter", id: "anthropic/claude-sonnet-4" },
    ])
  })

  test("文件缺失或损坏时返回空列表", () => {
    expect(readRecentModels(join(root, "missing.json"))).toEqual([])
    const bad = join(root, "bad.json")
    writeFileSync(bad, "{not json")
    expect(readRecentModels(bad)).toEqual([])
  })

  test("最近使用排在最前，已下架的条目直接丢弃，其余保持目录顺序", () => {
    const models = [
      model("deepseek", "deepseek-v4-pro"),
      model("lbz", "deepseek-v4.1-flash"),
      model("opencode", "big-pickle"),
    ]
    const ordered = orderModels(models, [
      { providerID: "opencode", id: "big-pickle" },
      { providerID: "gone", id: "removed" },
      { providerID: "deepseek", id: "deepseek-v4-pro" },
    ])
    expect(ordered.map(modelKey)).toEqual([
      "opencode/big-pickle",
      "deepseek/deepseek-v4-pro",
      "lbz/deepseek-v4.1-flash",
    ])
  })

  test("分页按每页 10 个计算，空列表仍有一页", () => {
    expect(modelPageCount(0)).toBe(1)
    expect(modelPageCount(10)).toBe(1)
    expect(modelPageCount(11)).toBe(2)
    expect(modelPageCount(25)).toBe(3)
  })
})

describe("模型解析", () => {
  const models = [
    model("lbz", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash"),
    model("deepseek", "deepseek-v4-pro", "DeepSeek V4 Pro"),
    model("openrouter", "anthropic/claude-sonnet-4", "Claude Sonnet 4"),
    model("dspark", "deepseek-v4-flash-vision-exp", "DeepSeek V4 Flash Vision Exp"),
  ]

  test("按列表序号解析", () => {
    expect(resolveModelRef("2", models)).toMatchObject({ status: "ok", model: models[1] })
    expect(resolveModelRef("99", models)).toEqual({ status: "none" })
  })

  test("按完整 provider/id 解析，模型 ID 含斜杠时不会被拆坏", () => {
    expect(resolveModelRef("openrouter/anthropic/claude-sonnet-4", models)).toMatchObject({
      status: "ok",
      model: models[2],
    })
  })

  test("按模型 ID、显示名与唯一前缀解析", () => {
    expect(resolveModelRef("deepseek-v4.1-flash", models)).toMatchObject({ status: "ok", model: models[0] })
    expect(resolveModelRef("Claude Sonnet 4", models)).toMatchObject({ status: "ok", model: models[2] })
    expect(resolveModelRef("big-", [model("opencode", "big-pickle", "Big Pickle")])).toMatchObject({ status: "ok" })
  })

  test("前缀命中多个模型时返回候选，而不是随便选一个", () => {
    const result = resolveModelRef("deepseek", models)
    expect(result.status).toBe("ambiguous")
    if (result.status === "ambiguous") {
      expect(result.candidates).toContain("lbz/deepseek-v4.1-flash")
      expect(result.candidates).toContain("deepseek/deepseek-v4-pro")
    }
  })

  test("完全不匹配时返回 none", () => {
    expect(resolveModelRef("no-such-model", models)).toEqual({ status: "none" })
  })
})

import { readFileSync } from "node:fs"
import { modelPreferencePath } from "./paths"

/** 模型列表卡片每页条数；与 hub 的翻页逻辑共用。 */
export const MODEL_PAGE_SIZE = 10

export interface ModelRef {
  providerID: string
  id: string
}

export interface ModelSummary extends ModelRef {
  name: string
  context?: number
}

export type ModelResolution =
  | { status: "ok"; model: ModelSummary }
  | { status: "ambiguous"; candidates: string[] }
  | { status: "none" }

export function modelKey(model: ModelRef): string {
  return `${model.providerID}/${model.id}`
}

export function modelPageCount(total: number): number {
  return Math.max(1, Math.ceil(total / MODEL_PAGE_SIZE))
}

/**
 * 读取 TUI 的最近使用模型（`model.json` 的 `recent`）。
 * 字段是 `modelID`，对应模型目录里的 `ModelInfo.id`；文件缺失或损坏时按空列表处理。
 */
export function readRecentModels(path = modelPreferencePath()): ModelRef[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"))
  } catch {
    return []
  }
  if (typeof parsed !== "object" || parsed === null) return []
  const recent = (parsed as Record<string, unknown>).recent
  if (!Array.isArray(recent)) return []
  const output: ModelRef[] = []
  const seen = new Set<string>()
  for (const item of recent) {
    if (typeof item !== "object" || item === null) continue
    const record = item as Record<string, unknown>
    const providerID = typeof record.providerID === "string" ? record.providerID : ""
    const id = typeof record.modelID === "string" ? record.modelID : ""
    if (!providerID || !id) continue
    const key = `${providerID}/${id}`
    if (seen.has(key)) continue
    seen.add(key)
    output.push({ providerID, id })
  }
  return output
}

/**
 * 与 TUI 模型选择器一致：最近使用优先，其余保持服务端返回的目录顺序。
 * 最近列表里已下架的模型直接丢弃，不占位置。
 */
export function orderModels(models: ModelSummary[], recent: ModelRef[]): ModelSummary[] {
  const index = new Map(models.map((model) => [modelKey(model), model]))
  const output: ModelSummary[] = []
  const seen = new Set<string>()
  for (const item of recent) {
    const key = modelKey(item)
    const model = index.get(key)
    if (!model || seen.has(key)) continue
    seen.add(key)
    output.push(model)
  }
  for (const model of models) {
    const key = modelKey(model)
    if (seen.has(key)) continue
    seen.add(key)
    output.push(model)
  }
  return output
}

/** 最近使用的行在卡片里带一个回看标记，序号仍按完整列表连续计算。 */
export function recentKeys(recent: ModelRef[]): Set<string> {
  return new Set(recent.map(modelKey))
}

/**
 * 解析用户输入：先按列表序号，再按完整 `provider/id`、模型 ID、显示名，
 * 最后做唯一前缀与包含匹配。模型 ID 自身可能包含 `/`（如 OpenRouter），
 * 因此不会简单按第一个斜杠拆分。
 */
export function resolveModelRef(input: string, ordered: ModelSummary[]): ModelResolution {
  const value = input.trim()
  if (!value) return { status: "none" }

  const index = Number(value)
  if (Number.isInteger(index) && index > 0 && index <= ordered.length) {
    return { status: "ok", model: ordered[index - 1]! }
  }

  const exact = ordered.find((model) => modelKey(model) === value) ?? ordered.find((model) => model.id === value)
  if (exact) return { status: "ok", model: exact }

  const lower = value.toLowerCase()
  const ci = ordered.filter(
    (model) =>
      modelKey(model).toLowerCase() === lower ||
      model.id.toLowerCase() === lower ||
      model.name.toLowerCase() === lower,
  )
  if (ci.length === 1) return { status: "ok", model: ci[0]! }
  if (ci.length > 1) return { status: "ambiguous", candidates: ci.map(modelKey) }

  const prefixed = ordered.filter(
    (model) =>
      model.id.toLowerCase().startsWith(lower) ||
      model.name.toLowerCase().startsWith(lower) ||
      modelKey(model).toLowerCase().startsWith(lower),
  )
  if (prefixed.length === 1) return { status: "ok", model: prefixed[0]! }
  if (prefixed.length > 1) return { status: "ambiguous", candidates: prefixed.map(modelKey) }

  const contained = ordered.filter(
    (model) => model.id.toLowerCase().includes(lower) || model.name.toLowerCase().includes(lower),
  )
  if (contained.length === 1) return { status: "ok", model: contained[0]! }
  if (contained.length > 1) return { status: "ambiguous", candidates: contained.map(modelKey) }
  return { status: "none" }
}

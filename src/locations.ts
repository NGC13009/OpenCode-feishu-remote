import { isAbsolute, normalize, relative, resolve } from "node:path"

/** LocationRouter 只需要 ctx 的目录信息，便于测试注入最小对象。 */
export interface LocationLike {
  readonly location?: { directory?: string }
}

/** 路径比较键：Windows 下大小写不敏感，其他平台保持原样。 */
function pathKey(directory: string): string {
  const normalized = normalize(resolve(directory))
  return process.platform === "win32" ? normalized.toLowerCase() : normalized
}

/**
 * 每个 attach 的 ctx 按目录登记，作为“会话属于哪个 location”的唯一解析入口。
 *
 * 解析顺序：精确目录 → 最近的祖先目录。祖先匹配用于 worktree、subpath 这类
 * 会话目录落在已加载项目目录之下的情况；无法解析时不猜测，由调用方决定回落。
 */
export class LocationRouter<C extends LocationLike> {
  private readonly contexts = new Map<string, C>()
  private readonly order: string[] = []

  /** 返回该 ctx 对应的规范化键。 */
  keyOf(ctx: C): string {
    const directory = ctx.location?.directory
    return directory ? pathKey(directory) : ""
  }

  /** 登记 ctx；同一目录的新 ctx 替换旧 ctx（插件热重载）。 */
  register(ctx: C): void {
    const key = this.keyOf(ctx)
    if (!key) return
    if (!this.contexts.has(key)) this.order.push(key)
    this.contexts.set(key, ctx)
  }

  /** 注销 ctx；只移除同一对象，避免旧 ctx 的延迟清理删掉新 ctx。 */
  unregister(ctx: C): boolean {
    const key = this.keyOf(ctx)
    if (!key) return false
    if (this.contexts.get(key) !== ctx) return false
    this.contexts.delete(key)
    const index = this.order.indexOf(key)
    if (index >= 0) this.order.splice(index, 1)
    return true
  }

  size(): number {
    return this.contexts.size
  }

  /** 已登记的全部目录，按登记顺序返回。 */
  directories(): string[] {
    return this.order.flatMap((key) => {
      const directory = this.contexts.get(key)?.location?.directory
      return directory ? [directory] : []
    })
  }

  /** 已登记的全部 ctx，按登记顺序返回。 */
  all(): C[] {
    return this.order.flatMap((key) => {
      const ctx = this.contexts.get(key)
      return ctx ? [ctx] : []
    })
  }

  /** 用于非会话级操作的主 ctx：最早登记且仍然存活的那个，保持行为稳定。 */
  primary(): C | undefined {
    for (const key of this.order) {
      const ctx = this.contexts.get(key)
      if (ctx) return ctx
    }
    return undefined
  }

  /** 精确匹配，其次取包含目标路径的最近祖先目录。 */
  get(directory?: string): C | undefined {
    if (!directory) return undefined
    const target = pathKey(directory)
    const exact = this.contexts.get(target)
    if (exact) return exact

    let bestKey = ""
    let best: C | undefined
    for (const [key, ctx] of this.contexts) {
      const rel = relative(key, target)
      if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
        if (key.length > bestKey.length) {
          bestKey = key
          best = ctx
        }
      }
    }
    return best
  }

  /** 只做精确匹配，用于判断某个目录是否已经加载过插件。 */
  has(directory?: string): boolean {
    if (!directory) return false
    return this.contexts.has(pathKey(directory))
  }

  clear(): void {
    this.contexts.clear()
    this.order.length = 0
  }
}

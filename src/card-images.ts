import { existsSync, realpathSync, statSync } from "node:fs"
import { extname, isAbsolute, relative, resolve } from "node:path"
import { errorMessage } from "./log"
import {
  imagePlaceholder,
  isFeishuImageKey,
  replaceMarkdownImages,
  scanMarkdownImages,
  type MarkdownImage,
} from "./cards/markdown-images"

export interface OmittedImage {
  /** 正文里写的原始路径（相对或绝对）。 */
  path: string
  alt?: string
  reason: string
}

export interface PreparedCardImages {
  markdown: string
  omitted: OmittedImage[]
  embedded: number
}

export interface CardImageStoreOptions {
  uploadImage: (path: string) => Promise<string>
  /** 单张图片上限，默认 10MB（飞书上传接口硬限制）。 */
  maxBytes?: number
  /** 单条消息最多内嵌多少张不同图片，默认 10。 */
  maxImages?: number
  /** image_key 缓存条目上限。 */
  maxCacheEntries?: number
}

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024
const DEFAULT_MAX_IMAGES = 10
const DEFAULT_MAX_CACHE_ENTRIES = 200
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"])

function isLocalImageExtension(path: string): boolean {
  return IMAGE_EXTENSIONS.has(extname(path).toLowerCase())
}

function isWindowsDrivePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value)
}

function isRemoteTarget(value: string): boolean {
  if (isWindowsDrivePath(value)) return false
  return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)
}

function realOrResolve(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

function isInside(parent: string, child: string): boolean {
  const root = realOrResolve(parent)
  const target = realOrResolve(child)
  const rel = relative(root, target)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

function normalizeAlt(alt: string | undefined): string {
  return (alt ?? "").replace(/\s+/g, " ").replace(/[[\]]/g, "\\$&").trim()
}

type ResolvedLocal =
  | { kind: "ok"; path: string }
  | { kind: "omitted"; reason: string }

type Resolution =
  | { kind: "key"; key: string }
  | { kind: "omitted"; reason: string }

/** 本地图片路径校验：只接受会话工作区内真实存在、格式与大小合法的图片。 */
function resolveLocalImage(target: string, directory: string | undefined, maxBytes: number): ResolvedLocal {
  const value = target.trim()
  if (!value) return { kind: "omitted", reason: "图片路径为空" }
  if (!directory) return { kind: "omitted", reason: "无法确定会话所在目录" }
  if (isRemoteTarget(value)) return { kind: "omitted", reason: "不支持远程或特殊协议图片" }

  const candidates: string[] = []
  candidates.push(isAbsolute(value) || isWindowsDrivePath(value) ? value : resolve(directory, value))
  if (value.includes("%")) {
    try {
      const decoded = decodeURIComponent(value)
      if (decoded !== value) {
        candidates.push(isAbsolute(decoded) || isWindowsDrivePath(decoded) ? decoded : resolve(directory, decoded))
      }
    } catch {
      // 非法转义按原始路径处理
    }
  }
  const candidate = candidates.find((item) => existsSync(item)) ?? candidates[0]!
  if (!existsSync(candidate)) return { kind: "omitted", reason: "图片文件不存在" }
  if (!isInside(directory, candidate)) return { kind: "omitted", reason: "图片不在会话工作区内" }

  let stats
  try {
    stats = statSync(candidate)
  } catch (error) {
    return { kind: "omitted", reason: `读取图片失败：${errorMessage(error)}` }
  }
  if (!stats.isFile()) return { kind: "omitted", reason: "目标不是文件" }
  if (!isLocalImageExtension(candidate)) return { kind: "omitted", reason: "不支持的图片格式" }
  if (stats.size <= 0) return { kind: "omitted", reason: "图片文件为空" }
  if (stats.size > maxBytes) {
    const limit = maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / 1024 / 1024)}MB` : `${maxBytes} 字节`
    return { kind: "omitted", reason: `图片超过 ${limit} 上限` }
  }
  return { kind: "ok", path: realOrResolve(candidate) }
}

/**
 * 卡片本地图片准备器：扫描正文里的图片引用，把工作区内合法图片上传为 image_key 内嵌，
 * 其余引用保留占位符并返回缺失清单。缓存按“真实路径 + 大小 + mtime”失效。
 */
export class CardImageStore {
  private readonly options: CardImageStoreOptions
  private readonly cache = new Map<string, string>()
  private readonly inflight = new Map<string, Promise<string>>()
  private readonly maxBytes: number
  private readonly maxImages: number
  private readonly maxCacheEntries: number

  constructor(options: CardImageStoreOptions) {
    this.options = options
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    this.maxImages = options.maxImages ?? DEFAULT_MAX_IMAGES
    this.maxCacheEntries = options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES
  }

  clear(): void {
    this.cache.clear()
  }

  get cacheSize(): number {
    return this.cache.size
  }

  private cacheKey(path: string): string {
    const stats = statSync(path)
    return `${realOrResolve(path)}|${stats.size}|${stats.mtimeMs}`
  }

  private remember(key: string, imageKey: string): void {
    this.cache.delete(key)
    this.cache.set(key, imageKey)
    while (this.cache.size > this.maxCacheEntries) {
      const oldest = this.cache.keys().next().value
      if (oldest === undefined) break
      this.cache.delete(oldest)
    }
  }

  private async upload(cacheKey: string, path: string): Promise<string> {
    const cached = this.cache.get(cacheKey)
    if (cached) {
      this.remember(cacheKey, cached)
      return cached
    }
    const pending = this.inflight.get(cacheKey)
    if (pending) return pending
    const task = (async () => {
      const key = await this.options.uploadImage(path)
      if (typeof key !== "string" || !isFeishuImageKey(key)) {
        throw new Error("上传接口没有返回合法的 image_key")
      }
      this.remember(cacheKey, key)
      return key
    })()
    this.inflight.set(cacheKey, task)
    try {
      return await task
    } finally {
      this.inflight.delete(cacheKey)
    }
  }

  private async resolveTarget(target: string, directory: string | undefined): Promise<Resolution> {
    const resolved = resolveLocalImage(target, directory, this.maxBytes)
    if (resolved.kind === "omitted") return resolved
    try {
      const cacheKey = this.cacheKey(resolved.path)
      const key = await this.upload(cacheKey, resolved.path)
      return { kind: "key", key }
    } catch (error) {
      return { kind: "omitted", reason: `上传图片失败：${errorMessage(error)}` }
    }
  }

  async prepare(markdown: string, directory: string | undefined): Promise<PreparedCardImages> {
    const images = scanMarkdownImages(markdown)
    if (images.length === 0) return { markdown, omitted: [], embedded: 0 }

    const resolutions = new Map<string, Resolution>()
    const omitted: OmittedImage[] = []
    const seenOmitted = new Set<string>()
    let embedded = 0

    for (const image of images) {
      if (image.key) continue
      const target = image.target.trim()
      let resolution = resolutions.get(target)
      if (!resolution) {
        const checked = resolveLocalImage(target, directory, this.maxBytes)
        if (checked.kind === "omitted") {
          resolution = checked
        } else if (embedded >= this.maxImages) {
          resolution = { kind: "omitted", reason: `超过单条消息最多内嵌 ${this.maxImages} 张图片的限制` }
        } else {
          resolution = await this.resolveTarget(target, directory)
          if (resolution.kind === "key") embedded += 1
        }
        resolutions.set(target, resolution)
      }
      if (resolution.kind === "omitted") {
        const identity = `${target}\u0000${resolution.reason}`
        if (!seenOmitted.has(identity)) {
          seenOmitted.add(identity)
          omitted.push({ path: image.target, alt: image.alt || undefined, reason: resolution.reason })
        }
      }
    }

    const replacements = new Map<number, string>()
    for (const image of images) {
      if (image.key) continue
      const resolution = resolutions.get(image.target.trim())
      if (resolution?.kind === "key") {
        const alt = normalizeAlt(image.alt)
        replacements.set(image.start, `![${alt}](${resolution.key})`)
      } else {
        replacements.set(image.start, imagePlaceholder(image))
      }
    }
    const text = replaceMarkdownImages(markdown, images, (image: MarkdownImage) => replacements.get(image.start))
    return { markdown: text, omitted, embedded }
  }
}

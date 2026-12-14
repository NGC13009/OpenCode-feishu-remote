import { existsSync, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"

export interface DirectoryEntry {
  name: string
  path: string
}

export interface DirectoryListing {
  directory: string
  parent?: string
  entries: DirectoryEntry[]
  total: number
  truncated: boolean
}

/** 把用户输入的路径解析为绝对目录；相对路径按 base 解析。 */
export function resolveDirectory(input: string, base: string): string {
  const value = input.trim()
  if (!value) throw new Error("路径不能为空")
  const expanded = value === "~"
    ? homedir()
    : value.startsWith("~/") || value.startsWith("~\\")
      ? resolve(homedir(), value.slice(2))
      : value
  const absolute = isAbsolute(expanded) ? resolve(expanded) : resolve(base, expanded)
  if (!existsSync(absolute) || !statSync(absolute).isDirectory()) {
    throw new Error(`目录不存在：${value}`)
  }
  return absolute
}

function isDirectory(path: string, dirent: { isDirectory(): boolean; isSymbolicLink(): boolean }): boolean {
  if (dirent.isDirectory()) return true
  if (!dirent.isSymbolicLink()) return false
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** 列出目录下可供切换的子目录，忽略隐藏目录与非目录项。 */
export function listDirectories(directory: string, limit = 40): DirectoryListing {
  const absolute = resolve(directory)
  if (!existsSync(absolute) || !statSync(absolute).isDirectory()) {
    throw new Error(`目录不存在：${directory}`)
  }
  const all = readdirSync(absolute, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith("."))
    .filter((entry) => isDirectory(join(absolute, entry.name), entry))
    .map((entry) => ({ name: entry.name, path: join(absolute, entry.name) }))
    .sort((left, right) => left.name.localeCompare(right.name))
  const parent = dirname(absolute)
  return {
    directory: absolute,
    parent: parent === absolute ? undefined : parent,
    entries: all.slice(0, Math.max(1, limit)),
    total: all.length,
    truncated: all.length > Math.max(1, limit),
  }
}

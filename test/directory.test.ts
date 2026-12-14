import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { listDirectories, resolveDirectory } from "../src/directory"

const root = resolve(".temp", `directory-test-${crypto.randomUUID()}`)

mkdirSync(join(root, "beta"), { recursive: true })
mkdirSync(join(root, "alpha"), { recursive: true })
mkdirSync(join(root, ".hidden"), { recursive: true })
writeFileSync(join(root, "README.md"), "test")

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

describe("目录浏览", () => {
  test("只列出非隐藏子目录并按名称排序", () => {
    const listing = listDirectories(root)
    expect(listing.directory).toBe(root)
    expect(listing.entries.map((entry) => entry.name)).toEqual(["alpha", "beta"])
    expect(listing.total).toBe(2)
    expect(listing.truncated).toBe(false)
  })

  test("给出上级目录", () => {
    expect(listDirectories(root).parent).toBe(dirname(root))
  })

  test("超过上限时截断并保留总数", () => {
    const listing = listDirectories(root, 1)
    expect(listing.entries).toHaveLength(1)
    expect(listing.total).toBe(2)
    expect(listing.truncated).toBe(true)
  })

  test("相对路径按基准目录解析，绝对路径直接使用", () => {
    expect(resolveDirectory("alpha", root)).toBe(join(root, "alpha"))
    expect(resolveDirectory(join(root, "beta"), root)).toBe(join(root, "beta"))
  })

  test("不存在的目录抛出错误", () => {
    expect(() => resolveDirectory("missing", root)).toThrow("目录不存在")
    expect(() => listDirectories(join(root, "missing"))).toThrow("目录不存在")
  })
})

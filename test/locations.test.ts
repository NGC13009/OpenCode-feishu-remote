import { describe, expect, test } from "bun:test"
import { join, resolve } from "node:path"
import { LocationRouter } from "../src/locations"

const root = resolve(".temp", "locations-test")
const ctxA = { location: { directory: join(root, "a") } }
const ctxB = { location: { directory: join(root, "b") } }

describe("LocationRouter", () => {
  test("按精确目录登记与解析", () => {
    const router = new LocationRouter<typeof ctxA>()
    router.register(ctxA)
    router.register(ctxB)

    expect(router.size()).toBe(2)
    expect(router.get(ctxA.location.directory)).toBe(ctxA)
    expect(router.get(join(root, "b", "..", "b"))).toBe(ctxB)
  })

  test("目录尾部分隔符不影响解析，Windows 下大小写不敏感", () => {
    const router = new LocationRouter<typeof ctxA>()
    router.register(ctxA)

    const upper = ctxA.location.directory.toUpperCase()
    if (process.platform === "win32") expect(router.get(upper)).toBe(ctxA)
    else expect(router.get(upper)).toBeUndefined()
    expect(router.get(`${ctxA.location.directory}${process.platform === "win32" ? "\\" : "/"}`)).toBe(ctxA)
  })

  test("会话目录在已加载项目之下时回落到最近祖先", () => {
    const router = new LocationRouter<typeof ctxA>()
    const nested = { location: { directory: join(root, "a", "packages", "web") } }
    router.register(nested)
    router.register(ctxA)

    expect(router.get(join(root, "a", "packages", "web", "src"))).toBe(nested)
    expect(router.get(join(root, "a", "other"))).toBe(ctxA)
  })

  test("相似前缀的兄弟目录不会被误判为祖先", () => {
    const router = new LocationRouter<typeof ctxA>()
    router.register(ctxA)

    expect(router.get(join(root, "ab"))).toBeUndefined()
    expect(router.get(join(root, "a-other"))).toBeUndefined()
  })

  test("注销只移除同一对象，旧 ctx 不会删掉新注册", () => {
    const router = new LocationRouter<typeof ctxA>()
    const next = { location: { directory: ctxA.location.directory } }
    router.register(ctxA)
    router.register(next)

    expect(router.get(ctxA.location.directory)).toBe(next)
    expect(router.unregister(ctxA)).toBe(false)
    expect(router.get(ctxA.location.directory)).toBe(next)
    expect(router.unregister(next)).toBe(true)
    expect(router.get(ctxA.location.directory)).toBeUndefined()
  })

  test("主 ctx 保持最早登记的存活实例", () => {
    const router = new LocationRouter<typeof ctxA>()
    router.register(ctxA)
    router.register(ctxB)

    expect(router.primary()).toBe(ctxA)
    router.unregister(ctxA)
    expect(router.primary()).toBe(ctxB)
    expect(router.directories()).toEqual([ctxB.location.directory])
    expect(router.all()).toEqual([ctxB])
  })

  test("没有目录的 ctx 不参与路由", () => {
    const router = new LocationRouter<{ location?: { directory?: string } }>()
    router.register({})
    expect(router.size()).toBe(0)
    expect(router.primary()).toBeUndefined()
  })
})

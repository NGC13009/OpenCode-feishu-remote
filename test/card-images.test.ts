import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { CardImageStore } from "../src/card-images"

const root = resolve(".temp", `card-images-test-${crypto.randomUUID()}`)
const workspace = join(root, "workspace")
const outside = join(root, "outside")

beforeAll(() => {
  mkdirSync(workspace, { recursive: true })
  mkdirSync(outside, { recursive: true })
  process.env.OPENCODE_FEISHU_REMOTE_LOG = join(root, "test.log")
  writeFileSync(join(workspace, "初音未来.png"), Buffer.from("fake-png"))
  writeFileSync(join(workspace, "space image.png"), Buffer.from("fake-png"))
  writeFileSync(join(workspace, "notes.txt"), Buffer.from("text"))
  writeFileSync(join(workspace, "empty.png"), Buffer.alloc(0))
  writeFileSync(join(outside, "secret.png"), Buffer.from("secret"))
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  delete process.env.OPENCODE_FEISHU_REMOTE_LOG
})

function makeStore(overrides: Partial<ConstructorParameters<typeof CardImageStore>[0]> = {}) {
  const uploaded: string[] = []
  const store = new CardImageStore({
    uploadImage: async (path) => {
      uploaded.push(path)
      return `img_v3_uploaded_${uploaded.length}`
    },
    ...overrides,
  })
  return { store, uploaded }
}

describe("卡片本地图片准备", () => {
  test("工作区内相对路径图片上传并替换为真实 image_key", async () => {
    const { store, uploaded } = makeStore()
    const result = await store.prepare("看看图片：\n\n![初音未来](./初音未来.png)", workspace)
    expect(uploaded).toEqual([join(workspace, "初音未来.png")])
    expect(result.embedded).toBe(1)
    expect(result.omitted).toEqual([])
    expect(result.markdown).toContain("![初音未来](img_v3_uploaded_1)")
    expect(result.markdown).not.toContain("./初音未来.png")
  })

  test("工作区内绝对路径与带空格路径都可上传", async () => {
    const { store, uploaded } = makeStore()
    const result = await store.prepare(
      `![绝对](${join(workspace, "初音未来.png")})\n![空格](<./space image.png>)`,
      workspace,
    )
    expect(uploaded).toHaveLength(2)
    expect(result.embedded).toBe(2)
    expect(result.omitted).toEqual([])
    expect(result.markdown).toContain("img_v3_uploaded_1")
    expect(result.markdown).toContain("[空格](img_v3_uploaded_2)")
  })

  test("已存在的 image_key 不重复上传", async () => {
    const { store, uploaded } = makeStore()
    const input = "![合法](img_v3_already_here)"
    const result = await store.prepare(input, workspace)
    expect(uploaded).toHaveLength(0)
    expect(result.markdown).toBe(input)
  })

  test("缓存命中不重复上传，文件变化后重新上传", async () => {
    const { store, uploaded } = makeStore()
    const input = "![图](./初音未来.png)"
    const first = await store.prepare(input, workspace)
    const second = await store.prepare(input, workspace)
    expect(uploaded).toHaveLength(1)
    expect(second.markdown).toBe(first.markdown)
    expect(store.cacheSize).toBe(1)

    const file = join(workspace, "初音未来.png")
    writeFileSync(file, Buffer.from("changed-png-content"))
    const time = new Date(Date.now() + 5000)
    utimesSync(file, time, time)
    const third = await store.prepare(input, workspace)
    expect(uploaded).toHaveLength(2)
    expect(third.markdown).toContain("img_v3_uploaded_2")
  })

  test("同一图片重复引用只上传一次，并都替换", async () => {
    const { store, uploaded } = makeStore()
    const result = await store.prepare("![一](./初音未来.png) 和 ![二](./初音未来.png)", workspace)
    expect(uploaded).toHaveLength(1)
    expect(result.markdown.match(/img_v3_uploaded_1/g)).toHaveLength(2)
    expect(result.embedded).toBe(1)
  })

  test("工作区外、不存在、非图片、空文件与超限文件均降级为占位符并进入缺失清单", async () => {
    const { store, uploaded } = makeStore({ maxBytes: 10 })
    const input = [
      `![外]( ${join(outside, "secret.png")} )`,
      "![缺失](./missing.png)",
      "![文本](./notes.txt)",
      "![空](./empty.png)",
      "![太大](./初音未来.png)",
    ].join("\n")
    const result = await store.prepare(input, workspace)
    expect(uploaded).toHaveLength(0)
    expect(result.embedded).toBe(0)
    expect(result.omitted.map((item) => item.path).sort()).toEqual(
      [join(outside, "secret.png"), "./missing.png", "./notes.txt", "./empty.png", "./初音未来.png"].sort(),
    )
    expect(result.omitted.find((item) => item.path.includes("secret.png"))?.reason).toContain("工作区")
    expect(result.omitted.find((item) => item.path.includes("missing.png"))?.reason).toContain("不存在")
    expect(result.omitted.find((item) => item.path.includes("notes.txt"))?.reason).toContain("格式")
    expect(result.omitted.find((item) => item.path.includes("empty.png"))?.reason).toContain("为空")
    expect(result.omitted.find((item) => item.path.includes("初音未来.png"))?.reason).toContain("上限")
    expect(result.markdown).not.toMatch(/!\[[^\]]*\]\((?!img_v3_)/)
  })

  test("公网 URL 不下载不上传，直接进入缺失清单", async () => {
    const { store, uploaded } = makeStore()
    const result = await store.prepare("![外链](https://example.com/a.png)", workspace)
    expect(uploaded).toHaveLength(0)
    expect(result.omitted).toHaveLength(1)
    expect(result.omitted[0]?.reason).toContain("远程")
    expect(result.markdown).not.toContain("![")
  })

  test("上传接口失败时回落占位符并带出错误原因", async () => {
    const { store } = makeStore({
      uploadImage: async () => {
        throw new Error("上传失败：权限不足")
      },
    })
    const result = await store.prepare("![图](./初音未来.png)", workspace)
    expect(result.embedded).toBe(0)
    expect(result.omitted[0]?.reason).toContain("权限不足")
    expect(result.markdown).toContain("🖼️")
  })

  test("上传返回非法 key 视为失败", async () => {
    const { store } = makeStore({ uploadImage: async () => "not-a-key" })
    const result = await store.prepare("![图](./初音未来.png)", workspace)
    expect(result.embedded).toBe(0)
    expect(result.omitted[0]?.reason).toContain("image_key")
  })

  test("百分号编码路径在原始路径不存在时尝试解码", async () => {
    const { store, uploaded } = makeStore()
    const result = await store.prepare("![空格](./space%20image.png)", workspace)
    expect(uploaded).toEqual([join(workspace, "space image.png")])
    expect(result.omitted).toEqual([])
    expect(result.markdown).toContain("img_v3_uploaded_1")
  })

  test("超过单条消息图片上限的图片降级并列入缺失清单", async () => {
    writeFileSync(join(workspace, "a.png"), Buffer.from("a"))
    writeFileSync(join(workspace, "b.png"), Buffer.from("b"))
    const { store, uploaded } = makeStore({ maxImages: 1 })
    const result = await store.prepare("![a](./a.png)\n![b](./b.png)", workspace)
    expect(uploaded).toHaveLength(1)
    expect(result.embedded).toBe(1)
    expect(result.omitted).toHaveLength(1)
    expect(result.omitted[0]?.reason).toContain("最多内嵌")
  })

  test("并发准备同一图片只上传一次", async () => {
    const uploaded: string[] = []
    let release: () => void = () => {}
    const store = new CardImageStore({
      uploadImage: async (path) => {
        uploaded.push(path)
        await new Promise<void>((resolve) => {
          release = resolve
        })
        return "img_v3_concurrent"
      },
    })
    const first = store.prepare("![图](./初音未来.png)", workspace)
    const second = store.prepare("![图](./初音未来.png)", workspace)
    await new Promise((resolve) => setTimeout(resolve, 0))
    release()
    const results = await Promise.all([first, second])
    expect(uploaded).toHaveLength(1)
    expect(results[0]!.markdown).toContain("img_v3_concurrent")
    expect(results[1]!.markdown).toContain("img_v3_concurrent")
  })

  test("缺少会话目录时全部本地图片进入缺失清单但正文保留", async () => {
    const { store, uploaded } = makeStore()
    const result = await store.prepare("正文\n\n![图](./初音未来.png)", undefined)
    expect(uploaded).toHaveLength(0)
    expect(result.markdown).toContain("正文")
    expect(result.omitted[0]?.reason).toContain("目录")
  })
})

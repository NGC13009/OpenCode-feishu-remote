import { describe, expect, test } from "bun:test"
import { PickerStore } from "../src/picker"

describe("目录选择器状态", () => {
  test("开始时记录候选目录与卡片，仍未产生任何工作区", () => {
    const store = new PickerStore()
    const state = store.begin({ messageID: "om_1", stage: "browse", directory: "E:/repo" })

    expect(state.messageID).toBe("om_1")
    expect(state.stage).toBe("browse")
    expect(state.directory).toBe("E:/repo")
    expect(store.get()).toBe(state)
  })

  test("只接受当前卡片发起的操作，旧卡片点击不生效", () => {
    const store = new PickerStore()
    store.begin({ messageID: "om_1", stage: "browse", directory: "E:/repo" })

    expect(store.accept("om_old")).toBeUndefined()
    expect(store.accept("")).toBeUndefined()
    expect(store.accept("om_1")?.directory).toBe("E:/repo")
  })

  test("卡片补丁失败降级为新消息后可跟随新卡片", () => {
    const store = new PickerStore()
    store.begin({ messageID: "om_1", stage: "browse", directory: "E:/repo" })

    store.move("om_2")

    expect(store.accept("om_1")).toBeUndefined()
    expect(store.accept("om_2")?.directory).toBe("E:/repo")
  })

  test("浏览与确认切换只更新阶段与路径", () => {
    const store = new PickerStore()
    store.begin({ messageID: "om_1", stage: "browse", directory: "E:/repo" })

    store.update({ stage: "confirm", directory: "E:/repo/src" })

    expect(store.get()).toMatchObject({ stage: "confirm", directory: "E:/repo/src", messageID: "om_1" })
  })

  test("操作会顺延超时时间，超时后才被清理", () => {
    const start = 1_000_000
    const store = new PickerStore()
    store.begin({ messageID: "om_1", stage: "browse", directory: "E:/repo" }, start)

    expect(store.expire(start + 9 * 60_000)).toBeUndefined()
    store.update({}, start + 9 * 60_000)
    expect(store.expire(start + 15 * 60_000)).toBeUndefined()
    expect(store.expire(start + 19 * 60_000)?.directory).toBe("E:/repo")
    expect(store.get()).toBeUndefined()
  })

  test("清理后不再接受旧卡片操作", () => {
    const store = new PickerStore()
    store.begin({ messageID: "om_1", stage: "confirm", directory: "E:/repo" })

    store.clear()

    expect(store.get()).toBeUndefined()
    expect(store.accept("om_1")).toBeUndefined()
  })
})

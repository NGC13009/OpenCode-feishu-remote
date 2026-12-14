import { describe, expect, test } from "bun:test"
import { Sender } from "../src/feishu/sender"

describe("飞书请求串行器", () => {
  test("任务按提交顺序串行执行，后一个等待前一个完成", async () => {
    const sender = new Sender(0)
    const order: string[] = []
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let started = () => {}
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve
    })

    const first = sender.enqueue(async () => {
      order.push("first:start")
      started()
      await gate
      order.push("first:end")
      return 1
    })
    const second = sender.enqueue(async () => {
      order.push("second:start")
      return 2
    })

    await firstStarted
    expect(order).toEqual(["first:start"])

    release()
    expect(await first).toBe(1)
    expect(await second).toBe(2)
    expect(order).toEqual(["first:start", "first:end", "second:start"])
  })

  test("单个任务失败只拒绝自己，后续任务继续执行", async () => {
    const sender = new Sender(0)
    const failing = sender.enqueue(async () => {
      throw new Error("boom")
    })
    const following = sender.enqueue(async () => "ok")

    await expect(failing).rejects.toThrow("boom")
    expect(await following).toBe("ok")
  })

  test("不同 lane 互不阻塞", async () => {
    const sender = new Sender(0)
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    const blocked = sender.enqueue(async () => {
      await gate
      return "a"
    }, "ses_a")
    const other = await sender.enqueue(async () => "b", "ses_b")

    expect(other).toBe("b")
    release()
    expect(await blocked).toBe("a")
  })

  test("可重试错误按退避重试，成功后返回结果", async () => {
    const sender = new Sender(0, 3, 1)
    let attempts = 0
    const value = await sender.enqueue(async () => {
      attempts += 1
      if (attempts < 3) throw new Error("request timeout")
      return "ok"
    })

    expect(value).toBe("ok")
    expect(attempts).toBe(3)
  })

  test("不可重试错误只执行一次", async () => {
    const sender = new Sender(0, 3, 1)
    let attempts = 0
    await expect(sender.enqueue(async () => {
      attempts += 1
      throw new Error("invalid parameter")
    })).rejects.toThrow("invalid parameter")

    expect(attempts).toBe(1)
  })

  test("相邻任务之间保持最小间隔", async () => {
    const interval = 30
    const sender = new Sender(interval)
    const startedAt = performance.now()

    await sender.enqueue(async () => undefined)
    await sender.enqueue(async () => undefined)

    const elapsed = performance.now() - startedAt
    expect(elapsed).toBeGreaterThanOrEqual(interval - 10)
  })
})

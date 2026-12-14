import { describe, expect, test } from "bun:test"
import { formatSystemMemory, readSystemMemory } from "../src/system"

describe("系统内存", () => {
  test("读取到的内存总量为正，已用不超过总量", () => {
    const memory = readSystemMemory()
    expect(memory.total).toBeGreaterThan(0)
    expect(memory.used).toBeGreaterThan(0)
    expect(memory.used).toBeLessThanOrEqual(memory.total)
  })

  test("按 GiB 保留两位小数展示已用/总量", () => {
    const GiB = 1024 ** 3
    expect(formatSystemMemory({ used: 6.4 * GiB, total: 16 * GiB })).toBe("6.40/16.00 GiB")
  })
})

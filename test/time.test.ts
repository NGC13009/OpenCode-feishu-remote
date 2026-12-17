import { describe, expect, test } from "bun:test"
import { gateFromResponse, resolveListeningGate, toEpochMs } from "../src/feishu/time"

describe("飞书时间归一", () => {
  test("秒、毫秒与微秒时间戳统一换算为毫秒", () => {
    expect(toEpochMs("1700000000")).toBe(1_700_000_000_000)
    expect(toEpochMs("1700000000000")).toBe(1_700_000_000_000)
    expect(toEpochMs("1700000000000000")).toBe(1_700_000_000_000)
    expect(toEpochMs(1_700_000_000_000)).toBe(1_700_000_000_000)
  })

  test("空值、非法值与非正数视为无效时间", () => {
    expect(toEpochMs(undefined)).toBeUndefined()
    expect(toEpochMs("")).toBeUndefined()
    expect(toEpochMs("not-a-time")).toBeUndefined()
    expect(toEpochMs("0")).toBeUndefined()
  })
})

describe("飞书服务器时间门限", () => {
  test("由 Date 响应头取下界，不晚于真实开启时刻", () => {
    const serverDate = 1_700_000_000_000
    const enabledAt = 1_700_000_000_500
    const receivedAt = 1_700_000_000_900
    const since = gateFromResponse({
      dateHeader: new Date(serverDate).toUTCString(),
      enabledAt,
      receivedAt,
    })
    expect(since).toBe(1_700_000_000_000 - 400)
  })

  test("Date 响应头缺失或非法时无法得出服务器门限", () => {
    expect(gateFromResponse({ dateHeader: null, enabledAt: 1000, receivedAt: 1100 })).toBeUndefined()
    expect(gateFromResponse({ dateHeader: "nope", enabledAt: 1000, receivedAt: 1100 })).toBeUndefined()
  })

  test("成功同步时返回校准后的门限，并请求不被缓存的飞书地址", async () => {
    const serverDate = new Date(1_700_000_000_000)
    const requested: { url: string; init?: RequestInit }[] = []
    const times = [1_700_000_001_000, 1_700_000_001_200]
    const result = await resolveListeningGate("https://open.feishu.cn/", {
      fetchImpl: (async (url: string, init?: RequestInit) => {
        requested.push({ url, init })
        return new Response("", { headers: { date: serverDate.toUTCString() } })
      }) as unknown as typeof fetch,
      now: () => times.shift()!,
    })

    expect(result).toEqual({ since: serverDate.getTime() - 200, calibrated: true })
    expect(requested[0]?.url).toBe("https://open.feishu.cn/open-apis/bot/v3/info?_=1700000001000")
    expect(requested[0]?.init?.method).toBe("GET")
  })

  test("请求失败时回退本机开启时刻并标记未校准", async () => {
    const result = await resolveListeningGate("https://open.feishu.cn", {
      fetchImpl: (async () => {
        throw new Error("network down")
      }) as unknown as typeof fetch,
      now: () => 1_700_000_001_000,
    })

    expect(result).toEqual({ since: 1_700_000_001_000, calibrated: false })
  })

  test("响应缺少 Date 头时回退本机开启时刻并标记未校准", async () => {
    const result = await resolveListeningGate("https://open.feishu.cn", {
      fetchImpl: (async () => new Response("")) as unknown as typeof fetch,
      now: () => 1_700_000_001_000,
    })

    expect(result).toEqual({ since: 1_700_000_001_000, calibrated: false })
  })
})

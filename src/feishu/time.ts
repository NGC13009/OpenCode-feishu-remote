/** 一次飞书侧时间同步的结果；`since` 为本次监听开始时刻在飞书时间轴上的毫秒值。 */
export interface ListeningGate {
  since: number
  calibrated: boolean
}

export type ListeningGateSync = (baseUrl: string) => Promise<ListeningGate>

const TIME_SYNC_PATH = "/open-apis/bot/v3/info"
const TIME_SYNC_TIMEOUT_MS = 3000

/** 飞书不同字段的时间戳可能是秒、毫秒或微秒，统一归一为毫秒。 */
export function toEpochMs(raw: unknown): number | undefined {
  if (typeof raw !== "string" && typeof raw !== "number") return undefined
  const text = typeof raw === "string" ? raw.trim() : raw
  if (text === "") return undefined
  const value = Number(text)
  if (!Number.isFinite(value) || value <= 0) return undefined
  if (value < 1e11) return Math.round(value * 1000)
  if (value < 1e14) return Math.round(value)
  if (value < 1e16) return Math.round(value / 1000)
  return Math.round(value / 1_000_000)
}

/**
 * 用 HTTP `Date` 头推算监听开始时刻的飞书时间下界。
 * `Date` 只有秒级精度（实际值为向下取整），这里再扣除请求可能消耗的时间，
 * 结果一定不晚于真实开时刻，避免把开启后才发出的消息误判为旧消息。
 */
export function gateFromResponse(input: {
  dateHeader: string | null
  enabledAt: number
  receivedAt: number
}): number | undefined {
  if (!input.dateHeader) return undefined
  const serverDate = Date.parse(input.dateHeader)
  if (!Number.isFinite(serverDate)) return undefined
  return input.enabledAt + (serverDate - input.receivedAt)
}

/**
 * 监听开始前获取一次飞书服务器时间。请求走不会被缓存的 API 路径；
 * 失败或缺少有效 `Date` 头时回退到本机开启时间，由调用方记录告警。
 */
export async function resolveListeningGate(
  baseUrl: string,
  options: { fetchImpl?: typeof fetch; now?: () => number } = {},
): Promise<ListeningGate> {
  const now = options.now ?? Date.now
  const fetchImpl = options.fetchImpl ?? fetch
  const enabledAt = now()
  const url = `${baseUrl.replace(/\/+$/, "")}${TIME_SYNC_PATH}?_=${enabledAt}`
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { "cache-control": "no-cache" },
      signal: AbortSignal.timeout(TIME_SYNC_TIMEOUT_MS),
    })
    const receivedAt = now()
    void response.body?.cancel().catch(() => undefined)
    const since = gateFromResponse({
      dateHeader: response.headers.get("date"),
      enabledAt,
      receivedAt,
    })
    if (since !== undefined) return { since, calibrated: true }
  } catch {
    // 失败回退本机时间
  }
  return { since: enabledAt, calibrated: false }
}

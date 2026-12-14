type Task<T> = () => Promise<T>

interface QueueItem {
  task: Task<unknown>
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
  retry: boolean
}

interface Lane {
  queue: QueueItem[]
  working: boolean
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 飞书限流、网络抖动与服务端 5xx 可重试；参数与权限错误重试也不会成功。 */
export function isRetryableSendError(error: unknown): boolean {
  const record = error as { status?: unknown; statusCode?: unknown; code?: unknown; message?: unknown } | undefined
  const status = Number(record?.status ?? record?.statusCode ?? record?.code)
  if (status === 429 || (Number.isFinite(status) && status >= 500)) return true
  const message = String(record?.message ?? error ?? "")
  if (/code\s*(429|500|502|503|504)\b/.test(message)) return true
  return /rate limit|too many requests|timeout|timed out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|network/i.test(message)
}

const MAX_LANE_QUEUE = 200

/**
 * 飞书 API 发送器：按 lane 串行（同一会话互不阻塞），全局按最小间隔限速。
 * 可重试错误按指数退避重试，调用方用 uuid 保证重试不产生重复消息。
 */
export class Sender {
  private readonly minInterval: number
  private readonly maxAttempts: number
  private readonly backoffMs: number
  private readonly lanes = new Map<string, Lane>()
  /** 全局下一个可发送时间；所有 lane 共享，避免并发一起打满频率限制。 */
  private nextSlot = 0

  constructor(minInterval = 220, maxAttempts = 3, backoffMs = 500) {
    this.minInterval = minInterval
    this.maxAttempts = Math.max(1, maxAttempts)
    this.backoffMs = Math.max(0, backoffMs)
  }

  enqueue<T>(task: Task<T>, lane = "default", options: { retry?: boolean } = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const entry = this.lanes.get(lane) ?? { queue: [], working: false }
      this.lanes.set(lane, entry)
      if (entry.queue.length >= MAX_LANE_QUEUE) {
        reject(new Error("飞书发送队列已满，请稍后重试"))
        return
      }
      entry.queue.push({
        task: task as Task<unknown>,
        resolve: resolve as (value: unknown) => void,
        reject,
        retry: options.retry ?? true,
      })
      void this.pump(lane, entry)
    })
  }

  private async pump(lane: string, entry: Lane): Promise<void> {
    if (entry.working) return
    entry.working = true
    try {
      while (entry.queue.length > 0) {
        const item = entry.queue.shift()
        if (!item) break
        await this.acquireSlot()
        try {
          item.resolve(await this.run(item))
        } catch (error) {
          item.reject(error)
        }
      }
    } finally {
      entry.working = false
      if (entry.queue.length === 0 && this.lanes.get(lane) === entry) this.lanes.delete(lane)
    }
  }

  /** 全局令牌：每个任务占用一个最小间隔槽位，lane 之间不会同时突发。 */
  private async acquireSlot(): Promise<void> {
    const now = Date.now()
    const slot = Math.max(now, this.nextSlot)
    this.nextSlot = slot + this.minInterval
    const wait = slot - now
    if (wait > 0) await sleep(wait)
  }

  private async run(item: QueueItem): Promise<unknown> {
    let attempt = 1
    while (true) {
      try {
        return await item.task()
      } catch (error) {
        if (!item.retry || attempt >= this.maxAttempts || !isRetryableSendError(error)) throw error
        await sleep(this.backoffMs * 2 ** (attempt - 1))
        attempt += 1
      }
    }
  }
}

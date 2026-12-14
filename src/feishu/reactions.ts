export interface ReactionApi {
  /** 添加表情，返回 reaction_id；不需要或无法添加时返回 undefined。 */
  add(messageID: string, emoji: string): Promise<string | undefined>
  remove(messageID: string, reactionID: string): Promise<void>
}

interface ReactionEntry {
  reactionID: string
  /** 交给会话执行后记录归属，等本轮执行结束再移除。 */
  sessionID?: string
}

/**
 * 跟踪“处理中”表情的生命周期：
 * 收到消息时加上，指令类消息处理完立即移除；投递到会话的消息保持到该方法会话本轮执行结束。
 */
export class Reactions {
  private readonly items = new Map<string, ReactionEntry>()

  constructor(private readonly api: ReactionApi) {}

  async begin(messageID: string, emoji: string): Promise<void> {
    if (!messageID || this.items.has(messageID)) return
    const reactionID = await this.api.add(messageID, emoji)
    if (reactionID) this.items.set(messageID, { reactionID })
  }

  hold(messageID: string, sessionID: string): void {
    const entry = this.items.get(messageID)
    if (entry) entry.sessionID = sessionID
  }

  async end(messageID: string): Promise<void> {
    const entry = this.items.get(messageID)
    if (!entry) return
    this.items.delete(messageID)
    await this.api.remove(messageID, entry.reactionID)
  }

  /** 移除某个会话上所有仍在处理中的表情。 */
  async release(sessionID: string): Promise<void> {
    for (const [messageID, entry] of [...this.items]) {
      if (entry.sessionID === sessionID) await this.end(messageID)
    }
  }

  async clear(): Promise<void> {
    for (const messageID of [...this.items.keys()]) await this.end(messageID)
  }
}

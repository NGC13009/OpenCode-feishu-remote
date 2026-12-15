import { normalizeCardMarkdown, splitCardMarkdown } from "./cards/card-markdown"

/** 一轮对话的摘要：用户输入与 AI 的可见文本输出（不含思考与工具调用）。 */
export interface HistoryTurn {
  user: string
  assistant: string[]
}

/**
 * 把会话上下文压成按轮次排列的摘要。
 * `session.context()` 返回的是消息列表，一个助手回复可能被拆成多条消息，这里按用户消息归并到同一轮。
 */
export function collectHistory(messages: readonly unknown[]): HistoryTurn[] {
  const turns: HistoryTurn[] = []
  let current: HistoryTurn | undefined

  const openTurn = (user = ""): HistoryTurn => {
    current = { user, assistant: [] }
    turns.push(current)
    return current
  }

  for (const raw of messages) {
    if (typeof raw !== "object" || raw === null) continue
    const message = raw as Record<string, any>
    if (message.type === "user") {
      openTurn(typeof message.text === "string" ? message.text.trim() : "")
      continue
    }
    if (message.type !== "assistant") continue
    const content = Array.isArray(message.content) ? message.content : []
    const text = content
      .filter((part: any) => part?.type === "text" && typeof part.text === "string")
      .map((part: any) => String(part.text).trim())
      .filter((part: string) => part.length > 0)
      .join("\n\n")
    if (!text) continue
    const turn = current ?? openTurn()
    turn.assistant.push(text)
  }

  return turns
}

function renderTurn(turn: HistoryTurn, index: number): string {
  const user = turn.user.trim().length > 0 ? turn.user.trim() : "（无文本输入）"
  const answer = turn.assistant.join("\n\n").trim()
  return [
    `**第 ${index + 1} 轮**`,
    `**👤 用户**\n\n${user}`,
    `**🤖 AI**\n\n${answer.length > 0 ? answer : "（本轮没有文本输出）"}`,
  ].join("\n\n")
}

/** 同一页内相邻轮次之间的分隔线。 */
const TURN_SEPARATOR = "\n\n---\n\n"

/**
 * 按页宽把轮次摘要装箱；单轮超过一页时在页内切开，并在续页标注轮次。
 * 同页相邻轮次之间插入分隔线，轮次跨页时不补。返回的字符串只包含正文，页码由卡片构造器补充。
 */
export function paginateHistory(turns: readonly HistoryTurn[], pageSize: number): string[] {
  const limit = Math.max(100, Math.floor(pageSize))
  const pages: string[] = []
  let current = ""

  const flush = () => {
    if (current.trim().length > 0) pages.push(current)
    current = ""
  }
  const append = (block: string) => {
    if (current.length === 0) {
      current = block
      return
    }
    if (current.length + TURN_SEPARATOR.length + block.length <= limit) {
      current = `${current}${TURN_SEPARATOR}${block}`
      return
    }
    flush()
    current = block
  }

  turns.forEach((turn, index) => {
    const block = normalizeCardMarkdown(renderTurn(turn, index))
    if (block.length <= limit) {
      append(block)
      return
    }
    flush()
    const chunks = splitCardMarkdown(block, limit)
    chunks.forEach((chunk, chunkIndex) => {
      pages.push(chunkIndex === 0 ? chunk : `*（第 ${index + 1} 轮 · 续）*\n\n${chunk}`)
    })
  })
  flush()
  return pages.length > 0 ? pages : [""]
}

/**
 * 卡片发送失败的文本降级：从 Card 2.0 JSON 中尽量提取可读正文，
 * 让用户至少收到正文、标题与提示，而不是一条都收不到。
 */
export function cardToMarkdown(card: Record<string, unknown>): string {
  const blocks: string[] = []

  const push = (value: unknown): void => {
    if (typeof value !== "string") return
    const text = value.trim()
    if (text && !blocks.includes(text)) blocks.push(text)
  }

  const header = card.header as { title?: { content?: unknown } } | undefined
  if (typeof header?.title?.content === "string") push(`**${header.title.content.trim()}**`)

  const collect = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) collect(item)
      return
    }
    if (typeof value !== "object" || value === null) return
    const record = value as Record<string, unknown>
    const tag = record.tag
    if (tag === "markdown" && typeof record.content === "string") {
      push(record.content)
      return
    }
    if (tag === "div" && typeof record.text === "object" && record.text !== null) {
      const text = record.text as Record<string, unknown>
      if (typeof text.content === "string") push(text.content)
      return
    }
    if (tag === "button") {
      const text = record.text as Record<string, unknown> | undefined
      if (typeof text?.content === "string") push(`[${text.content.trim()}]`)
      return
    }
    if (tag === "collapsible_panel") {
      const panelHeader = record.header as { title?: { content?: unknown } } | undefined
      if (typeof panelHeader?.title?.content === "string") push(`**${panelHeader.title.content.trim()}**`)
      collect(record.elements)
      return
    }
    for (const key of Object.keys(record)) {
      if (key === "behaviors" || key === "text") continue
      collect(record[key])
    }
  }

  const body = card.body as { elements?: unknown } | undefined
  collect(body?.elements)
  return blocks.join("\n\n")
}

import { createReadStream, mkdirSync, statSync } from "node:fs"
import { basename, dirname, extname } from "node:path"
import * as Lark from "@larksuiteoapi/node-sdk"
import type { PluginOptions } from "../options"
import { errorMessage, logInfo, logWarn } from "../log"
import { sanitizeCard, sanitizeMarkdownImages } from "../cards/markdown-images"
import { toEpochMs } from "./time"

/** 消息携带的资源；富文本消息里的图片与文件也按同样方式收集。 */
export interface IncomingAttachment {
  kind: "image" | "file"
  key: string
  name?: string
}

export interface IncomingMessage {
  messageID: string
  chatID: string
  chatType: string
  messageType: string
  text: string
  attachments: IncomingAttachment[]
  senderOpenID?: string
  senderUserID?: string
  senderUnionID?: string
  createTime?: number
}

export interface IncomingCardAction {
  messageID: string
  chatID: string
  operatorOpenID?: string
  operatorUserID?: string
  tag?: string
  name?: string
  option?: string
  value: Record<string, unknown>
  createTime?: number
}

export interface CardActionResult {
  toast?: { type: "success" | "error" | "info"; content: string }
  card?: Record<string, unknown>
}

export interface FeishuCallbacks {
  onMessage(message: IncomingMessage): void | Promise<void>
  onCardAction(action: IncomingCardAction): CardActionResult | Promise<CardActionResult>
  onState(state: "connecting" | "on" | "error", error?: string): void
  onChat(chatID: string): void
  /** 长连接回调处理失败时的统一错误出口（由 Hub 决定是否投递到飞书）。 */
  onError?(scene: string, error: unknown): void
}

const LOGGER_LEVEL: Record<PluginOptions["logLevel"], Lark.LoggerLevel> = {
  error: Lark.LoggerLevel.error,
  warn: Lark.LoggerLevel.warn,
  info: Lark.LoggerLevel.info,
  debug: Lark.LoggerLevel.debug,
  trace: Lark.LoggerLevel.trace,
}

/** 统一提取飞书业务错误中的 code/msg/ext，避免丢失具体原因。 */
function apiError(action: string, response: any): Error {
  const code = response?.code ?? "unknown"
  const msg = response?.msg ?? response?.message ?? "未知错误"
  const ext = typeof response?.ext === "string" && response.ext.trim().length > 0 ? `；${response.ext.trim()}` : ""
  return new Error(`${action}（code ${code}）：${msg}${ext}`)
}

function parseContent(raw: string | undefined): Record<string, any> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, any>) : {}
  } catch {
    return {}
  }
}

/**
 * 富文本消息拍平成纯文本，并在附件原来的位置留下 `[图片]` / `[附件]` 标记。
 * 正文与附件在同一次遍历中产出，标记顺序与附件顺序天然一致。
 */
function parsePost(content: Record<string, any>): { text: string; attachments: IncomingAttachment[] } {
  const lines: string[] = []
  const attachments: IncomingAttachment[] = []
  const title = typeof content.title === "string" ? content.title.trim() : ""
  if (title) lines.push(title)
  const blocks = content.content
  if (!Array.isArray(blocks)) return { text: lines.join("\n"), attachments }
  for (const block of blocks) {
    if (!Array.isArray(block)) continue
    const parts: string[] = []
    for (const item of block) {
      if (typeof item !== "object" || item === null) continue
      if (typeof item.text === "string") {
        parts.push(item.text)
        continue
      }
      if (typeof item.href === "string") {
        parts.push(item.href)
        continue
      }
      const fileKey = typeof item.file_key === "string" ? item.file_key : ""
      const imageKey = typeof item.image_key === "string" ? item.image_key : ""
      // media 同时带封面 image_key，资源本身是 file_key，不能把封面当成图片附件。
      if (fileKey && (item.tag === "media" || item.tag === "file")) {
        attachments.push({
          kind: "file",
          key: fileKey,
          name: typeof item.file_name === "string" ? item.file_name : undefined,
        })
        parts.push("[附件]")
      } else if (imageKey) {
        attachments.push({ kind: "image", key: imageKey })
        parts.push("[图片]")
      }
    }
    if (parts.length > 0) lines.push(parts.join(""))
  }
  return { text: lines.join("\n"), attachments }
}

function topLevelAttachments(messageType: string, content: Record<string, any>): IncomingAttachment[] {
  if (messageType === "image" && typeof content.image_key === "string") {
    return [{ kind: "image", key: content.image_key, name: content.file_name }]
  }
  if (messageType === "file" && typeof content.file_key === "string") {
    return [{
      kind: "file",
      key: content.file_key,
      name: typeof content.file_name === "string" ? content.file_name : undefined,
    }]
  }
  return []
}

function dedupeAttachments(input: IncomingAttachment[]): IncomingAttachment[] {
  const seen = new Set<string>()
  return input.filter((item) => {
    if (!item.key || seen.has(item.key)) return false
    seen.add(item.key)
    return true
  })
}

/** 把飞书事件负载映射为插件内部消息；缺少消息或会话标识时忽略。 */
export function toIncomingMessage(data: any): IncomingMessage | undefined {
  const message = data?.message
  if (!message?.message_id || !message?.chat_id) return undefined
  const content = parseContent(message.content)
  const messageType: string = message.message_type ?? "unknown"
  const post = messageType === "post" ? parsePost(content) : undefined
  const text = messageType === "text"
    ? String(content.text ?? "")
    : post?.text ?? ""

  const attachments = post ? post.attachments : topLevelAttachments(messageType, content)

  return {
    messageID: message.message_id,
    chatID: message.chat_id,
    chatType: message.chat_type ?? "p2p",
    messageType,
    text,
    attachments: dedupeAttachments(attachments),
    senderOpenID: data?.sender?.sender_id?.open_id,
    senderUserID: data?.sender?.sender_id?.user_id,
    senderUnionID: data?.sender?.sender_id?.union_id,
    createTime: toEpochMs(message.create_time),
  }
}

/** 把卡片回调负载映射为内部动作；事件头的 create_time 经 SDK 合并后位于顶层。 */
export function toIncomingCardAction(data: any): IncomingCardAction {
  const context = data?.context ?? {}
  const operator = data?.operator ?? {}
  const action = data?.action ?? {}
  const value = typeof action.value === "object" && action.value !== null ? (action.value as Record<string, unknown>) : {}
  return {
    messageID: context.open_message_id ?? "",
    chatID: context.open_chat_id ?? "",
    operatorOpenID: operator.open_id,
    operatorUserID: operator.user_id,
    tag: action.tag,
    name: action.name,
    option: action.option,
    value,
    createTime: toEpochMs(data?.create_time),
  }
}

export class FeishuClient {
  private readonly options: PluginOptions
  private readonly callbacks: FeishuCallbacks
  private readonly client: Lark.Client
  private ws?: Lark.WSClient
  private running = false
  private starting?: Promise<void>
  /** 每次 stop 递增，使尚未完成的启动流程失效。 */
  private generation = 0

  chatID?: string

  constructor(options: PluginOptions, callbacks: FeishuCallbacks) {
    this.options = options
    this.callbacks = callbacks
    this.client = new Lark.Client({
      appId: options.appId,
      appSecret: options.appSecret,
      loggerLevel: LOGGER_LEVEL[options.logLevel],
    })
  }

  get active(): boolean {
    return this.running
  }

  /**
   * 建立一次新的监听会话；`prepare` 在真正连上之前执行且只执行一次。
   * 重复调用共享同一个启动过程，避免重复连接和重复刷新入站门限。
   */
  async start(prepare?: () => void | Promise<void>): Promise<void> {
    if (this.running) return
    if (this.starting) return this.starting
    const generation = this.generation
    const opening = this.open(prepare, generation)
    this.starting = opening
    try {
      await opening
    } finally {
      if (this.starting === opening) this.starting = undefined
    }
  }

  private async open(prepare: (() => void | Promise<void>) | undefined, generation: number): Promise<void> {
    this.callbacks.onState("connecting")
    await prepare?.()
    if (generation !== this.generation) return

    const dispatcher = new Lark.EventDispatcher({}).register({
      "im.message.receive_v1": async (data: any) => {
        const message = toIncomingMessage(data)
        if (!message) return
        void Promise.resolve(this.callbacks.onMessage(message)).catch((error) => {
          logWarn("处理飞书消息失败", errorMessage(error))
          this.callbacks.onError?.("处理飞书消息失败", error)
        })
      },
      "card.action.trigger": async (data: any) => {
        const payload = toIncomingCardAction(data)
        try {
          return await this.callbacks.onCardAction(payload)
        } catch (error) {
          logWarn("处理卡片回调失败", errorMessage(error))
          this.callbacks.onError?.("处理卡片回调失败", error)
          return { toast: { type: "error", content: "操作失败" } }
        }
      },
    } as any)

    this.ws = new Lark.WSClient({
      appId: this.options.appId,
      appSecret: this.options.appSecret,
      loggerLevel: LOGGER_LEVEL[this.options.logLevel],
      onReady: () => {
        if (generation !== this.generation) return
        this.running = true
        this.callbacks.onState("on")
        logInfo("飞书长连接已就绪")
      },
      onReconnecting: () => {
        if (generation !== this.generation) return
        this.callbacks.onState("connecting")
      },
      onReconnected: () => {
        if (generation !== this.generation) return
        this.running = true
        this.callbacks.onState("on")
        logInfo("飞书长连接已恢复")
      },
      onError: (error: Error) => {
        if (generation !== this.generation) return
        this.running = false
        this.callbacks.onState("error", error.message)
        logWarn("飞书长连接失败", error.message)
      },
    })

    await this.ws.start({ eventDispatcher: dispatcher })
    if (generation !== this.generation) {
      this.ws?.close({ force: true })
      this.ws = undefined
      return
    }
    this.running = true
  }

  stop(): void {
    this.generation += 1
    this.running = false
    this.starting = undefined
    try {
      this.ws?.close({ force: true })
    } catch (error) {
      logWarn("关闭飞书长连接时出错", errorMessage(error))
    }
    this.ws = undefined
  }

  private async send(input: {
    msgType: string
    content: Record<string, unknown>
    uuid?: string
  }): Promise<string> {
    const useChat = this.chatID
    const receiveIDType = useChat ? "chat_id" : this.options.receiverType
    const receiveID = useChat ?? this.options.receiverId
    const data: Record<string, unknown> = {
      receive_id: receiveID,
      msg_type: input.msgType,
      content: JSON.stringify(input.content),
    }
    if (input.uuid) data.uuid = input.uuid.slice(0, 50)

    const response = await this.client.im.v1.message.create({
      params: { receive_id_type: receiveIDType as any },
      data: data as any,
    })
    if (response.code !== 0) {
      throw apiError("发送飞书消息失败", response)
    }
    const chatID = response.data?.chat_id
    if (chatID && chatID !== this.chatID) {
      this.chatID = chatID
      this.callbacks.onChat(chatID)
    }
    return response.data?.message_id ?? ""
  }

  async sendCard(card: Record<string, unknown>, uuid?: string): Promise<string> {
    return this.send({ msgType: "interactive", content: sanitizeCard(card), uuid })
  }

  async patchCard(messageID: string, card: Record<string, unknown>): Promise<void> {
    const response = await this.client.im.v1.message.patch({
      path: { message_id: messageID },
      data: { content: JSON.stringify(sanitizeCard(card)) } as any,
    })
    if (response.code !== 0) {
      throw apiError("更新飞书卡片失败", response)
    }
  }

  /** 给指定消息添加表情回复，返回可用于删除的 reaction_id。 */
  async addReaction(messageID: string, emoji: string): Promise<string | undefined> {
    const response = await this.client.im.v1.messageReaction.create({
      path: { message_id: messageID },
      data: { reaction_type: { emoji_type: emoji } },
    })
    if (response.code !== 0) {
      throw apiError("添加飞书表情失败", response)
    }
    return response.data?.reaction_id
  }

  /** 删除机器人自己添加的表情回复。 */
  async removeReaction(messageID: string, reactionID: string): Promise<void> {
    const response = await this.client.im.v1.messageReaction.delete({
      path: { message_id: messageID, reaction_id: reactionID },
    })
    if (response.code !== 0) {
      throw apiError("移除飞书表情失败", response)
    }
  }

  async sendText(text: string, uuid?: string): Promise<string> {
    return this.send({ msgType: "text", content: { text }, uuid })
  }

  /** 富文本（post）消息：普通消息气泡，但支持 Markdown，可渲染行内代码与代码块。 */
  async sendMarkdown(markdown: string, uuid?: string): Promise<string> {
    return this.send({
      msgType: "post",
      content: { zh_cn: { content: [[{ tag: "md", text: sanitizeMarkdownImages(markdown).text }]] } },
      uuid,
    })
  }

  /** 只上传图片并返回 image_key，供卡片内嵌图片复用。 */
  async uploadImage(path: string): Promise<string> {
    const image = await this.client.im.v1.image.create({
      data: { image_type: "message", image: createReadStream(path) } as any,
    })
    if (!image?.image_key) {
      throw new Error("上传飞书图片失败：没有返回 image_key")
    }
    return image.image_key
  }

  async sendImage(path: string): Promise<string> {
    const imageKey = await this.uploadImage(path)
    return this.send({ msgType: "image", content: { image_key: imageKey } })
  }

  async sendFile(path: string, name?: string): Promise<string> {
    const file = await this.client.im.v1.file.create({
      data: {
        file_type: "stream",
        file_name: name ?? basename(path),
        file: createReadStream(path),
      } as any,
    })
    if (!file?.file_key) {
      throw new Error("上传飞书文件失败：没有返回 file_key")
    }
    return this.send({ msgType: "file", content: { file_key: file.file_key } })
  }

  async downloadResource(input: {
    messageID: string
    fileKey: string
    type: "image" | "file"
    destination: string
  }): Promise<void> {
    mkdirSync(dirname(input.destination), { recursive: true })
    const response = await this.client.im.v1.messageResource.get({
      path: { message_id: input.messageID, file_key: input.fileKey },
      params: { type: input.type },
    })
    await response.writeFile(input.destination)
  }

  /** 用邮箱解析本应用的 open_id；失败时返回 undefined，由调用方决定是否回退。 */
  async resolveOpenIdByEmail(email: string): Promise<string | undefined> {
    const response = await this.client.contact.v3.user.batchGetId({
      data: { emails: [email] },
      params: { user_id_type: "open_id" },
    })
    if (response.code !== 0) {
      throw apiError("解析 open_id 失败", response)
    }
    return response.data?.user_list?.find((item) => item.user_id)?.user_id
  }
}

export function isImagePath(path: string): boolean {
  return [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"].includes(extname(path).toLowerCase())
}

export function fileSize(path: string): number {
  return statSync(path).size
}

/** 目录选择器所处的阶段：浏览目录 → 确认工作区。 */
export type PickerStage = "browse" | "confirm"

export interface WorkspacePicker {
  /** 承载当前选择流程的卡片消息 ID；首次发送成功前为空字符串。 */
  messageID: string
  stage: PickerStage
  /** 候选目录：浏览阶段是当前浏览的目录，确认阶段是即将打开的工作区。 */
  directory: string
  createdAt: number
  /** 无操作超时时间；每次浏览、确认都会顺延。 */
  expiresAt: number
}

const PICKER_TTL_MS = 10 * 60_000

/**
 * 目录选择器的唯一状态源。
 *
 * 浏览、上级目录与确认都只改这里，不对 OpenCode 产生任何副作用；只有用户
 * 在确认阶段再次确认后才切换工作区、新建或打开会话。
 */
export class PickerStore {
  private state?: WorkspacePicker

  begin(input: { messageID?: string; stage: PickerStage; directory: string; ttlMs?: number }, now = Date.now()): WorkspacePicker {
    this.state = {
      messageID: input.messageID ?? "",
      stage: input.stage,
      directory: input.directory,
      createdAt: now,
      expiresAt: now + (input.ttlMs ?? PICKER_TTL_MS),
    }
    return this.state
  }

  get(): WorkspacePicker | undefined {
    return this.state
  }

  /** 只接受当前卡片发起的操作：旧卡片的按钮不会影响进行中的选择。 */
  accept(messageID: string): WorkspacePicker | undefined {
    if (!this.state || !messageID || this.state.messageID !== messageID) return undefined
    this.touch()
    return this.state
  }

  /** 卡片补丁失败降级为新消息时，同步新的 messageID。 */
  move(messageID: string): void {
    if (this.state) this.state.messageID = messageID
  }

  update(patch: { stage?: PickerStage; directory?: string }, now = Date.now()): WorkspacePicker | undefined {
    if (!this.state) return undefined
    this.state = { ...this.state, ...patch, expiresAt: now + PICKER_TTL_MS }
    return this.state
  }

  /** 取出并清理已超时的选择器；返回被清理的状态供调用方提示用户。 */
  expire(now = Date.now()): WorkspacePicker | undefined {
    if (!this.state || this.state.expiresAt > now) return undefined
    const expired = this.state
    this.state = undefined
    return expired
  }

  clear(): void {
    this.state = undefined
  }

  private touch(now = Date.now()): void {
    if (this.state) this.state.expiresAt = now + PICKER_TTL_MS
  }
}

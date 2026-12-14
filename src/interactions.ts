/** 待处理交互的类别：权限请求、结构化提问、等待下一条消息的文本输入。 */
export type InteractionKind = "permission" | "form" | "input"

export interface Interaction {
  kind: InteractionKind
  /** 权限为 requestID，提问为 formID，输入模式固定为 `input`。 */
  id: string
  sessionID: string
  directory?: string
  messageID?: string
  /** 输入模式对应的表单与字段。 */
  formID?: string
  key?: string
  createdAt: number
  /** 输入模式的到期时间；权限与提问由服务端决定生命周期。 */
  expiresAt?: number
}

interface TrackInput {
  id: string
  sessionID: string
  directory?: string
  messageID?: string
  createdAt?: number
}

/**
 * 按会话登记待处理交互，作为“当前是否允许新输入”的唯一判定入口。
 * 权限按 requestID、提问按 formID 索引；输入模式每个会话最多一个。
 */
export class InteractionStore {
  private readonly permissions = new Map<string, Interaction>()
  private readonly forms = new Map<string, Interaction>()
  private readonly inputs = new Map<string, Interaction>()

  trackPermission(input: TrackInput): Interaction {
    const entry: Interaction = { kind: "permission", createdAt: Date.now(), ...input }
    const previous = this.permissions.get(input.id)
    if (previous?.messageID && entry.messageID === undefined) entry.messageID = previous.messageID
    this.permissions.set(input.id, entry)
    return entry
  }

  trackForm(input: TrackInput): Interaction {
    const entry: Interaction = { kind: "form", createdAt: Date.now(), ...input }
    const previous = this.forms.get(input.id)
    if (previous?.messageID && entry.messageID === undefined) entry.messageID = previous.messageID
    this.forms.set(input.id, entry)
    return entry
  }

  /** 进入输入模式；同一会话只保留一个，并刷新超时时间。 */
  setInput(input: { sessionID: string; formID: string; key: string; directory?: string; ttlMs: number }): Interaction {
    const entry: Interaction = {
      kind: "input",
      id: "input",
      sessionID: input.sessionID,
      formID: input.formID,
      key: input.key,
      directory: input.directory,
      createdAt: Date.now(),
      expiresAt: Date.now() + input.ttlMs,
    }
    this.inputs.set(input.sessionID, entry)
    return entry
  }

  permission(requestID: string): Interaction | undefined {
    return this.permissions.get(requestID)
  }

  form(formID: string): Interaction | undefined {
    return this.forms.get(formID)
  }

  input(sessionID: string): Interaction | undefined {
    return this.inputs.get(sessionID)
  }

  /** 权限与表单会阻塞该会话的新普通输入；输入模式不阻塞，因为它本身就是输入通道。 */
  pending(sessionID: string): Interaction[] {
    return [...this.permissions.values(), ...this.forms.values()].filter((entry) => entry.sessionID === sessionID)
  }

  hasPending(sessionID: string): boolean {
    return this.pending(sessionID).length > 0
  }

  removePermission(requestID: string): Interaction | undefined {
    const entry = this.permissions.get(requestID)
    this.permissions.delete(requestID)
    return entry
  }

  removeForm(formID: string): Interaction | undefined {
    const entry = this.forms.get(formID)
    this.forms.delete(formID)
    return entry
  }

  clearInput(sessionID: string): Interaction | undefined {
    const entry = this.inputs.get(sessionID)
    this.inputs.delete(sessionID)
    return entry
  }

  setPermissionMessage(requestID: string, messageID: string): void {
    const entry = this.permissions.get(requestID)
    if (entry) entry.messageID = messageID
  }

  setFormMessage(formID: string, messageID: string): void {
    const entry = this.forms.get(formID)
    if (entry) entry.messageID = messageID
  }

  /** 会话结束、删除或归档时清理该会话的全部待处理交互。 */
  removeSession(sessionID: string): Interaction[] {
    const removed: Interaction[] = []
    for (const [requestID, entry] of this.permissions) {
      if (entry.sessionID !== sessionID) continue
      removed.push(entry)
      this.permissions.delete(requestID)
    }
    for (const [formID, entry] of this.forms) {
      if (entry.sessionID !== sessionID) continue
      removed.push(entry)
      this.forms.delete(formID)
    }
    const input = this.inputs.get(sessionID)
    if (input) {
      removed.push(input)
      this.inputs.delete(sessionID)
    }
    return removed
  }

  /** 只保留指定会话的待处理交互；切换为“仅焦点推送”时用它清掉其它会话的状态。 */
  removeOtherSessions(sessionID: string | undefined): Interaction[] {
    const removed: Interaction[] = []
    for (const [requestID, entry] of this.permissions) {
      if (entry.sessionID === sessionID) continue
      removed.push(entry)
      this.permissions.delete(requestID)
    }
    for (const [formID, entry] of this.forms) {
      if (entry.sessionID === sessionID) continue
      removed.push(entry)
      this.forms.delete(formID)
    }
    for (const [id, entry] of this.inputs) {
      if (entry.sessionID === sessionID) continue
      removed.push(entry)
      this.inputs.delete(id)
    }
    return removed
  }

  /** 取出并清理已超时的输入模式；权限与提问不设插件侧超时。 */
  expireInputs(now = Date.now()): Interaction[] {
    const expired: Interaction[] = []
    for (const [sessionID, entry] of this.inputs) {
      if (entry.expiresAt !== undefined && entry.expiresAt <= now) {
        expired.push(entry)
        this.inputs.delete(sessionID)
      }
    }
    return expired
  }

  clear(): void {
    this.permissions.clear()
    this.forms.clear()
    this.inputs.clear()
  }
}

/** 会话级指令在有待处理权限/提问时必须被阻止；只读指令放行。 */
export function isSessionCommand(name: string, arg: string): boolean {
  switch (name) {
    case "status":
    case "help":
    case "commands":
    case "sessions":
    case "session":
    case "card":
    case "push":
    case "history":
      return false
    case "workspace":
      return arg.trim().length > 0
    case "agent":
    case "model":
      return arg.trim().length > 0
    default:
      return true
  }
}

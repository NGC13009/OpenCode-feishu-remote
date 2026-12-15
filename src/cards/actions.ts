import { oneLine } from "../bridge/format"
import { button, type CardElement } from "./schema"

/** 卡片按钮回调的动作标识。 */
export const ACTION = {
  permission: "perm",
  formToggle: "ft",
  formAnswer: "fa",
  formInput: "fi",
  formSubmit: "fs",
  focus: "focus",
  newSession: "new",
  workspace: "ws",
  workspaceAdd: "wsa",
  workspaceCurrent: "wsc",
  dirNavigate: "dn",
  dirChoose: "dc",
  dirBack: "db",
  dirCancel: "dx",
  dirOpenNew: "don",
  dirOpenSession: "dos",
  recoverWorkspace: "rw",
  recoverWorkspaces: "rl",
  recoverSessions: "rs",
  sessionPage: "sp",
  model: "model",
  modelPage: "mp",
  agent: "agent",
  help: "help",
  cancel: "cancel",
  resendImages: "ri",
} as const

/** 目录选择器自己的动作；选择期间只放行这些回调，避免指令落到未知目标。 */
const PICKER_ACTIONS = new Set<string>([
  ACTION.dirNavigate,
  ACTION.dirChoose,
  ACTION.dirBack,
  ACTION.dirCancel,
  ACTION.dirOpenNew,
  ACTION.dirOpenSession,
])

export function isPickerAction(action: string): boolean {
  return PICKER_ACTIONS.has(action)
}

/**
 * 会改变焦点、工作区或新建会话的动作。
 * 待处理权限/提问期间必须与文本路径一样被阻止，避免焦点被悄悄换走。
 * 恢复卡片的按钮不在此列：它们是失败后的唯一出口，必须始终可用。
 */
const TARGET_CHANGE_ACTIONS = new Set<string>([
  ACTION.focus,
  ACTION.newSession,
])

export function isTargetChangeAction(action: string, value: Record<string, unknown> = {}): boolean {
  if (TARGET_CHANGE_ACTIONS.has(action)) return true
  // 工作区卡片只有带路径才会打开确认卡片；不带路径只是列出工作区，属于只读。
  return action === ACTION.workspace && typeof value.dir === "string" && value.dir.length > 0
}

/** 失败恢复卡片的动作：任何门禁下都必须放行，否则失败后没有出路。 */
const RECOVERY_ACTIONS = new Set<string>([
  ACTION.recoverWorkspace,
  ACTION.recoverWorkspaces,
  ACTION.recoverSessions,
])

export function isRecoveryAction(action: string): boolean {
  return RECOVERY_ACTIONS.has(action)
}

/** 非焦点会话卡片上的切换按钮；标签直接写明目标会话标题。 */
export function focusButton(sessionID: string, sessionTitle: string): CardElement {
  return button(`切换到会话：${oneLine(sessionTitle, 40)}`, { a: ACTION.focus, sid: sessionID })
}

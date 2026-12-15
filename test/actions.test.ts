import { describe, expect, test } from "bun:test"
import { handleCardAction } from "../src/bridge/actions"
import { ACTION } from "../src/cards/actions"
import type { IncomingCardAction } from "../src/feishu/client"
import type { Hub } from "../src/hub"

interface Calls {
  permissions: { sessionID: string; requestID: string; decision: string }[]
  selections: { formID: string; key: string; value: string }[]
  refreshed: string[]
  answers: { formID: string; key: string; value: unknown }[]
  pending: { formID: string; key: string }[]
  focus: string[]
  refreshedSessions: string[]
  reloadedSessions: string[]
  created: number
  statuses: number
  workspacesSent: number
  workspacesSet: string[]
  workspacesAdded: string[]
  navigated: { messageID: string; directory: string }[]
  chosen: string[]
  backed: string[]
  cancelled: string[]
  openedNew: string[]
  openedSessions: { messageID: string; sessionID: string }[]
  confirmOpened: { directory: string; messageID?: string }[]
  failures: { reason: string; detail?: string }[]
  browsed: number
  sessionsSent: number
  pages: { messageID: string; direction: string }[]
  modelPages: { messageID: string; direction: string }[]
  modelSwitches: { providerID: string; modelID: string; messageID?: string }[]
  agents: string[]
  helps: number
  texts: string[]
  resendRequests: { sessionID: string; paths: string[]; messageID?: string }[]
}

function fakeHub() {
  const calls: Calls = {
    permissions: [],
    selections: [],
    refreshed: [],
    answers: [],
    pending: [],
    focus: [],
    refreshedSessions: [],
    reloadedSessions: [],
    created: 0,
    statuses: 0,
    workspacesSent: 0,
    workspacesSet: [],
    workspacesAdded: [],
    navigated: [],
    chosen: [],
    backed: [],
    cancelled: [],
    openedNew: [],
    openedSessions: [],
    confirmOpened: [],
    failures: [],
    browsed: 0,
    sessionsSent: 0,
    pages: [],
    modelPages: [],
    modelSwitches: [],
    agents: [],
    helps: 0,
    texts: [],
    resendRequests: [],
  }

  const hub: Record<string, any> = {
    sendText: async (text: string) => {
      calls.texts.push(text)
      return true
    },
    reportTargetFailure: async (input: { reason: string; detail?: string }) => {
      calls.failures.push(input)
    },
    openDirectoryBrowser: async () => {
      calls.browsed += 1
    },
    sendSessions: async () => {
      calls.sessionsSent += 1
    },
    permissionSession: (requestID: string) =>
      requestID === "req_1" || requestID === "req_fail" ? "ses_1" : undefined,
    rememberPermissionCard: (_requestID: string, _messageID: string) => {},
    replyPermission: async (input: { sessionID: string; requestID: string; decision: string }) => {
      calls.permissions.push(input)
      if (input.requestID === "req_fail") throw new Error("权限已失效")
    },
    setSelection: (formID: string, key: string, value: string) => {
      calls.selections.push({ formID, key, value })
    },
    refreshFormCard: async (formID: string) => {
      calls.refreshed.push(formID)
    },
    answerField: async (formID: string, key: string, value: unknown) => {
      calls.answers.push({ formID, key, value })
    },
    setPendingInput: (formID: string, key: string) => {
      calls.pending.push({ formID, key })
    },
    inputModeNotice: (formID: string) =>
      formID === "form_1" ? "请在 10 分钟内发送你的答案，超时会自动退出输入模式。" : undefined,
    submitForm: async () => ({ ok: true, missing: [] as string[] }),
    setFocus: async (sessionID: string) => {
      calls.focus.push(sessionID)
    },
    refreshSessionsCard: async (messageID: string) => {
      calls.refreshedSessions.push(messageID)
      return true
    },
    reloadSessionsCard: async (messageID: string) => {
      calls.reloadedSessions.push(messageID)
      return true
    },
    sendStatus: async () => {
      calls.statuses += 1
    },
    createSession: async () => {
      calls.created += 1
      return "ses_new"
    },
    sendWorkspaces: async () => {
      calls.workspacesSent += 1
    },
    setWorkspace: async (directory: string) => {
      calls.workspacesSet.push(directory)
    },
    addWorkspace: async (directory: string) => {
      calls.workspacesAdded.push(directory)
    },
    openWorkspaceConfirm: async (directory: string, _command?: unknown, messageID?: string) => {
      calls.confirmOpened.push({ directory, messageID })
    },
    pickerNavigate: async (messageID: string, directory: string) => {
      calls.navigated.push({ messageID, directory })
      return { ok: true }
    },
    pickerChoose: async (messageID: string) => {
      calls.chosen.push(messageID)
      return { ok: true }
    },
    pickerBack: async (messageID: string) => {
      calls.backed.push(messageID)
      return { ok: true }
    },
    pickerCancel: async (messageID: string) => {
      calls.cancelled.push(messageID)
      return { ok: true }
    },
    pickerOpenNew: async (messageID: string) => {
      calls.openedNew.push(messageID)
      return { ok: true, title: "新会话" }
    },
    pickerOpenSession: async (messageID: string, sessionID: string) => {
      calls.openedSessions.push({ messageID, sessionID })
      return { ok: true, title: "旧会话" }
    },
    turnSessionPage: async (messageID: string, direction: string) => {
      calls.pages.push({ messageID, direction })
      return { ok: true }
    },
    turnModelPage: async (messageID: string, direction: string) => {
      calls.modelPages.push({ messageID, direction })
      return { ok: true }
    },
    switchModelByKey: async (providerID: string, modelID: string, messageID?: string) => {
      calls.modelSwitches.push({ providerID, modelID, messageID })
    },
    switchAgent: async (agent: string) => {
      calls.agents.push(agent)
    },
    sendHelp: async () => {
      calls.helps += 1
    },
    cancelInteractions: async () => "已取消 1 个待处理交互。",
    requestResendImages: async (sessionID: string, paths: string[], messageID?: string) => {
      calls.resendRequests.push({ sessionID, paths, messageID })
      return { ok: true, message: "已请求 AI 将图片发送到飞书。", cardUpdated: true }
    },
  }

  return { hub: hub as unknown as Hub, raw: hub, calls }
}

function action(value: Record<string, unknown>, messageID = "om_1"): IncomingCardAction {
  return { messageID, chatID: "oc_1", value }
}

/** 目录选择动作在回调应答之后异步执行，测试里让出事件循环再断言。 */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe("卡片回调路由", () => {
  test("允许一次权限时带上会话与决定", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.permission, r: "req_1", d: "once" }))
    expect(result.toast).toEqual({ type: "success", content: "已允许一次" })
    await settle()
    expect(calls.permissions).toEqual([{ sessionID: "ses_1", requestID: "req_1", decision: "once" }])
  })

  test("非法权限决定被拒绝", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.permission, r: "req_1", d: "maybe" }))
    expect(calls.permissions).toHaveLength(0)
    expect(result.toast).toEqual({ type: "error", content: "未知操作" })
  })

  test("过期的权限请求提示已失效", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.permission, r: "req_old", d: "reject" }))
    expect(calls.permissions).toHaveLength(0)
    expect(result.toast).toEqual({ type: "info", content: "该请求已失效" })
  })

  test("权限回复失败时用文本告知，不阻塞回调应答", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.permission, r: "req_fail", d: "always" }))
    expect(result.toast).toEqual({ type: "success", content: "已始终允许" })
    await settle()
    expect(calls.texts).toEqual(["权限处理失败：权限已失效"])
  })

  test("多选按钮更新选择并刷新卡片", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.formToggle, f: "form_1", k: "region", v: "cn" }))
    expect(calls.selections).toEqual([{ formID: "form_1", key: "region", value: "cn" }])
    expect(calls.refreshed).toHaveLength(0)
    expect(result.toast).toEqual({ type: "success", content: "已更新选择" })
    await settle()
    expect(calls.refreshed).toEqual(["form_1"])
  })

  test("表单答案记录后只刷新卡片，不自动提交", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.formAnswer, f: "form_1", k: "region", v: "cn" }))
    expect(calls.answers).toEqual([{ formID: "form_1", key: "region", value: "cn" }])
    expect(result.toast).toEqual({ type: "success", content: "已记录" })
    await settle()
    expect(calls.refreshed).toEqual(["form_1"])
  })

  test("表单答案格式非法时拒绝", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.formAnswer, f: "form_1", k: "region", v: { nested: true } }))
    expect(calls.answers).toHaveLength(0)
    expect(result.toast).toEqual({ type: "error", content: "答案格式不正确" })
  })

  test("文本字段按钮进入等待输入状态并发送时限提示", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.formInput, f: "form_1", k: "region" }))
    expect(calls.pending).toEqual([{ formID: "form_1", key: "region" }])
    expect(result.toast?.content).toContain("下一条消息")
    // 提示消息必须等回调应答之后再发。
    expect(calls.texts).toHaveLength(0)
    await settle()
    expect(calls.texts).toEqual(["请在 10 分钟内发送你的答案，超时会自动退出输入模式。"])
  })

  test("表单已过期时不再发送输入时限提示", async () => {
    const { hub, calls } = fakeHub()
    await handleCardAction(hub, action({ a: ACTION.formInput, f: "form_old", k: "region" }))
    await settle()
    expect(calls.texts).toHaveLength(0)
  })

  test("提交表单缺少必填项时列出字段", async () => {
    const { hub, raw } = fakeHub()
    raw.submitForm = async () => ({ ok: false, missing: ["区域", "确认"] })
    const result = await handleCardAction(hub, action({ a: ACTION.formSubmit, f: "form_1" }))
    expect(result.toast).toEqual({ type: "error", content: "还需要回答：区域、确认" })
  })

  test("提交成功后返回已回答", async () => {
    const { hub } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.formSubmit, f: "form_1" }))
    expect(result.toast).toEqual({ type: "success", content: "已回答" })
  })

  test("切换焦点后刷新会话卡片", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.focus, sid: "ses_9" }, "om_list"))
    expect(calls.focus).toEqual(["ses_9"])
    expect(result.toast).toEqual({ type: "success", content: "已切换焦点会话" })
    // 列表卡片是 patch 更新的，必须等回调应答之后才能提交。
    expect(calls.refreshedSessions).toHaveLength(0)
    await settle()
    expect(calls.refreshedSessions).toEqual(["om_list"])
  })

  test("新建会话后重读会话卡片，清除旧的已选择状态", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.newSession }))
    expect(result.toast).toEqual({ type: "info", content: "正在新建会话…" })
    // 新建会话会换焦点，列表卡片必须等回调应答之后再原地刷新。
    expect(calls.created).toBe(0)
    expect(calls.reloadedSessions).toHaveLength(0)
    await settle()
    expect(calls.created).toBe(1)
    expect(calls.reloadedSessions).toEqual(["om_1"])
    expect(calls.statuses).toBe(0)
  })

  test("工作区按钮不带目录时列出工作区", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.workspace }))
    expect(calls.workspacesSent).toBe(1)
    expect(result.toast).toEqual({ type: "info", content: "已列出工作区" })
  })

  test("工作区按钮带目录时原地进入确认阶段", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.workspace, dir: "E:/repo" }, "om_ws"))
    expect(result.toast).toEqual({ type: "info", content: "正在读取该目录的历史…" })
    // 列表卡片要原地换成确认卡片，必须等回调应答之后才能 patch。
    expect(calls.confirmOpened).toHaveLength(0)
    await settle()
    expect(calls.confirmOpened).toEqual([{ directory: "E:/repo", messageID: "om_ws" }])
    expect(calls.workspacesSet).toHaveLength(0)
  })

  test("当前工作区的已选择按钮只提示状态", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.workspaceCurrent }))
    expect(result.toast).toEqual({ type: "info", content: "当前已在该工作区" })
    expect(calls.confirmOpened).toHaveLength(0)
    expect(calls.workspacesSent).toBe(0)
  })

  test("添加工作区缺少路径时报错", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.workspaceAdd }))
    expect(calls.workspacesAdded).toHaveLength(0)
    expect(result.toast).toEqual({ type: "error", content: "缺少路径" })
  })

  test("添加工作区成功后刷新列表", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.workspaceAdd, dir: "E:/repo" }))
    expect(calls.workspacesAdded).toEqual(["E:/repo"])
    expect(calls.workspacesSent).toBe(1)
    expect(result.toast).toEqual({ type: "success", content: "已添加工作区" })
  })

  test("浏览目录缺少卡片消息时报错", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.dirNavigate, dir: "E:/repo" }, ""))
    expect(calls.navigated).toHaveLength(0)
    expect(result.toast).toEqual({ type: "error", content: "缺少卡片消息" })
  })

  test("进入子目录后原地刷新卡片", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.dirNavigate, dir: "E:/repo/src" }))
    await settle()
    expect(calls.navigated).toEqual([{ messageID: "om_1", directory: "E:/repo/src" }])
    expect(result.toast).toEqual({ type: "info", content: "正在进入目录…" })
  })

  test("浏览阶段下一步进入确认，不产生新会话", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.dirChoose }))
    await settle()
    expect(calls.chosen).toEqual(["om_1"])
    expect(calls.openedNew).toHaveLength(0)
    expect(result.toast).toEqual({ type: "info", content: "正在读取该目录的历史…" })
  })

  test("确认阶段可以返回浏览或取消", async () => {
    const { hub, calls } = fakeHub()
    await handleCardAction(hub, action({ a: ACTION.dirBack }))
    await handleCardAction(hub, action({ a: ACTION.dirCancel }))
    await settle()
    expect(calls.backed).toEqual(["om_1"])
    expect(calls.cancelled).toEqual(["om_1"])
  })

  test("确认后新建会话，卡片更新在回调应答之后进行", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.dirOpenNew }))
    expect(result.toast).toEqual({ type: "info", content: "正在新建会话…" })
    await settle()
    expect(calls.openedNew).toEqual(["om_1"])
  })

  test("确认后可以打开已有会话", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.dirOpenSession, sid: "ses_7" }))
    expect(result.toast).toEqual({ type: "info", content: "正在打开会话…" })
    await settle()
    expect(calls.openedSessions).toEqual([{ messageID: "om_1", sessionID: "ses_7" }])
  })

  test("打开失败时走统一失败出口，不用错误 toast 阻塞应答", async () => {
    const { hub, raw, calls } = fakeHub()
    raw.pickerOpenNew = async () => ({ ok: false, message: "新建会话失败：目录不可写" })
    const result = await handleCardAction(hub, action({ a: ACTION.dirOpenNew }))
    await settle()
    expect(result.toast?.type).toBe("info")
    expect(calls.failures).toEqual([{ reason: "新建会话失败：目录不可写" }])
  })

  test("恢复卡片的按钮分别打开目录选择器、工作区列表与会话列表", async () => {
    const { hub, calls } = fakeHub()
    await handleCardAction(hub, action({ a: ACTION.recoverWorkspace }))
    await handleCardAction(hub, action({ a: ACTION.recoverWorkspaces }))
    await handleCardAction(hub, action({ a: ACTION.recoverSessions }))
    expect(calls.browsed).toBe(1)
    expect(calls.workspacesSent).toBe(1)
    expect(calls.sessionsSent).toBe(1)
  })

  test("打开已有会话缺少会话标识时报错", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.dirOpenSession }))
    expect(calls.openedSessions).toHaveLength(0)
    expect(result.toast).toEqual({ type: "error", content: "缺少会话" })
  })

  test("会话列表上一页与下一页使用不同方向", async () => {
    const { hub, calls } = fakeHub()
    const prev = await handleCardAction(hub, action({ a: ACTION.sessionPage, d: "prev" }))
    const next = await handleCardAction(hub, action({ a: ACTION.sessionPage, d: "next" }))
    expect(prev.toast).toEqual({ type: "info", content: "正在翻页…" })
    expect(next.toast).toEqual({ type: "info", content: "正在翻页…" })
    // 翻页要原地更新列表卡片，必须等回调应答之后才发起。
    expect(calls.pages).toHaveLength(0)
    await settle()
    expect(calls.pages).toEqual([
      { messageID: "om_1", direction: "prev" },
      { messageID: "om_1", direction: "next" },
    ])
  })

  test("翻页失败时用文本说明原因", async () => {
    const { hub, raw, calls } = fakeHub()
    raw.turnSessionPage = async () => ({ ok: false, message: "翻页信息已过期，请重新发送 /sessions" })
    await handleCardAction(hub, action({ a: ACTION.sessionPage, d: "next" }))
    await settle()
    expect(calls.texts).toEqual(["翻页信息已过期，请重新发送 /sessions"])
  })

  test("模型翻页在回调应答后 patch 原卡片", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.modelPage, d: "next" }))
    expect(result.toast).toEqual({ type: "info", content: "正在翻页…" })
    expect(calls.modelPages).toHaveLength(0)
    await settle()
    expect(calls.modelPages).toEqual([{ messageID: "om_1", direction: "next" }])
  })

  test("模型切换按钮使用精确的 provider/id，并带上卡片消息", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(
      hub,
      action({ a: ACTION.model, p: "openrouter", m: "anthropic/claude-sonnet-4" }),
    )
    expect(result.toast).toEqual({ type: "info", content: "正在切换模型…" })
    expect(calls.modelSwitches).toHaveLength(0)
    await settle()
    expect(calls.modelSwitches).toEqual([
      { providerID: "openrouter", modelID: "anthropic/claude-sonnet-4", messageID: "om_1" },
    ])
  })

  test("切换模型失败时用文本说明原因", async () => {
    const { hub, raw, calls } = fakeHub()
    raw.switchModelByKey = async () => {
      throw new Error("模型不可用")
    }
    const result = await handleCardAction(hub, action({ a: ACTION.model, p: "lbz", m: "gone" }))
    expect(result.toast).toEqual({ type: "info", content: "正在切换模型…" })
    await settle()
    expect(calls.texts).toEqual(["切换模型失败：模型不可用"])
  })

  test("模型按钮缺少 provider 或 id 时拒绝", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.model, p: "lbz" }))
    expect(result.toast).toEqual({ type: "error", content: "缺少模型" })
    expect(calls.modelSwitches).toHaveLength(0)
  })

  test("切换 agent 时缺少名称报错", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.agent }))
    expect(calls.agents).toHaveLength(0)
    expect(result.toast).toEqual({ type: "error", content: "缺少 agent" })
  })

  test("切换 agent 后提示目标名称", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.agent, name: "plan" }))
    expect(calls.agents).toEqual(["plan"])
    expect(result.toast).toEqual({ type: "success", content: "已切换到 plan" })
  })

  test("帮助按钮发送帮助卡片", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.help }))
    expect(calls.helps).toBe(1)
    expect(result.toast).toEqual({ type: "info", content: "已发送帮助" })
  })

  test("取消按钮清理待处理交互并返回结果", async () => {
    const { hub } = fakeHub()
    const result = await handleCardAction(hub, action({ a: ACTION.cancel }))
    expect(result.toast).toEqual({ type: "info", content: "已取消 1 个待处理交互。" })
  })

  test("未知操作返回提示", async () => {
    const { hub } = fakeHub()
    const result = await handleCardAction(hub, action({ a: "unknown" }))
    expect(result.toast).toEqual({ type: "info", content: "未知操作" })
  })

  test("快捷回复按钮先应答，再请求以用户口吻重新发送图片", async () => {
    const { hub, calls } = fakeHub()
    const result = await handleCardAction(
      hub,
      action({ a: ACTION.resendImages, sid: "ses_1", paths: ["./初音未来.png", "  "] }, "om_result"),
    )
    expect(result.toast).toEqual({ type: "info", content: "正在请求 AI 重新发送图片…" })
    expect(calls.resendRequests).toHaveLength(0)
    await settle()
    expect(calls.resendRequests).toEqual([
      { sessionID: "ses_1", paths: ["./初音未来.png"], messageID: "om_result" },
    ])
    expect(calls.texts).toHaveLength(0)
  })

  test("快捷回复失败或未更新卡片时发送文本提示", async () => {
    const { hub, raw, calls } = fakeHub()
    raw.requestResendImages = async () => ({ ok: false, message: "会话已不存在，无法重新发送图片。" })
    const result = await handleCardAction(hub, action({ a: ACTION.resendImages, sid: "ses_1", paths: ["./a.png"] }))
    expect(result.toast?.type).toBe("info")
    await settle()
    expect(calls.texts).toEqual(["会话已不存在，无法重新发送图片。"])

    raw.requestResendImages = async () => ({ ok: true, message: "已请求 AI 将图片发送到飞书。", cardUpdated: false })
    await handleCardAction(hub, action({ a: ACTION.resendImages, sid: "ses_1", paths: ["./a.png"] }))
    await settle()
    expect(calls.texts.at(-1)).toBe("已请求 AI 将图片发送到飞书。")
  })

  test("快捷回复回调抛错时仍给用户文本说明", async () => {
    const { hub, raw, calls } = fakeHub()
    raw.requestResendImages = async () => {
      throw new Error("服务不可用")
    }
    await handleCardAction(hub, action({ a: ACTION.resendImages, sid: "ses_1", paths: ["./a.png"] }))
    await settle()
    expect(calls.texts.at(-1)).toBe("重新发送图片请求失败：服务不可用")
  })

  test("快捷回复缺少会话或路径时直接拒绝", async () => {
    const { hub, calls } = fakeHub()
    const missing = await handleCardAction(hub, action({ a: ACTION.resendImages, paths: ["./a.png"] }))
    expect(missing.toast).toEqual({ type: "error", content: "缺少图片信息" })
    const empty = await handleCardAction(hub, action({ a: ACTION.resendImages, sid: "ses_1", paths: [] }))
    expect(empty.toast).toEqual({ type: "error", content: "缺少图片信息" })
    await settle()
    expect(calls.resendRequests).toHaveLength(0)
  })
})

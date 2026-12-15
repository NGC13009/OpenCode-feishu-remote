import type { Hub } from "../hub"
import type { IncomingCardAction } from "../feishu/client"
import { ACTION } from "../cards/actions"
import { errorMessage, logWarn } from "../log"

export interface ToastResult {
  toast?: { type: "success" | "error" | "info"; content: string }
}

export function toast(type: "success" | "error" | "info", content: string): ToastResult {
  return { toast: { type, content } }
}

function str(value: unknown): string {
  return typeof value === "string" ? value : ""
}

/**
 * 卡片回调必须先在 3 秒内应答，并且飞书要求更新卡片发生在应答之后：
 * 在应答前（或与其并行）调用 patch 会返回成功但卡片随即复原，表现为“点了没反应”。
 * 因此凡是要更新卡片的动作都推迟到下一个宏任务，那时 WS 应答帧已经写出。
 */
function afterRespond(work: () => Promise<void>, onError?: (error: unknown) => Promise<void>): void {
  setTimeout(() => {
    void work().catch(async (error) => {
      logWarn("卡片回调后续动作失败", errorMessage(error))
      if (onError) await onError(error)
    })
  }, 0)
}

/**
 * 目标切换类动作（换目录、换会话、换焦点）同样在应答之后执行：
 * 历史统计与新建会话都可能超过 3 秒回调时限，失败时走 Hub 的统一失败出口。
 */
function deferTarget(
  hub: Hub,
  work: () => Promise<{ ok: boolean; message?: string }>,
  pending: string,
  failure: string,
): ToastResult {
  afterRespond(
    async () => {
      const result = await work()
      if (!result.ok) await hub.reportTargetFailure({ reason: result.message ?? failure })
    },
    (error) => hub.reportTargetFailure({ reason: failure, detail: errorMessage(error) }),
  )
  return toast("info", pending)
}

/** 卡片按钮回调路由。所有分支都必须尽快返回，后续动作异步执行。 */
export async function handleCardAction(hub: Hub, action: IncomingCardAction): Promise<ToastResult> {
  const value = action.value
  const kind = str(value.a)

  switch (kind) {
    case ACTION.permission: {
      const requestID = str(value.r)
      const decision = str(value.d)
      if (decision !== "once" && decision !== "always" && decision !== "reject") return toast("error", "未知操作")
      const sessionID = hub.permissionSession(requestID)
      if (!sessionID) return toast("info", "该请求已失效")
      // 回调自带卡片消息 ID：发送流程可能尚未回填，先记住它，结算时才能更新原卡片。
      hub.rememberPermissionCard(requestID, action.messageID)
      const label = decision === "once" ? "已允许一次" : decision === "always" ? "已始终允许" : "已拒绝"
      // 回复权限会触发权限卡的结算更新，必须先应答回调再回复。
      afterRespond(async () => {
        try {
          await hub.replyPermission({ sessionID, requestID, decision })
        } catch (error) {
          await hub.sendText(`权限处理失败：${errorMessage(error)}`)
        }
      })
      return toast("success", label)
    }

    case ACTION.formToggle: {
      const formID = str(value.f)
      hub.setSelection(formID, str(value.k), str(value.v))
      afterRespond(() => hub.refreshFormCard(formID, action.messageID))
      return toast("success", "已更新选择")
    }

    case ACTION.formAnswer: {
      const formID = str(value.f)
      const key = str(value.k)
      const answer = value.v
      if (typeof answer !== "string" && typeof answer !== "number" && typeof answer !== "boolean" && !Array.isArray(answer)) {
        return toast("error", "答案格式不正确")
      }
      await hub.answerField(formID, key, answer as string | number | boolean | string[])
      afterRespond(async () => {
        await hub.refreshFormCard(formID, action.messageID)
      })
      return toast("success", "已记录")
    }

    case ACTION.formInput: {
      const formID = str(value.f)
      const key = str(value.k)
      hub.setPendingInput(formID, key)
      // toast 会很快消失，另发一条可回看的消息说明时限与退出方式；同样等回调应答之后再发。
      const notice = hub.inputModeNotice(formID)
      if (notice) afterRespond(async () => { await hub.sendText(notice) })
      return toast("info", "请在下一条消息里输入答案")
    }

    case ACTION.formSubmit: {
      const formID = str(value.f)
      const result = await hub.submitForm(formID, action.messageID)
      if (!result.ok) return toast("error", `还需要回答：${result.missing.join("、")}`)
      return toast("success", "已回答")
    }

    case ACTION.focus: {
      const sessionID = str(value.sid)
      if (!sessionID) return toast("error", "缺少会话")
      const messageID = action.messageID
      await hub.setFocus(sessionID)
      // 勾选状态要改列表卡片本身，必须在应答之后；切换回执由 setFocus 补发的状态卡负责。
      afterRespond(async () => {
        await hub.refreshSessionsCard(messageID)
      })
      return toast("success", "已切换焦点会话")
    }

    case ACTION.newSession: {
      const messageID = action.messageID
      // 新建会话可能超过 3 秒回调时限；换焦点后列表卡片的“已选择”也要同步刷新。
      return deferTarget(
        hub,
        async () => {
          await hub.createSession()
          if (messageID) await hub.reloadSessionsCard(messageID, 0)
          return { ok: true }
        },
        "正在新建会话…",
        "新建会话失败",
      )
    }

    case ACTION.workspace: {
      const directory = str(value.dir)
      if (!directory) {
        void hub.sendWorkspaces()
        return toast("info", "已列出工作区")
      }
      // 原地把工作区列表卡片换成确认卡片，必须等回调应答之后再 patch。
      return deferTarget(
        hub,
        async () => {
          await hub.openWorkspaceConfirm(directory, undefined, action.messageID)
          return { ok: true }
        },
        "正在读取该目录的历史…",
        "打开工作区确认失败",
      )
    }

    case ACTION.workspaceCurrent: {
      return toast("info", "当前已在该工作区")
    }

    case ACTION.workspaceAdd: {
      const directory = str(value.dir)
      if (!directory) return toast("error", "缺少路径")
      await hub.addWorkspace(directory)
      void hub.sendWorkspaces()
      return toast("success", "已添加工作区")
    }

    case ACTION.dirNavigate: {
      const directory = str(value.dir)
      if (!directory) return toast("error", "缺少目录")
      if (!action.messageID) return toast("error", "缺少卡片消息")
      return deferTarget(hub, () => hub.pickerNavigate(action.messageID, directory), "正在进入目录…", "进入目录失败")
    }

    case ACTION.dirChoose: {
      if (!action.messageID) return toast("error", "缺少卡片消息")
      return deferTarget(hub, () => hub.pickerChoose(action.messageID), "正在读取该目录的历史…", "读取历史失败")
    }

    case ACTION.dirBack: {
      if (!action.messageID) return toast("error", "缺少卡片消息")
      return deferTarget(hub, () => hub.pickerBack(action.messageID), "正在返回浏览…", "返回浏览失败")
    }

    case ACTION.dirCancel: {
      if (!action.messageID) return toast("error", "缺少卡片消息")
      return deferTarget(hub, () => hub.pickerCancel(action.messageID), "已取消选择", "取消选择失败")
    }

    case ACTION.dirOpenNew: {
      if (!action.messageID) return toast("error", "缺少卡片消息")
      return deferTarget(hub, () => hub.pickerOpenNew(action.messageID), "正在新建会话…", "新建会话失败")
    }

    case ACTION.dirOpenSession: {
      const sessionID = str(value.sid)
      if (!sessionID) return toast("error", "缺少会话")
      if (!action.messageID) return toast("error", "缺少卡片消息")
      return deferTarget(hub, () => hub.pickerOpenSession(action.messageID, sessionID), "正在打开会话…", "打开会话失败")
    }

    case ACTION.recoverWorkspace: {
      await hub.openDirectoryBrowser()
      return toast("info", "请选择工作区")
    }

    case ACTION.recoverWorkspaces: {
      void hub.sendWorkspaces()
      return toast("info", "已列出工作区")
    }

    case ACTION.recoverSessions: {
      void hub.sendSessions(0)
      return toast("info", "已列出会话")
    }

    case ACTION.sessionPage: {
      if (!action.messageID) return toast("error", "缺少卡片消息")
      const messageID = action.messageID
      const direction = str(value.d) === "prev" ? "prev" : "next"
      // 翻页是原地 patch 列表卡片，必须等回调应答落地之后才提交。
      afterRespond(async () => {
        const result = await hub.turnSessionPage(messageID, direction)
        if (!result.ok) await hub.sendText(result.message ?? "无法翻页")
      })
      return toast("info", "正在翻页…")
    }

    case ACTION.modelPage: {
      if (!action.messageID) return toast("error", "缺少卡片消息")
      const messageID = action.messageID
      const direction = str(value.d) === "prev" ? "prev" : "next"
      // 翻页与列表卡片一样是原地 patch，必须等回调应答落地之后才提交。
      afterRespond(async () => {
        const result = await hub.turnModelPage(messageID, direction)
        if (!result.ok) await hub.sendText(result.message ?? "无法翻页")
      })
      return toast("info", "正在翻页…")
    }

    case ACTION.model: {
      const providerID = str(value.p)
      const modelID = str(value.m)
      if (!providerID || !modelID) return toast("error", "缺少模型")
      const messageID = action.messageID
      afterRespond(async () => {
        try {
          await hub.switchModelByKey(providerID, modelID, messageID)
        } catch (error) {
          await hub.sendText(`切换模型失败：${errorMessage(error)}`)
        }
      })
      return toast("info", "正在切换模型…")
    }

    case ACTION.agent: {
      const agent = str(value.name)
      if (!agent) return toast("error", "缺少 agent")
      await hub.switchAgent(agent)
      return toast("success", `已切换到 ${agent}`)
    }

    case ACTION.help: {
      void hub.sendHelp()
      return toast("info", "已发送帮助")
    }

    case ACTION.cancel: {
      const message = await hub.cancelInteractions()
      return toast("info", message)
    }

    case ACTION.resendImages: {
      const sessionID = str(value.sid)
      const paths = Array.isArray(value.paths)
        ? value.paths.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        : []
      if (!sessionID || paths.length === 0) return toast("error", "缺少图片信息")
      const messageID = action.messageID
      afterRespond(
        async () => {
          const result = await hub.requestResendImages(sessionID, paths, messageID)
          if (!result.ok || !result.cardUpdated) await hub.sendText(result.message)
        },
        async (error) => {
          await hub.sendText(`重新发送图片请求失败：${errorMessage(error)}`)
        },
      )
      return toast("info", "正在请求 AI 重新发送图片…")
    }

    default:
      return toast("info", "未知操作")
  }
}

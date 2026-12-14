/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { FeishuRemoteRpc, type FeishuRemoteStatus } from "./rpc"

const TITLE = "飞书远程"

const INITIAL: FeishuRemoteStatus = { enabled: false, phase: "off" }

function phaseLabel(status: FeishuRemoteStatus): string {
  if (status.phase === "stopping") return "关闭中"
  if (!status.enabled) return "关"
  if (status.phase === "on") return "开"
  if (status.phase === "connecting") return "连接中"
  if (status.phase === "error") return "异常"
  return status.phase
}

function statusLine(status: FeishuRemoteStatus): string {
  const focus = status.focusSessionID ? ` · 焦点 ${status.focusSessionID.slice(0, 10)}` : ""
  return `飞书远程：${phaseLabel(status)}${focus}`
}

export default Plugin.define({
  id: "feishu-remote.tui",
  async setup(context) {
    const rpc = context.client.rpc(FeishuRemoteRpc)
    const [status, updateStatus] = context.storage.memory<FeishuRemoteStatus>("status", { initial: INITIAL })

    const apply = (snapshot: FeishuRemoteStatus) => {
      updateStatus((draft) => {
        draft.enabled = snapshot.enabled
        draft.phase = snapshot.phase
        draft.focusSessionID = snapshot.focusSessionID
        draft.workspaceDirectory = snapshot.workspaceDirectory
        draft.error = snapshot.error
        draft.errorAt = snapshot.errorAt
      })
    }

    const notify = (message: string, variant: "success" | "warning" | "error" | "info" = "info") => {
      context.ui.toast.show({ title: TITLE, message, variant })
    }

    const refresh = async (): Promise<boolean> => {
      try {
        const snapshot = (await rpc.status({})) as FeishuRemoteStatus
        apply(snapshot)
        return true
      } catch {
        return false
      }
    }

    const toggle = async (target?: boolean) => {
      const closing = target === false || (target === undefined && status.enabled)
      // 关闭要先把提示发到飞书，期间先切到“关闭中”，让点击立刻有反馈
      if (closing) updateStatus((draft) => { draft.phase = "stopping" })
      try {
        const snapshot = (await rpc.toggle(target === undefined ? {} : { enabled: target })) as FeishuRemoteStatus
        apply(snapshot)
        notify(snapshot.enabled ? "已开启飞书远程。" : "已关闭飞书远程。", snapshot.enabled ? "success" : "warning")
      } catch (error) {
        void refresh()
        const message = error instanceof Error ? error.message : String(error)
        notify(
          message.includes("unavailable")
            ? "服务端插件尚未就绪。请重启 OpenCode 服务（opencode service restart）后重试。"
            : `切换失败：${message}`,
          "error",
        )
      }
    }

    await refresh()
    const timer = setInterval(() => void refresh(), 3000)

    let unsubscribe = () => {}
    try {
      unsubscribe = rpc.events.on("state", (event) => {
        apply((event as unknown as { data?: FeishuRemoteStatus }).data ?? status)
      })
    } catch {
      // 服务端插件尚未加载时忽略，轮询会继续尝试
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "feishu-remote.toggle",
          title: "飞书远程",
          description: "查看或切换飞书远程：/feishuremote [on|off|toggle|status]",
          group: TITLE,
          palette: true,
          suggested: true,
          slash: { name: "feishuremote", aliases: ["fremote"], arguments: true },
          run: async (input) => {
            const action = (input ?? "").trim().toLowerCase()
            await refresh()
            if (action === "" || action === "status") {
              notify(statusLine(status), status.error ? "error" : "info")
              return
            }
            if (action === "on" || action === "开启") return toggle(true)
            if (action === "off" || action === "关闭") return toggle(false)
            if (action === "toggle" || action === "切换") return toggle()
            notify(`未知参数：${action}。用法：/feishuremote [on|off|toggle|status]`, "warning")
          },
        },
      ],
    }))

    const disposeSidebar = context.ui.slot({
      append: "sidebar.content",
      render: () => (
        <box
          marginTop={1}
          paddingLeft={1}
          paddingRight={1}
          borderStyle="rounded"
          borderColor={
            status.phase === "stopping"
              ? context.theme.text.feedback.warning.base
              : status.enabled
                ? context.theme.border.base
                : context.theme.text.faint
          }
          backgroundColor={context.theme.background.raised.base}
          onMouseDown={(event) => {
            event.preventDefault()
            void toggle()
          }}
        >
          <box flexDirection="column">
            <text
              fg={
                status.phase === "stopping"
                  ? context.theme.text.feedback.warning.base
                  : status.enabled && status.phase === "on"
                    ? context.theme.text.feedback.success.base
                    : context.theme.text.faint
              }
            >
              {status.enabled ? `● 飞书远程：${phaseLabel(status)}` : "○ 飞书远程：关"}
            </text>
            <text fg={context.theme.text.faint}>点击切换 · /feishuremote {status.enabled ? "off" : "on"}</text>
          </box>
        </box>
      ),
    })

    const disposeFooter = context.ui.slot({
      append: "home.footer.status",
      render: () => (
        <text
          fg={
            status.phase === "stopping"
              ? context.theme.text.feedback.warning.base
              : status.enabled
                ? context.theme.text.feedback.success.base
                : context.theme.text.faint
          }
        >
          {status.phase === "stopping" ? "🟠 飞书" : status.enabled ? "🟢 飞书" : "⚫ 飞书"}
        </text>
      ),
    })

    return () => {
      clearInterval(timer)
      unsubscribe()
      disposeSidebar()
      disposeFooter()
    }
  },
})

/** OpenCode 事件在插件内部的最小形态。字段按需读取，避免依赖生成类型的完整结构。 */
export interface PluginEvent {
  id: string
  type: string
  created?: number
  location?: { directory?: string; workspaceID?: string }
  data?: Record<string, any>
}

/** 会话信息中插件会用到的字段。 */
export interface SessionInfoLike {
  id: string
  title?: string
  parentID?: string
  agent?: string
  model?: { id: string; providerID: string; variant?: string }
  projectID?: string
  location?: { directory?: string }
  /** 最近一轮执行的结局，由 OpenCode 在会话空闲时写入。 */
  outcome?: "succeeded" | "failed" | "interrupted"
  time?: {
    created?: number
    updated?: number
    /** 本轮执行开始时间；执行期间 `idle` 仍是上一轮的结束时间。 */
    busy?: number
    /** 最近一轮执行的结束时间。 */
    idle?: number
    /** 用户最后一次查看该会话的时间。 */
    viewed?: number
  }
}

export type ConnectionPhase = "off" | "connecting" | "on" | "stopping" | "error"

export interface StatusSnapshot {
  enabled: boolean
  phase: ConnectionPhase
  focusSessionID?: string
  workspaceDirectory?: string
  error?: string
  errorAt?: number
}

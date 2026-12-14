import { Rpc } from "@opencode/plugin/rpc"

const statusSchema = {
  type: "object",
  properties: {
    enabled: { type: "boolean" },
    phase: { type: "string", enum: ["off", "connecting", "on", "stopping", "error"] },
    focusSessionID: { type: "string" },
    workspaceDirectory: { type: "string" },
    error: { type: "string" },
    errorAt: { type: "number" },
  },
  required: ["enabled", "phase"],
  additionalProperties: false,
} as const

const emptySchema = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const

const toggleSchema = {
  type: "object",
  properties: { enabled: { type: "boolean" } },
  additionalProperties: false,
} as const

export const FeishuRemoteRpc = Rpc.define({
  id: "feishuRemote",
  methods: {
    status: { input: emptySchema, output: statusSchema },
    toggle: { input: toggleSchema, output: statusSchema },
  },
  events: {
    state: { schema: statusSchema },
  },
})

export type FeishuRemoteStatus = {
  enabled: boolean
  phase: "off" | "connecting" | "on" | "stopping" | "error"
  focusSessionID?: string
  workspaceDirectory?: string
  error?: string
  errorAt?: number
}

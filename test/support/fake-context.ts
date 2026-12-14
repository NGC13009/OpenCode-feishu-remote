import type { IncomingCardAction, IncomingMessage } from "../../src/feishu/client"
import type { SessionInfoLike } from "../../src/types"

export interface FakeCalls {
  permissionReply: { sessionID: string; requestID: string; decision: string }[]
  sessionPrompt: Record<string, any>[]
  sessionCreate: Record<string, any>[]
  sessionGet: string[]
  sessionList: Record<string, any>[]
  sessionCommand: Record<string, any>[]
  sessionSwitchAgent: Record<string, any>[]
  sessionSwitchModel: Record<string, any>[]
  sessionInterrupt: Record<string, any>[]
  sessionCompact: Record<string, any>[]
  sessionUpdate: Record<string, any>[]
  sessionRemove: Record<string, any>[]
  formReply: Record<string, any>[]
  commandList: Record<string, any>[]
  modelList: Record<string, any>[]
  cardActions: IncomingCardAction[]
  messages: IncomingMessage[]
}

export interface FakeLocation {
  directory: string
  ctx: Record<string, any>
  calls: FakeCalls
}

function emptyCalls(): FakeCalls {
  return {
    permissionReply: [],
    sessionPrompt: [],
    sessionCreate: [],
    sessionGet: [],
    sessionList: [],
    sessionCommand: [],
    sessionSwitchAgent: [],
    sessionSwitchModel: [],
    sessionInterrupt: [],
    sessionCompact: [],
    sessionUpdate: [],
    sessionRemove: [],
    formReply: [],
    commandList: [],
    modelList: [],
    cardActions: [],
    messages: [],
  }
}

/**
 * 创建一个最小可用的 location ctx：数据来自共享的 sessions 表，调用记录在 calls 里。
 * 用于验证“同一会话/工作区必须命中同一 location”，不模拟飞书网络。
 */
export function createFakeLocation(
  directory: string,
  sessions: Map<string, SessionInfoLike>,
  counter: { value: number },
): FakeLocation {
  const calls = emptyCalls()
  const ctx: Record<string, any> = {
    app: { version: "2.5.1" },
    location: { directory },
    options: {},
    event: {
      subscribe: async function* (input?: { signal?: AbortSignal }) {
        if (input?.signal?.aborted) return
        // 不产生事件，只验证订阅与清理路径。
      },
    },
    rpc: {
      register: async () => ({ events: { emit: async () => undefined } }),
    },
    tool: {
      transform: async () => undefined,
      reload: async () => undefined,
    },
    permission: {
      reply: async (input: { sessionID: string; requestID: string; decision: string }) => {
        calls.permissionReply.push(input)
      },
    },
    command: {
      list: async (input: Record<string, any>) => {
        calls.commandList.push(input)
        return { data: [{ name: "review", description: "审查改动" }] }
      },
    },
    model: {
      list: async (input: Record<string, any> | undefined) => {
        calls.modelList.push(input ?? {})
        return {
          data: [{ id: "deepseek-v4.1-flash", providerID: "lbz", limit: { context: 1_048_576 } }],
        }
      },
    },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        calls.sessionGet.push(sessionID)
        return sessions.get(sessionID)
      },
      list: async (input: Record<string, any>) => {
        calls.sessionList.push(input)
        const all = [...sessions.values()].filter((info) => {
          if (input.directory && info.location?.directory !== input.directory) return false
          if (input.parentID === null && info.parentID) return false
          return true
        })
        return { data: all, cursor: {} }
      },
      create: async (input: Record<string, any>) => {
        calls.sessionCreate.push(input)
        counter.value += 1
        const info: SessionInfoLike = {
          id: `ses_new_${counter.value}`,
          title: input.title ?? undefined,
          location: { directory: input.location?.directory },
        }
        sessions.set(info.id, info)
        return info
      },
      prompt: async (input: Record<string, any>) => {
        calls.sessionPrompt.push(input)
        return {}
      },
      command: async (input: Record<string, any>) => {
        calls.sessionCommand.push(input)
      },
      switchAgent: async (input: Record<string, any>) => {
        calls.sessionSwitchAgent.push(input)
      },
      switchModel: async (input: Record<string, any>) => {
        calls.sessionSwitchModel.push(input)
      },
      interrupt: async (input: Record<string, any>) => {
        calls.sessionInterrupt.push(input)
      },
      compact: async (input: Record<string, any>) => {
        calls.sessionCompact.push(input)
      },
      update: async (input: Record<string, any>) => {
        calls.sessionUpdate.push(input)
      },
      remove: async (input: Record<string, any>) => {
        calls.sessionRemove.push(input)
        sessions.delete(input.sessionID)
      },
      context: async () => [],
      form: {
        reply: async (input: Record<string, any>) => {
          calls.formReply.push(input)
        },
      },
    },
  }

  return { directory, ctx, calls }
}

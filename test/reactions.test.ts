import { describe, expect, test } from "bun:test"
import { Reactions } from "../src/feishu/reactions"

interface Call {
  kind: "add" | "remove"
  messageID: string
  value: string
}

function fakeApi() {
  const calls: Call[] = []
  let counter = 0
  return {
    calls,
    api: {
      add: async (messageID: string, emoji: string) => {
        calls.push({ kind: "add", messageID, value: emoji })
        counter += 1
        return `re_${counter}`
      },
      remove: async (messageID: string, reactionID: string) => {
        calls.push({ kind: "remove", messageID, value: reactionID })
      },
    },
  }
}

describe("消息表情生命周期", () => {
  test("加上表情后按消息移除", async () => {
    const { api, calls } = fakeApi()
    const reactions = new Reactions(api)
    await reactions.begin("om_1", "Typing")
    expect(calls).toEqual([{ kind: "add", messageID: "om_1", value: "Typing" }])

    await reactions.end("om_1")
    expect(calls).toEqual([
      { kind: "add", messageID: "om_1", value: "Typing" },
      { kind: "remove", messageID: "om_1", value: "re_1" },
    ])
  })

  test("同一条消息重复 begin 不会重复添加", async () => {
    const { api, calls } = fakeApi()
    const reactions = new Reactions(api)
    await reactions.begin("om_1", "Typing")
    await reactions.begin("om_1", "Typing")
    expect(calls.filter((call) => call.kind === "add")).toHaveLength(1)
  })

  test("无法获得 reaction_id 时不跟踪", async () => {
    const calls: Call[] = []
    const reactions = new Reactions({
      add: async () => undefined,
      remove: async (messageID, reactionID) => {
        calls.push({ kind: "remove", messageID, value: reactionID })
      },
    })
    await reactions.begin("om_1", "Typing")
    await reactions.end("om_1")
    expect(calls).toHaveLength(0)
  })

  test("release 只移除归属该会话的表情", async () => {
    const { api, calls } = fakeApi()
    const reactions = new Reactions(api)
    await reactions.begin("om_1", "Typing")
    await reactions.begin("om_2", "Typing")
    await reactions.begin("om_3", "Typing")
    reactions.hold("om_1", "ses_a")
    reactions.hold("om_2", "ses_b")

    await reactions.release("ses_a")
    const removed = calls.filter((call) => call.kind === "remove").map((call) => call.messageID)
    expect(removed).toEqual(["om_1"])

    await reactions.end("om_2")
    await reactions.end("om_3")
  })

  test("clear 移除全部仍在处理中的表情", async () => {
    const { api, calls } = fakeApi()
    const reactions = new Reactions(api)
    await reactions.begin("om_1", "Typing")
    await reactions.begin("om_2", "Typing")
    await reactions.clear()
    expect(calls.filter((call) => call.kind === "remove")).toHaveLength(2)
  })
})

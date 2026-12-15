import { describe, expect, test } from "bun:test"
import { errorMessage } from "../src/log"

describe("飞书错误详情格式化", () => {
  test("Axios 异常保留飞书响应体 code、msg、ext", () => {
    const error = Object.assign(new Error("Request failed with status code 400"), {
      response: {
        status: 400,
        data: {
          code: 230099,
          msg: "Failed to create card content",
          ext: "ErrCode: 200570; ErrMsg: card contains invalid image keys; image key ./初音未来.png; ",
        },
      },
    })
    const text = errorMessage(error)
    expect(text).toContain("Request failed with status code 400")
    expect(text).toContain("code 230099")
    expect(text).toContain("Failed to create card content")
    expect(text).toContain("card contains invalid image keys")
    expect(text).toContain("./初音未来.png")
  })

  test("响应体是字符串时并入错误信息", () => {
    const error = Object.assign(new Error("Bad Request"), {
      response: { data: "invalid request payload" },
    })
    expect(errorMessage(error)).toContain("invalid request payload")
  })

  test("响应体为空对象时保留原始错误信息", () => {
    const error = Object.assign(new Error("timeout"), { response: { data: {} } })
    expect(errorMessage(error)).toBe("timeout")
  })

  test("业务错误消息已包含相同内容时不重复拼接", () => {
    const detail = "code 230099；Failed to create card content"
    const error = Object.assign(new Error(`发送飞书消息失败（${detail}）`), {
      response: { data: { code: 230099, msg: "Failed to create card content" } },
    })
    const text = errorMessage(error)
    expect(text.match(/Failed to create card content/g)).toHaveLength(1)
  })

  test("普通对象与字符串错误也能格式化", () => {
    expect(errorMessage("纯字符串错误")).toBe("纯字符串错误")
    expect(errorMessage({ code: 1, msg: "x" })).toContain("msg")
  })
})

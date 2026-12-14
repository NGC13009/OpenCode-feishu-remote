import type { Plugin } from "@opencode/plugin"
import { getHub } from "./hub"

export default {
  id: "feishu-remote",
  setup(ctx) {
    return getHub().attach(ctx)
  },
} satisfies Plugin.Plugin

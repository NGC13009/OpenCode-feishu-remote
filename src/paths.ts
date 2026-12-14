import { homedir } from "node:os"
import { join } from "node:path"

/** OpenCode 配置目录，遵循 XDG 约定。 */
export function opencodeConfigDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME
  return xdg ? join(xdg, "opencode") : join(homedir(), ".config", "opencode")
}

/** OpenCode 数据目录，日志等运行期产物放这里。 */
export function opencodeDataDir(): string {
  const xdg = process.env.XDG_DATA_HOME
  return xdg ? join(xdg, "opencode") : join(homedir(), ".local", "share", "opencode")
}

/** OpenCode 状态目录，TUI 的本地偏好（最近模型等）放在这里。 */
export function opencodeStateDir(): string {
  const xdg = process.env.XDG_STATE_HOME
  return xdg ? join(xdg, "opencode") : join(homedir(), ".local", "state", "opencode")
}

/**
 * TUI 的模型偏好文件。插件只读取其中的最近使用列表，让飞书侧的模型顺序与 TUI 一致；
 * 不写入该文件，避免和 TUI 自己的原子写入互相覆盖。
 */
export function modelPreferencePath(): string {
  return process.env.OPENCODE_FEISHU_REMOTE_MODEL_STATE ?? join(opencodeStateDir(), "model.json")
}

export function configPath(): string {
  return process.env.OPENCODE_FEISHU_REMOTE_CONFIG ?? join(opencodeConfigDir(), "opencode-feishu-remote.json")
}

/** 飞书应用凭据单独成文件，便于加入忽略清单，不与行为配置或状态混写。 */
export function secretsPath(): string {
  return process.env.OPENCODE_FEISHU_REMOTE_SECRETS ?? join(opencodeConfigDir(), "opencode-feishu-remote-secrets.json")
}

export function statePath(): string {
  return process.env.OPENCODE_FEISHU_REMOTE_STATE ?? join(opencodeConfigDir(), "opencode-feishu-remote-state.json")
}

export function logPath(): string {
  return process.env.OPENCODE_FEISHU_REMOTE_LOG ?? join(opencodeDataDir(), "log", "opencode-feishu-remote.log")
}

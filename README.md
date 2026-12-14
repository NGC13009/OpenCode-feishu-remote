# opencode-feishu-remote

把 OpenCode V2 的能力延伸到飞书：手机上的飞书机器人就是 OpenCode 的另一个客户端。它和本地 TUI 共用同一个 server、同一批会话，可以查看执行过程、批准权限、回答问题、切换会话与工作区、收发文件。

- 飞书长连接（WebSocket）接入，不需要公网地址或内网穿透。
- 过程信息收敛到一张动态卡片里静默更新，结果单独发一条卡片，避免通知轰炸。
- 结果发出后，过程卡会移除重复的回答正文，只保留思考与工具摘要。
- 权限与提问卡片会带上 AI 此前的正文（不含思考）；正文过长时单独成卡，过程卡同步移除已投影的内容。
- 单用户设计：只应答配置的那个飞书账号。

完整的需求语义与架构说明见 [任务书.md](./任务书.md)；手工验收步骤见 [人工测试说明书.md](./人工测试说明书.md)。

## 快速开始

### 环境要求

- OpenCode V2（开发基线 `v2.5.1`），以后台服务方式运行。
- 一个企业自建飞书应用，已开启机器人能力。

### 安装

从 npm 安装：

```bash
opencode plugin add opencode-feishu-remote
```

本地开发时也可以直接把目录写进 `opencode.jsonc`。

### 配置凭据

飞书应用凭据单独放在 `~/.config/opencode/opencode-feishu-remote-secrets.json`，不要写进 `opencode.jsonc`，也不要把这个文件提交到仓库：

```jsonc
{
  "appId": "cli_xxx",
  "appSecret": "xxx",
  "receiverId": "ngc1300@example.com",
  "receiverType": "email",
  "logLevel": "info"
}
```

`receiverType` 支持 `open_id`、`user_id`、`union_id`、`email`、`chat_id`，省略时按 `receiverId` 的前缀推断。`logLevel` 支持 `error`、`warn`、`info`、`debug`、`trace`，默认 `info`。字段值支持 `${ENV_NAME}` 形式的环境变量展开。

`opencode.jsonc` 里只需要声明插件本身；`options` 可留空，或只保留非敏感选项（如 `baseUrl`）：

```jsonc
{
  "plugins": [
    {
      "package": "opencode-feishu-remote",
      "options": {}
    }
  ]
}
```

凭据文件里的字段优先于 `opencode.jsonc` 的 `options`，缺失的字段才会回落到 `options`。凭据路径可用 `OPENCODE_FEISHU_REMOTE_SECRETS` 指向其他文件。

`receiverType` 为 `open_id` 时注意 `open_id` 是**按应用隔离**的：不同飞书应用拿到的 open_id 不一样，跨应用使用会报 `open_id cross app`。不确定时先用 `email`。更换 `appId` 后插件会自动清理旧的 `open_id` 与 `chat_id`；`email` 解析失败时插件会拒绝所有消息并在 TUI 状态里显示错误，不会把首个陌生私聊当成配置用户。

### 配置飞书后台

1. 能力：添加机器人。
2. 事件与回调 → 事件配置 → 订阅方式：**使用长连接接收事件**；添加事件 `im.message.receive_v1`。
3. 事件与回调 → 回调配置 → 订阅方式：**使用长连接接收回调**；添加回调 `card.action.trigger`（新版卡片回传交互）。
4. 权限：`im:message`、`im:message:send_as_bot`、`im:resource`、`im:chat:readonly`；接收者类型为邮箱时建议同时开通 `contact:user.base:readonly`。
5. 创建版本并发布，确保机器人的可用范围包含你。
6. 在飞书里打开与机器人的私聊。

> [!IMPORTANT]
> 长连接是集群随机投递：同一个飞书应用同时存在多个长连接客户端时，每条推送只会随机发给其中一个。一个应用只应保留一个 OpenCode 实例在连。

### 行为配置

可选，放在 `~/.config/opencode/opencode-feishu-remote.json`。缺失时使用默认值，文件损坏时记录日志并回落默认值。

```jsonc
{
  "mirror": {
    "sessions": "root",              // focus | root | all；root = 所有根会话，不限工作区；可被 /push 覆盖
    "localUserMessages": true,        // 本地 TUI 输入是否也发到飞书
    "reasoning": true,                // 过程卡展示思考，可被 /card 覆盖
    "reasoningMaxLines": 12,          // 思考区限高，只保留尾部
    "reasoningExpanded": true,        // 运行中思考面板是否展开，可被 /card 覆盖
    "reasoningCollapseOnFinish": true,
    "tools": "summary",               // none | name | summary | full
    "toolsExpanded": true,            // 运行中执行面板是否展开，可被 /card 覆盖
    "toolOutputMaxChars": 600,
    "toolMaxItems": 20,
    "textMaxChars": 1200
  },
  "result": { "notify": true, "mode": "card", "maxChars": 3500, "includeUsage": true },
  "notifications": {
    "permission": true, "question": true, "complete": true,
    "error": true, "plan": true, "interrupted": true, "sessionCreated": false,
    "connect": true,                  // 连接后发一条富文本消息：提示 + 焦点会话与工作区
    "disconnect": true                // 关闭桥接前发一条“已关闭”提示
  },
  "reaction": { "enabled": true, "emoji": "Typing" },  // 处理中表情，取飞书 emoji_type
  "media": { "uploadDir": ".temp/feishu", "maxDownloadMb": 20 },
  "chat": { "dmOnly": true },
  "progress": { "enabled": true, "intervalMs": 1200 },
  "commands": { "enabled": true }
}
```

镜像范围只看会话类型，不看工作区：`root`（默认）会把所有目录下的根会话事件发到飞书，只排除子代理；`focus` 只接收焦点会话，`all` 连子代理一起接收。工作区只影响新建会话与 `/sessions` 列表的范围。运行中可用 `/push [focus|root|all|auto]` 覆盖，覆盖值记在状态文件；切到 `focus` 会清掉其它会话在插件内存中的进度与待处理交互，重新放开只接收新事件，不补发历史。

### 运行与验证

1. 打开 TUI，侧栏会出现「飞书远程」状态块；点击切换开关，或用 `/feishuremote on`。
2. 飞书里给机器人发一条消息，应收到回复并进入当前焦点会话。
3. 本地发起一轮对话，飞书里应先出现一张持续更新的过程卡，结束后收到绿色结果卡。

### 连接状态与处理表情

- 长连接建立后会发**一条富文本消息**（`post`）：既包含“已连接”提示，也列出当前焦点会话与工作区路径，值用行内代码渲染；关闭桥接前会发一条“已关闭”富文本消息，之后再发消息不会有任何响应。这两条消息都可以在行为配置的 `notifications.connect` / `notifications.disconnect` 里关掉。
- 提示用富文本而不是文本消息，是因为飞书的 `text` 消息不渲染 Markdown，反引号会原样显示；`post` 消息与文本消息同样是普通聊天气泡，却支持行内代码和代码块。
- 关闭要先发提示，所以断开不会瞬间完成：按下开关会立刻进入“关闭中”中间态，侧栏与页脚变为琥珀色，提示发完再真正断开，避免按钮看起来没反应。
- 收到配置用户的消息后，机器人会立刻给这条消息加一个“处理中”表情（默认 `Typing`，即敲键盘），指令类消息处理完立即取消，投递给会话的消息保持到本轮执行结束。表情类型可用 `reaction.emoji` 换成其他飞书 `emoji_type`，或用 `reaction.enabled` 关闭。
- 表情回复使用 `im:message` 权限，无需额外申请。

## 使用说明

### 指令

| 指令 | 说明 |
| :--- | :--- |
| `/status` | 焦点会话、工作区、推送范围、插件与 OpenCode 版本、活跃会话/工作区（30 分钟/4 小时/24 小时）、计算机本地 OpenCode 端未查看过的会话 |
| `/help` `/commands` | 飞书指令 + 当前项目可用的 OpenCode 指令 |
| `/sessions [all] [页码]` | 会话列表，显示范围、总数与页码（每页 10 个）；`all` 查看全部项目 |
| `/use <序号\|会话ID>` | 切换焦点会话 |
| `/new [标题]` | 在当前工作区新建会话 |
| `/cd <路径>` | 浏览该路径并进入工作区确认（不直接新建会话） |
| `/ls [路径]` | 打开目录浏览器，确认路径后才打开工作区或新建会话 |
| `/workspace [序号\|路径]` | 查看工作区；带参数时进入该目录的确认卡片 |
| `/workspace add <绝对路径>` | 添加工作区 |
| `/agent [plan\|build]` | 查看或切换 agent |
| `/model [provider/model]` | 查看或切换模型 |
| `/stop` | 中断执行：停止所有生成与工具调用，等价于 TUI 中连按两次 Esc，停掉当前会话的所有操作 |
| `/cancel` | 出现权限批准请求或提问时使用：取消 AI 的这个请求，并让它尝试继续处理 |
| `/compact` | 压缩上下文 |
| `/card [项] [on\|off\|auto]` | 查看或切换过程卡开关；不带参数时列出全部开关，`auto` 恢复行为配置文件的设置 |
| `/push [focus\|root\|all\|auto]` | 查看或切换推送范围；`focus` 只推送焦点会话，`auto` 恢复行为配置 |
| `/history` | 列出焦点会话的历史轮次摘要（用户输入与 AI 文本输出）；过长时自动拆成多张带页码的卡片 |
| `/rename <标题>` | 重命名会话 |
| `/remove` `/rm` | 删除当前焦点会话并清空焦点；没有焦点时提示先选择会话 |
| `/answer <字段> <值>` | 回答结构化提问的兜底入口 |
| `/oc <指令> [参数]` | 强制执行 OpenCode 服务端指令，用于与飞书指令同名时 |

指令名大小写不敏感，并支持唯一前缀补全：`/stat` 等价于 `/status`，`/rev` 会匹配当前项目的 `review` 指令。前缀同时匹配多条指令时（例如 `/s`）不会执行，而是列出全部候选并要求补全。每条指令的结果都会在开头回显实际执行的指令；经前缀补全时还会显示原始输入，例如 `已执行 /status（由 /stat 匹配）`。

`/ls` 的目录导航、工作区确认与会话列表的翻页都在原卡片上刷新，不会每翻一次就发一条新消息。选择工作区分两步：先在目录浏览器里点「下一步：确认此目录」，确认卡片会列出该目录已有的会话；再选择「新建会话并打开」或打开其中一个已有会话。从 `/workspace` 列表点「切换到」时，列表卡片会原地变成确认卡片，不会额外多出一条消息。两步之前都不会在 OpenCode 里切换工作区或新建会话，因此浏览再多目录也不会留下空会话。

工作区只来自用户确认后的选择（`/workspace`、`/cd`、`/ls`）或最近一次切换的焦点会话。尚未设置工作区时，`/new`、`/sessions` 与相对路径的 `/cd` 会提示先选择工作区（`/sessions all` 例外，它直接列全部项目），不会擅自使用插件首个加载目录；`/ls`、`/cd <绝对路径>` 可以正常浏览，浏览起点默认取插件所在目录，但未确认前不写入状态。切换焦点会话时，工作区会同步到该会话所在目录；切换成功后（`/use`、`/new`、会话卡片上的切换按钮，或工作区确认卡片打开会话/新建会话）会补发一张「ℹ️ 状态」卡，显示当前的焦点会话与工作区，便于确认切换已经生效。工作区选择完成后，原选择卡片会直接冻结为工作区列表：当前工作区标为「✅ 已选择」，其余按钮置灰，并在末尾说明可以直接开始对话；不再额外发送「工作区已就绪」卡片。

选择工作区期间（从 `/ls`、`/cd` 或工作区卡片打开确认卡片开始），目标工作区尚未确定，除了选择卡片上的按钮和 `/cancel` 之外，普通消息、附件与其他指令都会被拒绝并提示；选择卡片 10 分钟无操作会自动退出并说明没有做任何改动。

普通文本会发送到焦点会话；图片与文件都会下载到该会话目录下的 `.temp/feishu/`。图片直接作为图片输入发送给模型，正文只在图片原来的位置留一个与 TUI 一致的 `[IMAGE 1]` 标记，不再给本地路径；其他文件在同一位置给出路径，由模型按需用读取工具查看，避免把大文件塞进上下文。富文本消息里内嵌的图片和文件也按同样方式处理；语音等暂不支持的消息类型会收到明确提示，而不是被静默忽略。

权限或提问待处理时，普通消息、会话级指令（如 `/new`、`/cd`、`/stop`）以及会换焦点或工作区的卡片按钮（切换会话、新建会话、打开工作区）都会被阻止，只读指令（如 `/status`、`/sessions`）仍可使用；发送 `/cancel` 或点击卡片上的“取消”即可放弃待处理交互。文本输入模式只接受当前焦点会话的答案，10 分钟未输入会自动退出并提示；此时发送指令会先退出输入模式，再执行指令。

工作区或会话类操作失败（切换失败、焦点会话不存在、无工作区、选择卡片过期等）统一返回一张「⚠️ 需要重新选择」卡片：写明失败原因，并给出「选择工作区」「工作区列表」「会话列表」三个恢复入口。这张卡片上的按钮不受上述任何门禁限制，保证失败后总有下一步可走；卡片本身发送失败时会退回一条普通文本。

### OpenCode 指令

项目里可用的服务端指令（`ctx.command.list()` 返回的，例如 `init`、`review`、`goal`、`automation` 以及 `.opencode/command/` 下自定义的指令）可以直接在飞书里发送：

```text
/review --staged
```

与飞书内置指令同名时用 `/oc` 强制走 OpenCode：

```text
/oc review --staged
```

`/help` 会列出当前项目实际可用的服务端指令。只存在于 TUI 的界面指令（如 `/models`、`/themes`、`/editor`）没有服务端接口，无法从飞书执行。

OpenCode 指令同样支持唯一前缀：当前项目只有 `review` 时，`/rev --staged` 会执行 `/review --staged`；与飞书指令或彼此之间出现多个候选时只列出候选，不会猜测执行。

### 卡片与消息

飞书里只会收到下面这些内容。目前共有 **20 种卡片**（按用途与状态划分；同一张卡片在流程中原地更新，不重复发送）。会话卡片标题统一为 `会话范围 · 状态 · 会话标题`：焦点会话用 `🎯 焦点会话`，非焦点会话用 `💬 其他会话`；状态使用 `⏳ 运行中`、`🟢 已完成`、`🔴 出错` 等文案；最后是会话标题。非焦点会话的卡片带有 `切换到会话：<会话标题>` 按钮，点击后把该会话设为焦点，不必先打开会话列表。

所有会话卡片都会在底部、用量行（模型等）下面追加一行灰色小字，分别用 `💬 会话：<会话标题>` 与 `📂 工作区：<绝对路径>` 标明卡片归属；路径用行内代码完整展示，切换按钮位于这行归属信息之后。用 12px 小字代替代码块，既能在卡片较多时一眼确认归属，也不会额外撑高卡片。

| 卡片 | 标题示例 | 颜色 | 发送时机与状态 |
| :--- | :--- | :--- | :--- |
| 过程卡 | `🎯 焦点会话 · ⏳ 运行中 · <会话标题>` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | 每轮开始时创建，在同一张卡片上静默更新；状态依次为 `⏳ 运行中`、`🟢 已完成`、`🔴 出错`、`⚪ 已取消` |
| 结果卡 | `🎯 焦点会话 · 🟢 已完成 · <会话标题>` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#34c724;color:#1f2329">绿</span> | 本轮有最终回答；超长时拆成多张，标题带 `1/N` 进度 |
| 计划卡 | `🎯 焦点会话 · 🟠 计划完成 · <会话标题>` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#ff8800;color:#1f2329">橙</span> | plan agent 完成一轮 |
| 错误卡 | `🎯 焦点会话 · 🔴 出错 · <会话标题>` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#f54a45;color:#1f2329">红</span> | 本轮失败，`notifications.error` |
| 取消卡 | `🎯 焦点会话 · ⚪ 已取消 · <会话标题>` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | 本轮中断，`notifications.interrupted` |
| 权限请求 | `💬 其他会话 · 🟣 权限请求 · <会话标题>` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#7f3bf5;color:#fff">紫</span> | 需要批准命令、文件或网络操作，卡片会列出具体路径、命令、文件改动或工具输入 |
| 权限结果 | `💬 其他会话 · ⚪ 已允许一次 · <会话标题>` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | 点击允许或拒绝后，原卡片就地更新；保留动作、路径、命令、文件改动与工具输入，只移除操作按钮；状态包括 `已允许一次`、`已始终允许`、`已拒绝`、`已取消`、`已失效` |
| 提问卡 | `💬 其他会话 · ⌨️ 需要回答 · <会话标题>` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#ffc60a;color:#1f2329">黄</span> | 结构化提问，`notifications.question` |
| 提问结果 | `💬 其他会话 · ⚪ 已回复 · <会话标题>` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | 回答或取消后原卡片就地更新：保留题目与已选答案，回答类按钮全部置灰不可点；状态包括 `已回复`、`已取消`、`已失效` |
| AI 回复 | `🎯 焦点会话 · 💬 AI 回复 · <会话标题>` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | 权限或提问之前的 AI 正文过长时先单独发送；超长时拆成多张，标题带 `1/N` 进度 |
| 用户输入 | `💬 其他会话 · 🎤 用户输入 · <会话标题>` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | 本地 TUI 的输入被镜像到飞书，`mirror.localUserMessages` |
| 新会话 | `💬 其他会话 · 🆕 新会话 · <会话标题>` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | 新建会话，`notifications.sessionCreated`（默认关闭） |
| 会话列表 | `📋 会话列表` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | `/sessions` |
| 目录浏览器 | `📂 选择工作区` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | `/ls` |
| 工作区确认 | `📂 确认工作区` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | `/cd`、`/workspace <路径>`、目录浏览器点「下一步」、工作区列表点「切换到」（原地替换列表卡片） |
| 选择结束 | `📂 已取消选择` / `📂 选择已超时` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | 取消或超时；成功时不发新卡片，原选择卡片直接冻结 |
| 需要重新选择 | `⚠️ 需要重新选择` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#ff8800;color:#1f2329">橙</span> | 工作区/会话类操作失败、焦点会话不存在或被归档/删除 |
| 工作区 | `📁 工作区` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | `/workspace`、`/workspace add`；当前项显示「✅ 已选择」，切换完成后整卡冻结并补一行结果说明 |
| 状态 | `ℹ️ 状态` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | `/status`；切换会话或工作区后补发同一张状态卡 |
| 指令 | `❓ 指令` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | `/help`、`/commands` |
| 历史 | `🎯 焦点会话 · 📜 历史 1/2 · <会话标题>` | <span style="display:inline-block;padding:1px 8px;border-radius:4px;background:#8f959e;color:#1f2329">灰</span> | `/history`；按轮次列出用户输入与 AI 文本输出，超长时拆成多张，标题与底部都标页码 |

上表最后几个管理类卡片不对应单个会话，因此不套用会话标题格式，也不需要会话归属信息。过程卡刻意不按状态换色：所有状态都是灰色，只在标题的状态段用 `⏳`/`🟢`/`🔴`/`⚪` 区分进行中与结果，避免聊天列表被大量彩色卡片占据。其余卡片只在需要关注时使用颜色。切换会话或工作区后补发的状态卡与 `/status` 完全相同（含活跃统计）；活跃统计需要翻页读取全部会话，因此回执异步发送，不占用卡片回调的应答时间。

除卡片之外，还会收到这些普通聊天消息：

| 消息 | 内容示例 | 发送时机 |
| :--- | :--- | :--- |
| 连接提示 | 富文本：`✅ 飞书远程已连接…`，并列出焦点会话与工作区 | 长连接建立，`notifications.connect` |
| 关闭提示 | 富文本：`❌ 飞书远程已关闭…` | 关闭桥接前，`notifications.disconnect` |
| 指令回执 | `已切换焦点会话。`、`已新建并切换到会话 ses_xxx。`、`已执行 /review。`、`用法：…`、`未知指令：…` | 发送斜杠指令 |
| 结果文本 | 本轮最终回答 | `result.mode=text` |
| 失败说明 | `发送到 OpenCode 失败：…`、`附件处理失败：…`、`读取会话列表失败：…` | 指令或消息处理出现异常 |
| 主动推送 | 文本、图片、文件 | agent 调用 `send_feishu` 工具 |
| 处理表情 | 收到消息上出现 `Typing` 等表情 | 收到消息后添加，本轮结束或指令处理完取消 |

`send_feishu` 是插件对模型暴露的唯一工具，只在飞书远程开启且凭据可用时注册；关闭后模型看不到它，重新开启会自动恢复，不需要重启 OpenCode。

过程卡会持续更新思考与工具摘要，思考区限高；思考与执行都是可折叠面板，运行中按开关展开，结束后折叠；每条工具同时带状态图标（`🔄` 运行中、`✅` 完成、`❌` 失败）与身份图标（读取 `📖`、写入 `📝`、编辑 `✏️`、搜索 `🔍`、命令 `💻`、网页 `🌐` 等），MCP 工具按名字里最靠后的片段识别，未知工具用 `⚙️`；结果单独发送，保证通知只响一次。结果正文超过 `result.maxChars` 时按该长度拆成多张绿色卡片，最后一张带用量，每一张都带会话与工作区归属信息，不会静默丢弃内容。权限请求与提问卡片会附带 AI 在当前步骤已生成的正文（不含思考）：正文不超过 800 字时直接嵌入卡片顶部的折叠面板，超过时按 `result.maxChars` 拆成多张灰色「AI 回复」卡片先发出去，交互卡片只留一行指向提示。正文一旦投影到权限或提问卡片，过程卡会立即移除对应片段，只继续展示之后新生成的内容，因此同一段说明不会在聊天里重复出现。所有卡片在发送前都会按飞书预算裁剪元素数、JSON 体积与单元素字符数，并在卡片上留下省略提示。结果卡（或文本、计划卡）成功发出后，过程卡会把重复的回答正文直接移除，只保留思考、工具与用量，避免同一段内容出现两次。过程卡与结果卡（含计划卡）底部使用同一行用量：模型 · agent · 耗时 · tokens · 上下文 · 生成速率 · 费用。上下文展示最近一次请求结束时的窗口占用与模型声明的上下文上限（与 TUI 一致，计入输入、缓存与生成 token）；不足 4k 用原始值，否则以 k 为单位保留两位小数。速率是各步骤生成阶段的平均值，只统计模型产出的 token，输入与缓存读取不计入，工具等待不计入耗时。

过程卡是定时整卡刷新，飞书消息卡片没有提供内容滚动或补间动画；需要逐字效果只能用飞书 CardKit 的流式卡片（单卡片实体 + 元素级推送），会改变现有卡片结构且与多元素面板混排冲突，因此这里保持整卡刷新。

提问卡只在卡片底部提供一个「提交回答」按钮。多选字段的选项按钮只负责切换选中状态，不会再为每个字段生成单独的确认按钮，也不会在选中或输入后自动提交；所有题目都准备好后，由底部这一个按钮统一提交。回答结束后，题目仍然排在答案之前，方便回看“问了什么、答了什么”。

权限卡允许或拒绝后会保留动作、路径、命令、文件改动与工具输入，只移除允许、始终允许、拒绝和取消按钮，避免用户忘记刚才批准了什么。

`/card` 统一管理过程卡的外观开关，只影响插件渲染，不改变 OpenCode 的推理或工具行为：

| 用法 | 说明 |
| :--- | :--- |
| `/card` | 列出全部开关、当前值与来源（跟随行为配置 / 状态文件覆盖） |
| `/card progress on\|off\|auto` | 是否发送过程卡 |
| `/card thinking on\|off\|auto` | 过程卡是否展示思考内容 |
| `/card tools on\|off\|auto` | 过程卡是否展示执行过程 |
| `/card expand [thinking\|tools] on\|off\|auto` | 运行中是否自动展开思考/执行面板；省略面板时两个一起改 |

覆盖值记录在状态文件中，`auto` 会清除覆盖并重新跟随行为配置。关闭过程卡后不再新发过程卡，已经发出的卡片会在本轮结束时封口，不会停在“运行中”。

### 状态文件

`~/.config/opencode/opencode-feishu-remote-state.json` 只保存指针：

```jsonc
{
  "schemaVersion": 1,
  "enabled": true,
  "focusSessionID": "ses_xxx",
  "workspaceDirectory": "E:/project",
  "lastChatId": "oc_xxx",
  "receiverOpenId": "ou_xxx",
  "mirrorSessions": "focus",
  "progress": true,
  "thinking": true,
  "tools": true,
  "thinkingExpanded": true,
  "toolsExpanded": true,
  "workspaces": [],
  "updatedAt": 0
}
```

### 日志

插件运行在 OpenCode server 内，stdout 通常不可见。日志写在 `~/.local/share/opencode/log/opencode-feishu-remote.log`，超过 2MB 轮转一次。

## 常见问题

**飞书提示「目标回调服务当前未在线」**

说明卡片回调没有走长连接。检查「事件与回调 → 回调配置」的订阅方式，并确认已经添加 `card.action.trigger`。

**改了插件代码但行为没变**

OpenCode 热重载插件时不会重新加载被缓存的间接依赖。开发期修改源码后执行一次 `opencode service restart`。

**飞书发消息没反应**

依次检查：TUI 侧栏的开关是否打开、连接是否正常、发送者是否就是配置的接收者、应用是否已发布且机器人在可用范围内。

**关闭桥接后飞书仍然有响应**

长连接是集群随机投递，任何持有该应用长连接的客户端都会抢到消息。常见来源是调试用的 `scripts/probe-listen.ts`（它会回复“收到：…”），以及另一个仍在运行的 OpenCode 实例。把这些客户端全部停掉，只保留当前的 OpenCode 服务。

**图片或文件没有出现在会话里**

确认 `.temp/feishu/` 下已有文件；超过 `media.maxDownloadMb` 的附件会被拒绝。图片要真正进入模型请求还需要当前模型支持图片输入，纯文本模型会收到替代说明。

## 开发

```bash
bun install
bun run typecheck
bun test
```

本地联调时把 `opencode.jsonc` 的 `package` 指向本目录绝对路径，然后重启 OpenCode 服务。

> [!IMPORTANT]
> `scripts/probe-listen.ts` 会用同一个飞书应用再开一条长连接，并自动回复“收到：…”。联调完必须停掉它，否则消息可能被探针抢走，看起来像插件没有关闭。

- 服务端入口：`src/index.ts`
- 桥接核心：`src/hub.ts`
- 飞书接入：`src/feishu/`
- 卡片构造：`src/cards/`
- TUI 部分：`src/tui.tsx`
- RPC 契约：`src/rpc.ts`

## 许可证

本项目以 GNU General Public License v3.0（仅该版本，`GPL-3.0-only`）发布，完整条款见 [LICENSE](./LICENSE)。

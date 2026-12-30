# Windows 适配与本地增强说明

本仓库是个人配置快照，不是 Pi 本体。核心运行逻辑来自
`@earendil-works/pi-coding-agent` 与上游 `TS2Kk/dotfiles` 的 Pi 配置，再叠加 Windows 原生移植和本地增强。

当前快照已同步到 **Pi / pi-tui 1.12.0** 与上游 **`TS2Kk/dotfiles@814c7a9`**。上游新增的
会话标题/输入预测、独立模型菜单、Guardian 授权与成本改进、双记忆/提示优化、工具主题
及 `/clear` 等已并入；Windows 专用扩展与下列本地增强继续保留。

## Windows 原生适配

| 配置/扩展 | 作用 |
|---|---|
| `bin/pi.cmd` + 仓库内 `runtime/`、`agent/` | 便携式启动；只为 Pi 子进程设置 `PI_CODING_AGENT_DIR`，不需要全局 npm、不修改 PATH 或依赖 `~/.pi` 联接 |
| `extensions/interactive-shell.ts` | 以 Windows ConPTY（`@lydell/node-pty` + `@xterm/headless`）复刻 `interactive_shell`：支持伪终端、全屏 TUI、方向键、Ctrl+C、resize；不等同于 tmux 附加 |
| `extensions/notify-windows.ts` + `helpers/` | 用 Windows Toast 替代 Linux 通知；`windows-focus.exe` 判断前台窗口；C# 源码 `windows-focus.cs` 一并提供 |
| `extensions/shadow-checkpoint.ts` | Shadow Git 快照；Windows 路径保护、大小写不敏感比较、CRLF 读取修复 |
| `extensions/windows-images.ts`、`nvim-sidebar.ts`、`boxed-editor.ts`、`hermes-header.ts` | 适配 Windows 路径、图片粘贴、侧栏状态路径和 `~` 缩写 |
上游 Linux 专用的 bwrap/tmux/Kitty 图片/系统通知文件未包含在本仓库的活动扩展中；
CTF 技能和模板也未启用。需要这类能力请在隔离 Linux 虚拟机中按上游说明操作。

## 本地增强：`/respond` 回复模式

- 文件：`extensions/respond-mode.ts`、`themes/github-dark-simple-yellow.json`、
  状态 `state/respond-mode.json`。
- `/respond simple`（或 `on`）开启：在 `before_agent_start` 的现有系统提示后追加
  “自然、简洁、短段落、少装饰、少用标题/表格/证据标签”等呈现指引；同时切换到
  `github-dark-simple-yellow` 主题。该主题从 `github-dark` 派生，
  `userMessageBg=#FFD54F`、`userMessageText=#1F2937`（正文对比度约 10.4:1），
  并调校了黄底上的行内代码、链接、列表标记与常见语法着色。
- `/respond off`（或 `normal/default/reset`）关闭：不再追加呈现指引，恢复开启前记录的
  `previousTheme`。本快照中 `state/respond-mode.json` 记为
  `{ "enabled": true, "previousTheme": "github-dark" }`，所以新环境首次加载就是开启状态。
- `/respond status` 查看；`/respond` 无参数也可查看。状态是全局持久偏好，不是临时开关；
  修改后请提交/还原 `state/respond-mode.json`，不要把运行时其它 state 提交。
- 安全/技术/工具规则不因 simple 模式失效；它只影响呈现风格。

## 本地增强：提示词自动置顶

- 文件：`extensions/prompt-anchor.ts`，仅在 fullscreen TUI 生效。
- 发送新提示词时，先滚到底部让新消息可见；当回复增长到足以填满其下方后，
  用 `ScrollView.scrollTo(promptRow, { disableFollow: true })` 把最新**用户**提示词
  锚定在视口顶部，回复继续向下输出，不再自动追到底。
- Pi 的 OSC 133 `A` 同时标记助手输出起始，扩展用 `userMessageBg` 的 ANSI `48;...`
  背景行区分真正的用户提示词。短回复不足一屏时保持完整可见；手动滚动会取消本次等待。
- 需要回最新输出时按 `Ctrl+End` 或点底部 `Jump to latest message`。
- 若以后升级 Pi 改动了 TuiAltScreen 内部布局对象（`currentLayout.root`），需要重新验证本扩展。

## 本地增强：`/ctx` 任意模型压缩预算

- 文件：`extensions/context-settings.ts`、`extensions/shared/bottom-panel.ts`、
  `context-sync.py`。
- `/ctx` 显示当前上下文用量、自动压缩触发点、摘要模型、压缩预算、成本提示、最近压缩记录。
- **非 Magpie 模型也能改预算**：扩展取当前模型的 `provider/id` 与实时 `contextWindow`，
  调用 `context-sync.py --window <tokens> --budget <percent> <keep>`，只写入
  `compaction.modelOverrides["provider/model"]`；`--reset` 只移除该项。Magpie 保留其目录分档逻辑。
- 当前快照在 `agent/settings.json` 为 `deepseek/deepseek-flash` 保存了
  `reserveTokens=400000`、`keepRecentTokens=20000`，对应 1,000,000 窗口下 60% 触发（600,000）。
  这些值可随你的模型/偏好修改。
- 预算面板支持 ASCII/全角数字、一次多字符、bracketed paste、逗号等千分位输入，并会校验范围。
- 调用 Python 时使用 `-I -X utf8`，避免 Windows Python 3.8 管道输出 GBK 导致
  “已保存”被误识别为“已是最新”；需要 Python 3.8+。
- 保存预算/自动压缩开关后，当前进程需 `/reload` 或重启才载入新阈值；
  摘要设置保存后即可被扩展读取。`/ctx` 还会显示“当前值与全局设置不同”提示直到重载。

## 默认关闭额外推理

- `settings.json`：`defaultThinkingLevel: "off"`，并在 `modelThinkingLevels` 中把
  `deepseek/deepseek-flash` 默认也设为 `off`；`hideThinkingBlock: true` 保持隐藏思考正文。
- 新会话默认不做额外推理。当前会话输入 `/thinking high`（或 `/thinking max`）后才会实际开启；
  `/thinking off` 关闭，`/thinking` 无参数打开档位选择器。该档位是会话级的，不是每条消息前缀。
- 顶部 `thinking...` 是工作状态提示，不代表实际推理档位；看页脚是否出现 `high` 更准确。

## 其他配置

- `settings.json`：默认模型 DeepSeek、`tuiMode=fullscreen`、黄色 simple 主题、Powerline 布局、
  12 个 npm 扩展声明、压缩覆盖等。Magpie 预算/Guardian 引用是原个人配置的兼容保留项；
  未登录/未配置 Magpie 时相关模型不可用。
- `context-sync.py`：可独立运行预览/写入上下文预算与摘要设置；使用
  `python -I context-sync.py --agent-dir agent --help` 查看参数。它可能读写 `agent/settings.json`
  与（仅在 Magpie 目录同步/迁移时）`agent/models.json`，写入前请备份。
- `AGENTS.md`：Windows 原生协作纪律，已把个人目录/用户名替换为仓库相对位置与通用说明。
- `APPEND_SYSTEM.md`：行为定位、证据分级、验证门禁、防提示投毒与凭据红线。
- `prompts/`：`/handoff`、`/review`；`agents/`：Explore、worker、reviewer 角色；
  `themes/`：默认深色与 simple 模式主题；`keybindings.json`：键位覆盖。
- `extensions/pi-permission-system/config.json`、`codex-guardian.json`、`codex-guardian.policy.json`：
  原个人权限/审批配置，**不是安全保证**，复用时请审阅并适配自己的环境。

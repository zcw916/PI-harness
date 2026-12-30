# Pi Windows Harness · 个人配置快照

这是一套 **Windows 原生运行**的 [Pi coding agent](https://github.com/earendil-works/pi) 个人配置：
不依赖 WSL，不修改系统 PATH，也不把运行时安装到全局 npm。配置在
`@earendil-works/pi-coding-agent 1.12.0` 上使用，保留了终端界面、上下文管理、
代码审查、子代理、安全权限和几个本地增强。

> **当前快照**：2026-12-29 更新，Pi / pi-tui 1.12.0，上游
> `TS2Kk/dotfiles@814c7a9`。本次同步的 Windows 配置会作为新的 Git 提交推送到原仓库。

> 这是个人配置快照，**不是 Pi 官方项目**，也不是完整的预编译发行包。  
> 仓库只含配置、脚本、主题和依赖清单；运行时及 npm 包需按下面的步骤从 npm 安装。  
> 没有任何账号、API Key、聊天记录或记忆内容被提交到这里。

## 这套配置有什么

- **全屏 TUI 与 Powerline**：`github-dark-simple-yellow` 深色主题，底部状态栏显示模型、
  上下文、缓存、花费、待办和轮次指标；`Alt+C` 复制、图片粘贴、Neovim 风格侧栏。
- **给 DeepSeek 等任意模型用的 `/ctx`**：查看上下文用量和压缩阈值；编辑任意当前模型的
  压缩预算，而不只限于 Magpie。修复了 Windows Python 管道编码，并支持全角数字、批量输入
  和粘贴带千分位的数值。
- **`/respond simple` 模式**：开启后回复更简短自然，用户消息变为亮黄色高对比气泡；
  `/respond off` 恢复原主题和原回复风格；`/respond status` 查看状态。当前快照默认开启。
- **新提示词自动置顶**：fullscreen 下发送新提示词，回复变长后自动把该提示词固定在视口顶部，
  不再一直追到最底部。按 `Ctrl+End` 可手动跳回最新消息。
- **默认关闭额外推理**：`defaultThinkingLevel=off`，DeepSeek Flash 的默认档位也是 `off`。
  普通消息直接回答；需要深入思考时在当前会话输入 `/thinking high` 或 `/thinking max` 实际开启，
  `/thinking off` 关闭，新会话重新默认 off。`hideThinkingBlock=true` 仍隐藏思考正文。
- **同步到 Pi 1.12 / 上游 814c7a9**：包含新的会话标题/输入预测、独立模型菜单、Guardian
  成本与会话内授权改进、双记忆与提示优化、更新后的工具主题和 `/clear` 等上游功能，
  同时保留 ConPTY、Windows Toast、Alt+C、亮黄用户气泡等 Windows 本地适配。
- **Windows 原生能力**：ConPTY 交互终端 `interactive_shell`、Windows Toast 通知、
  Windows 路径/图片/侧栏适配、Shadow Git `/checkpoint`。
- **权限与子代理**：`@gotgenes/pi-permission-system`、Codex Guardian 自动审批配置、
  受控的只读模式，以及 reviewer / Explore / worker 子代理与 `/handoff`、`/review` 模板。
- **双记忆与长期偏好**：`dual-memory`、`memory_read` / `memory_save`、Dual-Memory 审查模型跟随主会话。
- **依赖版本固定**：运行时与扩展依赖各有 `package-lock.json`；第三方 npm 包不复制进仓库。

更细的本地改动说明见 [docs/CUSTOMIZATIONS.md](docs/CUSTOMIZATIONS.md)。

## 快速开始

### 前置条件

- Windows 10/11，PowerShell；建议 Windows Terminal。
- Node.js **24.20.0** 与 npm（这是制作快照时实测的版本）。
- 可选：Python 3.8+（`/ctx` 的预算同步/摘要设置）；Git for Windows（Bash 工具与 `/checkpoint`）。
- 要使用网页搜索、MCP 或内置浏览器功能时，可能在首次启动时自动下载 fd / ripgrep 等工具。

### 安装与启动

解压这个仓库或克隆到任意**不含空格更省心**的目录，然后在该目录的 PowerShell 中运行：

```powershell
# 安装锁定的 Pi 运行时；首次执行需要联网
npm run setup

# 检查版本。启动器只在子进程设置 PI_CODING_AGENT_DIR，不改 PATH
.\bin\pi.cmd --version

# 进入 Pi
.\bin\pi.cmd
```

`npm run setup` 等价于：

```powershell
npm --prefix runtime ci
npm --prefix agent/npm ci --ignore-scripts
```

### 首次认证

仓库不包含 `agent/auth.json`。首次进入 Pi 后：

1. `/login`，选择自己的服务商并认证；
2. `/model`，选择当前账号可用的模型（快照默认指定 `deepseek/deepseek-flash`）；
3. 直接开始对话，或输入 `/` 查看当前加载的命令。

如果提示 `No models match pattern "deepseek/..."`：打开 `agent/settings.json`，
删除 `enabledModels`（允许所有已认证模型），或把 `defaultProvider` / `defaultModel` 改成你的模型。
本地 Magpie 网关的 `models.json` 因含本机凭据未包含；如你使用自建网关，请自行创建该文件，
并调整 Guardian/子代理中引用 `magpie/*` 的模型。

## 仓库结构

```text
pi-windows-harness/
├─ bin/pi.cmd                       本地启动器（不修改 PATH）
├─ runtime/
│  ├─ package.json                  Pi + @lydell/node-pty + @xterm/headless
│  └─ package-lock.json             精确锁定 1.12.0 运行时与依赖
├─ agent/                           等价于 Pi 的 PI_CODING_AGENT_DIR
│  ├─ settings.json                 模型、主题、上下文压缩、Powerline 等设置
│  ├─ AGENTS.md / APPEND_SYSTEM.md  协作纪律与行为补充（已去除个人路径）
│  ├─ keybindings.json              键位覆盖（Alt+C 等）
│  ├─ context-sync.py               /ctx 的上下文预算/摘要设置助手
│  ├─ extensions/                   活动扩展与本地增强
│  ├─ agents/ prompts/ themes/      子代理角色、提示模板、主题
│  ├─ helpers/                      Windows Toast/窗口焦点小工具（含 C# 源码）
│  ├─ state/respond-mode.json       simple 模式的启用状态（当前 enabled=true）
│  └─ npm/                          第三方扩展的依赖清单（不提交 node_modules）
├─ docs/CUSTOMIZATIONS.md           Windows 移植与本地功能说明
├─ SECURITY.md                      安全边界、凭据与漏洞反馈
├─ NOTICE.md                        第三方归属和许可提示
├─ package.json                     便捷安装脚本
├─ .gitignore / .gitattributes
└─ MANIFEST.sha256                  本快照的校验清单
```

## 已刻意排除的内容

GitHub 是公开可读的，所以下面这些**不会出现在快照或压缩包里**：

- `agent/auth.json`、本地 `agent/models.json`、`models-store.json`：认证和本机网关密钥；
- `agent/sessions/`、`agent/checkpoints/`、`agent/memory/`：聊天记录、文件快照、长期记忆；
- `agent/state/` 中除 `respond-mode.json` 外的历史、费用、统计等运行态；
- `agent/logs/`、权限审查日志、MCP 缓存、Pi 的临时测试脚本；
- `runtime/node_modules/`、`agent/npm/node_modules/`、`agent/bin/` 缓存工具；
- 个人安装历史 `README`、升级备份 `install-state/`、Linux 上游参考 `reference/` 与停用文件。

`.gitignore` 已加入这些路径。**首次 git add 前仍请运行 `git status --short` 自己检查一次，
不要把登录后生成的认证文件、会话或任何 `.env` 加进去。**

## 安全与许可

- 本项目**不是安全沙箱**。Windows 没有上游 Linux 配置中的 bwrap 隔离；终端/脚本在本机
  用户权限下执行。默认权限配置对不少命令是放行的，使用前请审阅
  `agent/extensions/pi-permission-system/config.json`、`agent/codex-guardian*.json` 和 `AGENTS.md`。
- 快捷开启 simple 模式：`/respond simple`；关闭并恢复：`/respond off`；查看：`/respond status`。
- `codex-guardian.policy.json` 来自原上游的受管基线，带有 Linux/bwrap 相关规则并引用 Magpie；
  在本仓库未配置 Magpie 网关时，不要假设自动审查一定可用，建议按自己的服务商调整或停用自动审批。
- 上游 `TS2Kk/dotfiles` 的参考快照中未发现明确的 LICENSE 文件。**若要把本仓库设为公开，
  请先确认原上游及第三方内容的再分发许可；不确定时先设为 private。** 详见 [NOTICE.md](NOTICE.md)。

## 常用操作

| 目的 | 操作 |
|---|---|
| 切换简洁回复 + 黄色用户消息 | `/respond simple` |
| 恢复正常回复与主题 | `/respond off` |
| 查看上下文/压缩阈值、改预算 | `/ctx` |
| 手动压缩当前会话 | `/compact` |
| 查看快捷键 | `/hotkeys` |
| 改模型 | `/model`，或 `Ctrl+P` 在 scoped models 中切换 |
| 新会话 / 继续 | `/new` / `/resume` |
| 查看历史操作/回退文件 | `/checkpoint list`、`/checkpoint restore <ref>` |
| 退出 | `/quit` 或 `/exit` |

具体命令会随扩展和版本变化；在 Pi 输入 `/` 始终是当前环境最准确的菜单。

## 校验

`MANIFEST.sha256` 记录快照内每个文件的 SHA-256。PowerShell 7 可在仓库根目录校验：

```powershell
Get-Content MANIFEST.sha256 | ForEach-Object {
  $hash, $path = $_ -split '  ', 2
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLower() -ne $hash) {
    throw "Checksum mismatch: $path"
  }
}
```

制作环境：Windows 原生、Node 24.20.0；2026-12-24 初版 Pi 1.11.0，2026-12-30 更新到 Pi 1.12.0。  
参考上游：[TS2Kk/dotfiles](https://github.com/TS2Kk/dotfiles)，提交
`814c7a9530271f1ac7736a27d5ef96534f1604c7`（初版基于 `ca2a5d2…`；仅作致谢，不代表其为本仓库背书）。

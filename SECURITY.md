# 安全说明

## 报告问题

如果发现仓库意外包含凭据、个人数据或可被滥用的问题，请**不要在公开 Issue 中粘贴密钥或完整利用载荷**。
优先使用 GitHub 仓库的私密漏洞报告（Security Advisories），或先在私有分支修复并轮换受影响凭据。

## 不要提交的内容

`.gitignore` 已默认忽略：

- `agent/auth.json`、`agent/models.json`、`agent/models-store.json`；
- `agent/sessions/`、`agent/checkpoints/`、`agent/logs/`、`agent/memory/`；
- 除 `agent/state/respond-mode.json` 外的运行状态、权限审查日志、MCP 状态/缓存；
- `node_modules/`、下载的工具二进制、`.env*`、`__pycache__/`。

提交前仍请运行 `git status --short` 并人工检查差异。任何被推送到公开 Git 的凭据都应视为已经泄露：
立即在服务商侧轮换/撤销，而不是只删除提交。

## 运行风险

- 这是个人配置，**不是完成安全评估的产品**。请先阅读 `agent/extensions/` 和权限策略再运行。
- Windows 原生版没有 bwrap、tmux 或内核隔离。Bash/ConPTY 工具通常以当前 Windows 用户权限运行。
- `agent/extensions/pi-permission-system/config.json` 中不少操作默认 `allow`，
  `interactive_shell` 为 `ask`。这不是强沙箱；不要在存放重要凭据/资料的机器上直接执行不可信代码。
- `agent/codex-guardian.policy.json` 引用 Magpie 和 Linux/bwrap 语境，且快照未含本地 Magpie 网关；
  使用自动审批前应按自己的提供方修改，没配好时应让其退回人工询问/禁用自动审批。
- MCP Server、第三方扩展、网页与文件内容均可能携带间接提示注入。提示词规则不是权限边界；
  用最小权限、程序校验、沙箱/隔离、审批、日志和回滚限制影响。
- 本项目不提供任何明示或默示担保，也不承诺适合生产或高风险场景。

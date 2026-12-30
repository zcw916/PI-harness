# 归属与许可提示

本仓库是个人配置快照，**不是** Pi、TS2Kk/dotfiles 或任何第三方扩展作者的官方发布，也不表示得到他们背书。

## 明确归属的组件

- Pi / `@earendil-works/pi-coding-agent 1.12.0`：MIT，https://github.com/earendil-works/pi
- `@lydell/node-pty 1.2.0-beta.19`：MIT；`@xterm/headless 6.0.0`：各自许可证归 xterm.js 作者
- `@gotgenes/pi-permission-system`、`@gotgenes/pi-subagents`、`@gotgenes/pi-subagents-worktrees`：
  MIT，作者 gotgenes
- `@juicesharp/rpiv-todo`、`@specode/pi-subscription-usage`、`pi-file-viewer`、
  `pi-mcp-adapter`、`pi-notify`、`pi-omp-tools`、`pi-permission-classifier`、
  `pi-powerline-footer`、`pi-stats-ext`、`pi-web-access`：版本与许可元数据见
  `agent/npm/package-lock.json`；不在此复制其源码或 `node_modules`
- Pi 运行时及原生依赖的精确版本、完整性哈希见 `runtime/package-lock.json`；源码不在此复制

## 配置与移植代码

- 参考上游：**TS2Kk/dotfiles**，提交 `814c7a9530271f1ac7736a27d5ef96534f1604c7`
  （初版基于 `ca2a5d2bbfe0667a9333e6b4c60587aaf75c00e8`）
  （https://github.com/TS2Kk/dotfiles）。`agent/extensions/`、`agents/`、`prompts/`、
  配置等大量内容是该上游 Pi 配置及作者移植、修改、再本地增强的结果。
- 制作快照时的上游参考副本中**未发现明确的 LICENSE 文件**。开源仓库未附许可证时，
 默认保留所有权利；因此本仓库没有为这些上游派生文件擅自指定新的许可。
- 本仓库也没有统一的 `LICENSE` 文件；在没有确认权利与选择许可证前，**不建议把本仓库当作
  可自由复用的开源模板或公开再分发这些上游派生代码**。如果需要公开，请先核对原上游的许可/授权，
  或仅公开你自己拥有权利的部分并添加合适的 LICENSE；不确定时先将仓库设为 private。
- 本地增强（`respond-mode.ts`、`prompt-anchor.ts`、`context-settings.ts` 的 Windows 改动、
  `context-sync.py` 的任意模型预算/Windows UTF-8 修复及相关文档）在没有额外授权的情况下，
  同样只是本配置快照的一部分，不构成对外许可承诺。

## 无担保

本配置按“现状”提供，不提供任何明示或默示担保。模型、扩展和脚本可能修改文件、访问网络或执行命令；
请在自己的环境中先审阅并设定权限与备份。

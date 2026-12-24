/**
 * 只读模式扩展（Read-Only Mode）
 *
 * 一键把 Pi 切到只读状态：
 *   - 只保留白名单内的工具（默认只有 read），其余工具从 prompt 里移除（省 token）
 *   - tool_call 钩子硬拦截所有非白名单工具（包括 codemode 内的嵌套调用），
 *     防止模型绕过
 *
 * 切换方式：
 *   - 快捷键 Ctrl+Alt+R
 *   - /readonly 或 /ro 切换；/readonly on | off 显式设置
 *   - 启动参数 --readonly 以只读模式启动
 *
 * 状态按会话持久化：/new 开新会话默认回到普通模式。
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/** 只读模式下允许使用的工具。想放宽（例如允许 todo / ask_question）改这里即可。 */
const READONLY_ALLOWED_TOOLS = ["read"];
const ALLOWED_SET = new Set(READONLY_ALLOWED_TOOLS);

const STATUS_KEY = "readonly-mode";
const STATE_ENTRY = "readonly-mode";

interface ReadonlyState {
	enabled: boolean;
	toolsBefore?: string[];
}

export default function readonlyModeExtension(pi: ExtensionAPI): void {
	let enabled = false;
	let toolsBefore: string[] | undefined;

	function allowedExistingTools(): string[] {
		const all = new Set(pi.getAllTools().map((t) => t.name));
		return READONLY_ALLOWED_TOOLS.filter((name) => all.has(name));
	}

	function applyStatus(ctx: ExtensionContext): void {
		ctx.ui.setStatus(
			STATUS_KEY,
			enabled ? ctx.ui.theme.fg("warning", "🔒 只读") : undefined,
		);
	}

	function persist(): void {
		pi.appendEntry(STATE_ENTRY, { enabled, toolsBefore } as ReadonlyState);
	}

	function enable(ctx: ExtensionContext): void {
		if (enabled) return;
		toolsBefore = pi.getActiveTools();
		enabled = true;
		pi.setActiveTools(allowedExistingTools());
		ctx.ui.notify(
			"已进入只读模式：仅保留 read 工具，其他工具已拦截。按 Ctrl+Alt+R 或输入 /readonly 退出。",
			"info",
		);
		applyStatus(ctx);
		persist();
	}

	function disable(ctx: ExtensionContext): void {
		if (!enabled) return;
		enabled = false;
		if (toolsBefore && toolsBefore.length > 0) {
			pi.setActiveTools(toolsBefore);
		}
		toolsBefore = undefined;
		ctx.ui.notify("已退出只读模式，工具已恢复。", "info");
		applyStatus(ctx);
		persist();
	}

	function toggle(ctx: ExtensionContext, next?: boolean): void {
		const target = next ?? !enabled;
		if (target === enabled) {
			ctx.ui.notify(
				enabled ? "只读模式已经是开启状态。输入 /readonly off 退出。" : "只读模式已经是关闭状态。",
				"info",
			);
			return;
		}
		if (target) enable(ctx);
		else disable(ctx);
	}

	pi.registerFlag("readonly", {
		description: "以只读模式启动（仅保留 read 工具）",
		type: "boolean",
		default: false,
	});

	pi.registerCommand("readonly", {
		description: "切换只读模式（只保留 read 工具）；可接 on / off",
		handler: async (args, ctx) => {
			const arg = (args ?? "").trim().toLowerCase();
			if (arg === "on" || arg === "off") {
				toggle(ctx, arg === "on");
			} else if (arg === "") {
				toggle(ctx);
			} else {
				ctx.ui.notify("用法：/readonly [on|off]（不带参数为切换）", "warning");
			}
		},
	});

	pi.registerCommand("ro", {
		description: "/readonly 的简写",
		handler: async (args, ctx) => {
			const arg = (args ?? "").trim().toLowerCase();
			if (arg === "on" || arg === "off") toggle(ctx, arg === "on");
			else toggle(ctx);
		},
	});

	pi.registerShortcut("ctrl+alt+r", {
		description: "切换只读模式（只保留 read 工具）",
		handler: async (ctx) => toggle(ctx),
	});

	// 硬拦截：只读模式下，任何非白名单工具都直接挡住（含 codemode 的嵌套工具调用）
	pi.on("tool_call", async (event) => {
		if (!enabled) return;
		if (ALLOWED_SET.has(event.toolName)) return;
		return {
			block: true,
			reason: `只读模式生效中：工具 ${event.toolName} 已被禁止。可继续用 read 读取文件；如需执行命令或修改文件，请先按 Ctrl+Alt+R 或运行 /readonly off 退出只读模式。`,
		};
	});

	// 每次运行前确保活跃工具集合被收缩到白名单，并给模型明确的只读提示
	pi.on("before_agent_start", async (event) => {
		if (!enabled) return;

		const desired = allowedExistingTools();
		const current = pi.getActiveTools();
		const same =
			desired.length === current.length &&
			desired.every((name, i) => current[i] === name);
		if (!same) pi.setActiveTools(desired);

		const sections = event.systemPromptOptions?.sections;
		if (sections) {
			sections.readonly_mode =
				"只读模式已开启：当前只有 read 工具可用。不要尝试运行命令、修改文件或调用其他工具。若用户的请求需要这些能力，直接说明需要先退出只读模式（Ctrl+Alt+R 或 /readonly off）。";
		}
	});

	// 会话启动/恢复：还原上次的只读状态；--readonly 强制开启
	pi.on("session_start", async (_event, ctx) => {
		const entries = ctx.sessionManager.getEntries();
		const lastEntry = entries
			.filter(
				(e: { type: string; customType?: string }) =>
					e.type === "custom" && e.customType === STATE_ENTRY,
			)
			.pop() as { data?: ReadonlyState } | undefined;

		if (lastEntry?.data) {
			enabled = lastEntry.data.enabled === true;
			toolsBefore = lastEntry.data.toolsBefore;
		} else {
			enabled = false;
			toolsBefore = undefined;
		}

		if (pi.getFlag("readonly") === true) {
			enabled = true;
			toolsBefore = toolsBefore ?? pi.getActiveTools();
		}

		if (enabled) pi.setActiveTools(allowedExistingTools());
		applyStatus(ctx);
	});
}

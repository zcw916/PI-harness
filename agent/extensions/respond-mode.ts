import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";

/**
 * Windows-native toggleable response mode.
 *
 * /respond simple  -> concise, natural, low-decoration replies + high-contrast
 *                     yellow backgrounds for the user's own messages.
 * /respond off     -> stops the extra reply instruction and restores the
 *                     previous Pi theme (including its original user bubbles).
 *
 * The choice is persisted globally until changed, so it also survives /new,
 * /reload and restarting Pi. No credentials or conversation data are stored.
 */

const COMMAND = "respond";
const SIMPLE_THEME = "github-dark-simple-yellow";
const DEFAULT_THEME = "github-dark";
const STATE_FILE = "respond-mode.json";

// Keep this style-only. Technical correctness, safety rules and the original
// system prompt remain in force; only presentation changes while enabled.
const SIMPLE_STYLE_PROMPT = `

## 当前回复模式：simple（用户通过 /respond simple 开启）
- 用自然、简洁的中文回答，先直接说结论，再用短段落给必要解释。
- 默认用普通段落，不使用 Markdown 标题（#）、表格、分隔线、引用块、emoji 或满屏粗体/斜体。
- 只有步骤、命令或多个条件确实需要列表时才用简短列表；步骤用 1. 2. 3.，每项一两句话，不嵌套多层。
- 不在日常回答中输出 [observed]、[inferred]、[unverified]、[refuted] 等证据等级标签；仅在技术判断或安全结论确实需要区分可信度时少量使用。
- 不主动扩展背景知识，不给重复总结、套话或模板化开场；用户要求详细展开时再展开。
- 代码围栏只用于真正的代码或命令，普通说明不要放进代码块。
- 保持清楚、友好、直接；必要的安全警告、技术限制和简短验证结果仍要明确说明，但不要长篇免责声明。
`;

interface RespondState {
	enabled: boolean;
	previousTheme: string;
}

function getStatePath(): string {
	return join(getAgentDir(), "state", STATE_FILE);
}

function loadState(): RespondState {
	const fallback: RespondState = { enabled: false, previousTheme: DEFAULT_THEME };
	try {
		const raw = JSON.parse(readFileSync(getStatePath(), "utf8")) as Record<string, unknown>;
		const previousTheme =
			typeof raw.previousTheme === "string" && raw.previousTheme.trim() && raw.previousTheme !== SIMPLE_THEME
				? raw.previousTheme.trim()
				: DEFAULT_THEME;
		return { enabled: raw.enabled === true, previousTheme };
	} catch {
		return fallback;
	}
}

function saveState(state: RespondState): void {
	const target = getStatePath();
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

type ThemeResult = { success: boolean; error?: string };

export default function respondModeExtension(pi: ExtensionAPI): void {
	let state = loadState();
	let activeTuiTheme: string | undefined;

	function applyTheme(ctx: ExtensionContext, name: string): ThemeResult {
		if (ctx.mode !== "tui") return { success: true };
		const result = ctx.ui.setTheme(name);
		if (result.success) activeTuiTheme = name;
		return result;
	}

	function enable(ctx: ExtensionContext): void {
		if (state.enabled) {
			ctx.ui.notify("simple 回复模式已经是开启状态。", "info");
			return;
		}
		const current = ctx.mode === "tui" ? (ctx.ui.theme?.name ?? activeTuiTheme) : activeTuiTheme;
		const previousTheme =
			current && current !== SIMPLE_THEME ? current : state.previousTheme !== SIMPLE_THEME ? state.previousTheme : DEFAULT_THEME;
		const themeResult = applyTheme(ctx, SIMPLE_THEME);
		if (!themeResult.success) {
			ctx.ui.notify(`无法切换到黄色用户消息主题：${themeResult.error ?? "未知主题错误"}`, "error");
			return;
		}
		state = { enabled: true, previousTheme };
		try {
			saveState(state);
		} catch (error) {
			state = loadState();
			applyTheme(ctx, previousTheme);
			ctx.ui.notify(`无法保存 simple 模式状态：${error instanceof Error ? error.message : String(error)}`, "error");
			return;
		}
		ctx.ui.notify("已开启 simple 模式：回复更自然简洁，你发的消息会显示为亮黄色底、深色高对比文字。", "info");
	}

	function disable(ctx: ExtensionContext, silent = false): void {
		if (!state.enabled && activeTuiTheme !== SIMPLE_THEME) {
			if (!silent) ctx.ui.notify("simple 回复模式当前是关闭状态，回复和配色沿用默认设置。", "info");
			return;
		}
		const restoreTheme =
			state.previousTheme && state.previousTheme !== SIMPLE_THEME ? state.previousTheme : DEFAULT_THEME;
		const themeResult = applyTheme(ctx, restoreTheme);
		if (!themeResult.success) {
			const fallback = applyTheme(ctx, DEFAULT_THEME);
			if (!fallback.success) {
				ctx.ui.notify(`无法恢复原主题：${themeResult.error ?? fallback.error ?? "未知主题错误"}`, "error");
				return;
			}
		}
		state = { enabled: false, previousTheme: restoreTheme };
		try {
			saveState(state);
		} catch (error) {
			if (!silent) ctx.ui.notify(`simple 模式已关闭，但状态保存失败：${error instanceof Error ? error.message : String(error)}`, "warning");
			return;
		}
		if (!silent) ctx.ui.notify(`已关闭 simple 模式：回复恢复默认风格，用户消息配色恢复为 ${restoreTheme}。`, "info");
	}

	// Re-apply persisted state on startup, /new, /resume and /reload. If an old
	// process left the custom theme behind without enabled state, heal it.
	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		activeTuiTheme = ctx.ui.theme?.name;
		state = loadState();
		if (state.enabled) {
			const result = applyTheme(ctx, SIMPLE_THEME);
			if (!result.success) {
				ctx.ui.notify(`simple 模式已保存，但主题加载失败：${result.error ?? "未知主题错误"}`, "warning");
			}
		} else if (activeTuiTheme === SIMPLE_THEME) {
			applyTheme(ctx, state.previousTheme);
		}
	});

	// Only inject extra presentation guidance while the mode is enabled. The
	// original system prompt and all safety/technical policies stay unchanged.
	pi.on("before_agent_start", async (event) => {
		if (!state.enabled) return;
		return { systemPrompt: `${event.systemPrompt}${SIMPLE_STYLE_PROMPT}` };
	});

	pi.registerCommand(COMMAND, {
		description: "回复模式：simple=简洁回复+黄底用户消息，off/normal=恢复原样，status=查看状态",
		getArgumentCompletions: (prefix: string) => {
			const values = [
				{ value: "simple", label: "simple", description: "开启简洁回复，并把用户消息设为亮黄色高对比底色" },
				{ value: "off", label: "off", description: "关闭 simple 模式，恢复之前的回复风格和主题配色" },
				{ value: "normal", label: "normal", description: "与 off 相同：恢复默认回复风格和配色" },
				{ value: "status", label: "status", description: "查看当前回复模式" },
			];
			const q = prefix.trim().toLowerCase();
			return values.filter((item) => item.value.startsWith(q));
		},
		handler: async (args: string, ctx: ExtensionContext) => {
			const action = (args ?? "").trim().toLowerCase();
			if (action === "simple" || action === "on") {
				enable(ctx);
				return;
			}
			if (action === "off" || action === "normal" || action === "default" || action === "reset") {
				disable(ctx);
				return;
			}
			if (action === "" || action === "status") {
				const detail = state.enabled
					? "已开启：回复较简洁自然，用户消息为亮黄色高对比底色。"
					: "已关闭：使用默认回复风格和原主题配色。";
				ctx.ui.notify(`回复模式：${detail}`, "info");
				return;
			}
			ctx.ui.notify("用法：/respond simple 开启；/respond off 或 /respond normal 关闭；/respond status 查看状态。", "info");
		},
	});
}

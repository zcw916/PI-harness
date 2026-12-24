import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/**
 * Windows-native replacement for the author's notify-alacritty-fallback.ts.
 *
 * The original routed notifications through Kitty OSC 99 (click-to-focus) or
 * notify-send on Hyprland/Alacritty/tmux. This port uses:
 *   - a tiny compiled .NET helper (helpers/windows-focus.exe) that checks
 *     whether this exact console window / foreground process is focused;
 *   - Windows Toast notifications (helpers/windows-toast.ps1 via PowerShell
 *     WinRT) for agent completion, permission prompts and other UI prompts.
 *
 * The pi-notify package is still active. We cancel its notification in
 * "pi-notify:before-notify" and send our own two-line toast only when the
 * terminal is not focused, mirroring the original extension's design.
 */

interface NotifyPayload {
	title?: unknown;
	body?: unknown;
	cancel?: boolean;
}

interface PermissionUiPromptPayload {
	requestId?: unknown;
	surface?: unknown;
	value?: unknown;
	agentName?: unknown;
	request?: {
		toolName?: unknown;
		surface?: unknown;
	};
}

const AGENT_DIR = process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
const FOCUS_EXE = join(AGENT_DIR, "helpers", "windows-focus.exe");
const TOAST_PS1 = join(AGENT_DIR, "helpers", "windows-toast.ps1");

function sanitize(value: unknown, fallback: string, maxLen = 140): string {
	if (typeof value !== "string") return fallback;
	const cleaned = value
		.replace(/[\u0000-\u001f\u007f]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (!cleaned) return fallback;
	return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

/**
 * True when this Pi's terminal window is in the foreground.
 *
 * Works for classic conhost windows (GetConsoleWindow == foreground window)
 * and for Windows Terminal / ConPTY (foreground window process is an ancestor
 * of this Node process). Cannot distinguish tabs inside one Windows Terminal
 * window; in that case it treats the window as focused.
 *
 * If detection fails, we default to "not focused" so notifications are still
 * delivered rather than silently lost.
 */
function isTerminalFocused(): boolean {
	if (!existsSync(FOCUS_EXE)) return false;
	try {
		const out = execFileSync(FOCUS_EXE, [String(process.pid)], {
			encoding: "utf8",
			timeout: 1500,
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		return out === "1";
	} catch {
		return false;
	}
}

function showToast(title: string, body: string): void {
	if (!existsSync(TOAST_PS1)) return;
	const safeTitle = sanitize(title, "Pi", 80);
	const safeBody = sanitize(body, "Ready for input", 160);
	try {
		const child = execFile(
			"powershell.exe",
			["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", TOAST_PS1],
			{
				env: { ...process.env, PI_TOAST_TITLE: safeTitle, PI_TOAST_BODY: safeBody },
				timeout: 8000,
				windowsHide: true,
			},
			() => {
				// Toast failures must never break Pi. The completion notification path is best-effort.
			},
		);
		child.on("error", () => {});
	} catch {
		// ignore
	}
}

export default function windowsNotifyExtension(pi: ExtensionAPI): void {
	let activeCtx: ExtensionContext | undefined;
	let lastPromptNotifyAt = 0;
	let lastPermissionRequestId: string | undefined;

	const sessionTitle = (suffix?: string): string => {
		const name = pi.getSessionName() || (activeCtx?.cwd ? basename(activeCtx.cwd) : "");
		const base = name ? `Pi (${name})` : "Pi";
		return suffix ? `${base} · ${suffix}` : base;
	};

	pi.on("session_start", (_event, ctx) => {
		activeCtx = ctx;
	});

	pi.on("session_switch", (_event, ctx) => {
		activeCtx = ctx;
	});

	pi.on("session_shutdown", () => {
		activeCtx = undefined;
	});

	// 1) Let the focused terminal stay quiet; otherwise replace pi-notify's
	//    default single-line toast with our focus-aware two-line Windows Toast.
	pi.events.on("pi-notify:before-notify", (raw: unknown) => {
		if (typeof raw !== "object" || raw === null) return;
		const notification = raw as NotifyPayload;
		if (notification.cancel) return;

		if (isTerminalFocused()) {
			notification.cancel = true;
			return;
		}

		const title = sanitize(notification.title, "Pi", 80);
		const body = sanitize(notification.body, "Ready for input", 160);
		showToast(title, body);
		notification.cancel = true;
	});

	// 2) Windows Toast when pi-permission-system opens a review prompt.
	pi.events.on("permissions:ui_prompt", (raw: unknown) => {
		if (activeCtx && activeCtx.mode !== "tui") return;
		const payload = (typeof raw === "object" && raw !== null ? raw : {}) as PermissionUiPromptPayload;
		const reqId = typeof payload.requestId === "string" ? payload.requestId : undefined;
		if (reqId && reqId === lastPermissionRequestId) return;
		lastPermissionRequestId = reqId;
		lastPromptNotifyAt = Date.now();

		if (isTerminalFocused()) return;

		const surface = sanitize(payload.request?.toolName ?? payload.surface ?? payload.request?.surface, "tool", 40);
		const value =
			typeof payload.value === "string" && payload.value.trim() ? sanitize(payload.value, "", 100) : "";
		const agent =
			typeof payload.agentName === "string" && payload.agentName.trim()
				? ` (${sanitize(payload.agentName, "", 24)})`
				: "";
		const body = value ? `[${surface}${agent}] ${value}` : `需要确认 ${surface}${agent}`;
		showToast(sessionTitle("权限审查"), body);
	});

	// 3) Windows Toast on other UI prompts such as ask_question or permission dialogs.
	pi.on("ui_prompt_start", (event, ctx) => {
		if (ctx.mode !== "tui") return;
		activeCtx = ctx;
		if (Date.now() - lastPromptNotifyAt < 1200) return;
		if (isTerminalFocused()) return;

		lastPromptNotifyAt = Date.now();
		const titleText = sanitize(event.title, "需要你的输入", 120);
		const isSandboxOrPerm = /^sandbox\b|permission/i.test(titleText);
		showToast(sessionTitle(isSandboxOrPerm ? "权限审查" : "等待确认"), titleText);
	});
}

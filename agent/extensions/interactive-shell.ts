import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

/**
 * Windows-native replacement for the author's tmux-shell.ts extension.
 *
 * Uses a real Windows pseudo console (ConPTY) through @lydell/node-pty and keeps
 * the terminal screen with @xterm/headless. This follows the original tmux
 * workflow much more closely than the first pipe-only port: full-screen TUIs,
 * password prompts, arrow keys and Ctrl+C now work, and `read` returns the
 * rendered terminal screen instead of raw ANSI bytes.
 *
 * The two native packages live in this repository's runtime\node_modules;
 * the launcher resolves paths relative to its own folder, so no system-wide
 * install or hard-coded drive path is required.
 */

const DEFAULT_COLS = 120;
const DEFAULT_ROWS = 36;
const DEFAULT_LINES = 80;
const MAX_LINES = 400;
const MAX_WAIT_MS = 30_000;
const MAX_SESSIONS = 12;
const STABLE_MS = 300;
const POLL_MS = 60;

const TOOL_NAME = "interactive_shell";

const BLOCKED_CMD_PATTERNS = [
	/\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/(?:\s|$)/,
	/\brm\s+-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*\s+\/(?:\s|$)/,
	/\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(?:~|\$HOME)(?:\/|\s|$)/,
	/\bmkfs(?:\.[a-z0-9]+)?\b/,
	/\b(?:shutdown|reboot|poweroff)\b/i,
	/\b(?:Restart-Computer|Stop-Computer)\b/i,
	/\bdiskpart\b/i,
	/\bformat(?:\.com)?\s+[a-zA-Z]:/i,
	/\b(?:rd|rmdir)\s+[^\n]*\/s\b[^\n]*(?:[a-zA-Z]:\\?\s*$|%SystemDrive%\\?\s*$)/i,
];

interface ManagedSession {
	id: string;
	command: string;
	cwd: string;
	startedAt: number;
	ptyProcess: any;
	term: any;
	cols: number;
	rows: number;
	exited: boolean;
	exitCode: number | null;
	exitSignal: number | null;
	spawnError?: string;
	lastDataAt: number;
	pendingWrites: number;
}

function getAgentDir(): string {
	return process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
}

function getHarnessRoot(): string {
	const agentDir = resolve(getAgentDir());
	try {
		// Follow the ~/.pi/agent junction to its real location so the runtime
		// directory can be found even if the wrapper did not set the env var.
		return dirname(realpathSync.native(agentDir));
	} catch {
		return dirname(agentDir);
	}
}

let backend: { pty: any; Terminal: any } | null = null;
let backendError: string | undefined;
try {
	const runtimeRequire = createRequire(join(getHarnessRoot(), "runtime", "package.json"));
	backend = {
		pty: runtimeRequire("@lydell/node-pty"),
		Terminal: runtimeRequire("@xterm/headless").Terminal,
	};
} catch (error) {
	backendError = error instanceof Error ? error.message : String(error);
}

const ToolParams = Type.Object({
	action: Type.Union(
		[
			Type.Literal("start"),
			Type.Literal("send"),
			Type.Literal("read"),
			Type.Literal("list"),
			Type.Literal("kill"),
		],
		{
			description:
				"start: launch a persistent ConPTY terminal session on Windows; send: send text/keys to the terminal; read: capture the rendered terminal screen; list: list managed sessions; kill: terminate the session process tree.",
		},
	),
	command: Type.Optional(
		Type.String({
			description: "Shell command to run (required for action='start', e.g. 'python -i', 'gdb ./a.exe').",
		}),
	),
	name: Type.Optional(
		Type.String({ description: "Optional short session name prefix for action='start'." }),
	),
	cwd: Type.Optional(
		Type.String({ description: "Working directory for action='start' (defaults to Pi's current cwd)." }),
	),
	sessionId: Type.Optional(
		Type.String({ description: "Session ID returned by action='start' (required for send, read, kill)." }),
	),
	input: Type.Optional(
		Type.String({ description: "Literal text to send to the session (for action='send')." }),
	),
	submit: Type.Optional(
		Type.Boolean({
			description: "Press Enter after sending input (default: true when input is provided).",
		}),
	),
	keys: Type.Optional(
		Type.Array(Type.String(), {
			description:
				"Terminal key names to send: Enter, Escape, Tab, Space, BSpace, Up/Down/Left/Right, Home/End, PageUp/PageDown, C-a..C-z. Ctrl+C (C-c) is delivered by ConPTY as a real terminal interrupt.",
		}),
	),
	waitMs: Type.Optional(
		Type.Number({
			description: "Milliseconds to wait for output after start/send (default: 1000 for start, 800 for send; max 30000).",
		}),
	),
	waitFor: Type.Optional(
		Type.String({
			description: "Optional regex/substring to wait for in the rendered terminal output (e.g. 'pwndbg>' or '>>>').",
		}),
	),
	lines: Type.Optional(
		Type.Number({ description: "Number of rendered terminal lines to return (default: 80, max: 400)." }),
	),
	cols: Type.Optional(Type.Number({ description: "Terminal width in columns (default: 120). May also be sent with action='send' to resize." })),
	rows: Type.Optional(Type.Number({ description: "Terminal height in rows (default: 36). May also be sent with action='send' to resize." })),
});

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolveSleep) => {
		if (signal?.aborted || ms <= 0) {
			resolveSleep();
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			resolveSleep();
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolveSleep();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function sanitizeSessionName(raw: string | undefined): string {
	const suffix = randomBytes(3).toString("hex");
	if (!raw?.trim()) return `sh-${suffix}`;
	const clean = raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 20);
	return clean ? `${clean}-${suffix}` : `sh-${suffix}`;
}

function isValidSessionId(id: string): boolean {
	return /^[a-z0-9][a-z0-9_-]{1,36}$/i.test(id);
}

function formatDuration(ms: number): string {
	const sec = Math.max(0, Math.floor(ms / 1000));
	if (sec < 60) return `${sec}s`;
	const m = Math.floor(sec / 60);
	const s = sec % 60;
	return `${m}m${s}s`;
}

function findGitBash(): string | null {
	const env = process.env;
	const candidates: string[] = [];
	for (const value of [env.PI_WINDOWS_BASH, env.PI_GIT_BASH]) {
		if (value?.trim()) candidates.push(value.trim().replace(/^"|"$/g, ""));
	}
	if (env.ProgramFiles) candidates.push(join(env.ProgramFiles, "Git", "bin", "bash.exe"));
	if (env["ProgramFiles(x86)"]) candidates.push(join(env["ProgramFiles(x86)"], "Git", "bin", "bash.exe"));
	if (env.LOCALAPPDATA) candidates.push(join(env.LOCALAPPDATA, "Programs", "Git", "bin", "bash.exe"));

	// Pi follows the git.exe on PATH to find Git Bash; do the same here.
	for (const rawDir of (env.PATH ?? env.Path ?? "").split(delimiter)) {
		const dir = rawDir.trim().replace(/^"|"$/g, "");
		if (!dir) continue;
		const gitExe = join(dir, "git.exe");
		if (!existsSync(gitExe)) continue;
		const root = dirname(dir); // <root>\cmd -> <root>
		candidates.push(join(root, "bin", "bash.exe"), join(root, "usr", "bin", "bash.exe"));
	}
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	return null;
}

function commandForShell(cmd: string, bashPath: string | null): { exe: string; args: string[] } {
	if (bashPath) {
		return { exe: bashPath, args: ["--noprofile", "--norc", "-c", cmd] };
	}
	return { exe: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", cmd] };
}

function keyToBytes(key: string): string | null {
	const named: Record<string, string> = {
		Enter: "\r",
		Escape: "\u001b",
		Tab: "\t",
		Space: " ",
		BSpace: "\u007f",
		Backspace: "\u007f",
		Up: "\u001b[A",
		Down: "\u001b[B",
		Right: "\u001b[C",
		Left: "\u001b[D",
		Home: "\u001b[H",
		End: "\u001b[F",
		PageUp: "\u001b[5~",
		PageDown: "\u001b[6~",
	};
	if (key in named) return named[key];
	const ctrl = /^C-([a-z])$/i.exec(key);
	if (ctrl) return String.fromCharCode(ctrl[1].toUpperCase().charCodeAt(0) - 64);
	return null;
}

function captureScreen(session: ManagedSession, maxLines: number): string {
	try {
		const buffer = session.term.buffer.active;
		const lines: string[] = [];
		for (let i = 0; i < buffer.length; i++) {
			const line = buffer.getLine(i);
			lines.push(line ? line.translateToString(true) : "");
		}
		while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
		const limit = Math.max(10, Math.min(MAX_LINES, Math.round(maxLines)));
		return lines.slice(-limit).join("\n");
	} catch {
		return "";
	}
}

function statusText(session: ManagedSession): string {
	if (!session.exited) return "running";
	if (session.spawnError) return `spawn failed: ${session.spawnError}`;
	if (session.exitSignal !== null) return `exited (signal ${session.exitSignal})`;
	return `exited (code ${session.exitCode ?? "?"})`;
}

function killSession(session: ManagedSession): void {
	if (!session.exited) {
		const pid = session.ptyProcess?.pid;
		if (Number.isInteger(pid) && pid > 1) {
			try {
				spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
					windowsHide: true,
					stdio: "ignore",
					timeout: 5000,
				});
			} catch {
				// fall through to ptyProcess.kill()
			}
		}
		try {
			session.ptyProcess?.kill();
		} catch {
			// already gone
		}
	}
	session.exited = true;
	try {
		session.term?.dispose();
	} catch {
		// already disposed
	}
}

function waitForOutput(
	session: ManagedSession,
	waitMs: number,
	waitFor: string | undefined,
	maxLines: number,
	signal?: AbortSignal,
): Promise<{ output: string; matched: boolean }> {
	const boundedWait = Math.max(0, Math.min(MAX_WAIT_MS, Math.round(waitMs)));
	const startedAt = Date.now();
	let regex: RegExp | undefined;
	if (waitFor) {
		try {
			regex = new RegExp(waitFor, "m");
		} catch {
			// Invalid regex falls back to literal substring check.
		}
	}
	const matches = (text: string): boolean => {
		if (!waitFor) return false;
		return regex ? regex.test(text) : text.includes(waitFor);
	};

	const poll = async () => {
		while (true) {
			const text = captureScreen(session, maxLines);
			if (waitFor && matches(text)) {
				return { output: text, matched: true };
			}
			if (session.exited && session.pendingWrites === 0) {
				await sleep(60, signal);
				const finalText = captureScreen(session, maxLines);
				return { output: finalText, matched: matches(finalText) };
			}
			const elapsed = Date.now() - startedAt;
			if (elapsed >= boundedWait || signal?.aborted) {
				return { output: text, matched: matches(text) };
			}
			if (
				!waitFor &&
				boundedWait > 0 &&
				session.pendingWrites === 0 &&
				(text.length > 0 || session.lastDataAt > startedAt) &&
				Date.now() - session.lastDataAt >= STABLE_MS
			) {
				return { output: text, matched: false };
			}
			await sleep(Math.min(POLL_MS, Math.max(1, boundedWait - elapsed)), signal);
		}
	};

	if (boundedWait === 0) {
		const text = captureScreen(session, maxLines);
		return Promise.resolve({ output: text, matched: matches(text) });
	}
	return poll();
}

export default function windowsInteractiveShell(pi: ExtensionAPI): void {
	const sessions = new Map<string, ManagedSession>();

	function cleanupAll(): void {
		for (const session of sessions.values()) killSession(session);
		sessions.clear();
	}

	pi.on("session_shutdown", async () => {
		cleanupAll();
	});

	pi.registerTool({
		name: TOOL_NAME,
		label: "Interactive Shell",
		description:
			"Run and drive persistent interactive PTY sessions on Windows (ConPTY) inline without opening a fullscreen overlay. Sessions stay alive across tool calls until explicitly killed or Pi exits. Supports full-screen TUIs, Python/Node REPLs, ssh, password prompts and interactive CLIs. Use action='start' to launch, 'send' to type input/keys, 'read' to capture the rendered terminal screen, 'list' to see sessions, and 'kill' to clean up when finished. Ctrl+C is delivered as a real terminal interrupt by ConPTY.",
		parameters: ToolParams,
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const maxLines = params.lines ?? DEFAULT_LINES;

			if (!backend) {
				return {
					content: [
						{
							type: "text",
							text: `Windows ConPTY backend is unavailable (${backendError ?? "unknown error"}). Expected packages are in ${join(getHarnessRoot(), "runtime", "node_modules")} (@lydell/node-pty, @xterm/headless). Reinstall the harness runtime dependency or restore the backup in install-state/backups/20261221-pre-conpty/.`,
						},
					],
					isError: true,
				};
			}
			const pty = backend.pty;
			const Terminal = backend.Terminal;

			if (params.action === "list") {
				if (sessions.size === 0) {
					return {
						content: [{ type: "text", text: "No active interactive_shell sessions." }],
						details: { sessions: [] },
					};
				}
				const rows: string[] = [];
				const detailsList: Array<Record<string, unknown>> = [];
				for (const sess of sessions.values()) {
					const statusLabel = statusText(sess);
					const age = formatDuration(Date.now() - sess.startedAt);
					rows.push(`${sess.id}  [${statusLabel}, ${age}]  ${sess.command}`);
					detailsList.push({
						id: sess.id,
						command: sess.command,
						cwd: sess.cwd,
						startedAt: sess.startedAt,
						status: statusLabel,
						exitCode: sess.exitCode,
					});
				}
				return {
					content: [{ type: "text", text: rows.join("\n") }],
					details: { sessions: detailsList },
				};
			}

			if (params.action === "start") {
				const cmd = params.command?.trim();
				if (!cmd) {
					return {
						content: [{ type: "text", text: "Error: 'command' is required for action='start'." }],
						isError: true,
					};
				}
				for (const pat of BLOCKED_CMD_PATTERNS) {
					if (pat.test(cmd)) {
						return {
							content: [{ type: "text", text: `Blocked destructive command in interactive_shell: ${cmd}` }],
							isError: true,
						};
					}
				}
				if (sessions.size >= MAX_SESSIONS) {
					return {
						content: [
							{
								type: "text",
								text: `Too many active interactive_shell sessions (max ${MAX_SESSIONS}). Kill an existing session first.`,
							},
						],
						isError: true,
					};
				}

				const id = sanitizeSessionName(params.name);
				const cwd = params.cwd?.trim() ? resolve(ctx.cwd, params.cwd.trim()) : ctx.cwd;
				const cols = Math.max(40, Math.min(240, Math.round(params.cols ?? DEFAULT_COLS)));
				const rows = Math.max(12, Math.min(100, Math.round(params.rows ?? DEFAULT_ROWS)));
				const bashPath = process.platform === "win32" ? findGitBash() : null;
				const { exe, args } = commandForShell(cmd, bashPath);
				const env: NodeJS.ProcessEnv = { ...process.env };
				env.TERM = "xterm-256color";
				env.COLORTERM = env.COLORTERM ?? "truecolor";
				if (bashPath) env.PYTHONUNBUFFERED = env.PYTHONUNBUFFERED ?? "1";

				let ptyProcess: any;
				let term: any;
				try {
					term = new Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
					ptyProcess = pty.spawn(exe, args, {
						name: "xterm-256color",
						cols,
						rows,
						cwd,
						env,
					});
				} catch (error) {
					try {
						term?.dispose();
					} catch {
						// ignore
					}
					return {
						content: [
							{
								type: "text",
								text: `Failed to start ConPTY session: ${error instanceof Error ? error.message : String(error)}`,
							},
						],
						isError: true,
					};
				}

				const session: ManagedSession = {
					id,
					command: cmd,
					cwd,
					startedAt: Date.now(),
					ptyProcess,
					term,
					cols,
					rows,
					exited: false,
					exitCode: null,
					exitSignal: null,
					lastDataAt: Date.now(),
					pendingWrites: 0,
				};
				ptyProcess.onData((data: string) => {
					session.lastDataAt = Date.now();
					session.pendingWrites++;
					try {
						term.write(data, () => {
							session.pendingWrites = Math.max(0, session.pendingWrites - 1);
							session.lastDataAt = Date.now();
						});
					} catch {
						session.pendingWrites = Math.max(0, session.pendingWrites - 1);
					}
				});
				ptyProcess.onExit((event: { exitCode?: number; signal?: number }) => {
					session.exited = true;
					session.exitCode = typeof event?.exitCode === "number" ? event.exitCode : null;
					session.exitSignal = typeof event?.signal === "number" ? event.signal : null;
					session.lastDataAt = Date.now();
				});
				sessions.set(id, session);

				const waitMs = params.waitMs ?? (params.waitFor ? 8000 : 1200);
				const { output, matched } = await waitForOutput(session, waitMs, params.waitFor, maxLines, signal);
				const header = `[sessionId=${id} | status=${statusText(session)}${params.waitFor ? ` | matched=${matched}` : ""}]`;
				return {
					content: [{ type: "text", text: `${header}\n${output || "(no output yet)"}` }],
					details: { sessionId: id, status: statusText(session), exitCode: session.exitCode, matched },
				};
			}

			// Actions requiring sessionId: send, read, kill
			const id = params.sessionId?.trim();
			if (!id || !isValidSessionId(id) || !sessions.has(id)) {
				const activeIds = [...sessions.keys()].join(", ") || "none";
				return {
					content: [{ type: "text", text: `Session '${id ?? ""}' not found. Active sessions: ${activeIds}` }],
					isError: true,
				};
			}
			const session = sessions.get(id)!;

			if (params.action === "kill") {
				killSession(session);
				sessions.delete(id);
				return {
					content: [{ type: "text", text: `Killed session ${id}.` }],
					details: { sessionId: id, killed: true },
				};
			}

			if (params.action === "read") {
				const waitMs = params.waitMs ?? (params.waitFor ? 5000 : 0);
				const { output, matched } = await waitForOutput(session, waitMs, params.waitFor, maxLines, signal);
				const header = `[sessionId=${id} | status=${statusText(session)}${params.waitFor ? ` | matched=${matched}` : ""}]`;
				return {
					content: [{ type: "text", text: `${header}\n${output || "(empty)"}` }],
					details: { sessionId: id, status: statusText(session), exitCode: session.exitCode, matched },
				};
			}

			// action === "send"
			if (session.exited) {
				const tail = captureScreen(session, maxLines);
				return {
					content: [
						{
							type: "text",
							text: `Session ${id} already ${statusText(session)}. Last output:\n${tail || "(empty)"}`,
						},
					],
					isError: true,
				};
			}

			if (params.cols !== undefined || params.rows !== undefined) {
				const newCols = Math.max(40, Math.min(240, Math.round(params.cols ?? session.cols)));
				const newRows = Math.max(12, Math.min(100, Math.round(params.rows ?? session.rows)));
				if (newCols !== session.cols || newRows !== session.rows) {
					session.cols = newCols;
					session.rows = newRows;
					try {
						session.term.resize(newCols, newRows);
						session.ptyProcess.resize(newCols, newRows);
					} catch {
						// A process that already exited can reject a resize.
					}
				}
			}

			try {
				if (params.input !== undefined && params.input.length > 0) {
					if (BLOCKED_CMD_PATTERNS.some((re) => re.test(params.input!))) {
						return {
							content: [
								{
									type: "text",
									text: "Refused to send potentially destructive input in interactive_shell.",
								},
							],
							isError: true,
						};
					}
					session.ptyProcess.write(params.input);
					if (params.submit !== false) session.ptyProcess.write("\r");
				} else if (params.submit === true) {
					session.ptyProcess.write("\r");
				}
				if (params.keys && params.keys.length > 0) {
					for (const key of params.keys) {
						const bytes = keyToBytes(key);
						if (bytes === null) {
							return {
								content: [
									{
										type: "text",
										text: `Unsupported key '${key}' in interactive_shell. Supported: Enter, Escape, Tab, Space, BSpace, arrows, Home/End, PageUp/PageDown, C-a..C-z.`,
									},
								],
								isError: true,
							};
						}
						session.ptyProcess.write(bytes);
					}
				}
			} catch (error) {
				return {
					content: [
						{ type: "text", text: `Failed to send input: ${error instanceof Error ? error.message : String(error)}` },
					],
					isError: true,
				};
			}

			const waitMs = params.waitMs ?? (params.waitFor ? 8000 : 800);
			const { output, matched } = await waitForOutput(session, waitMs, params.waitFor, maxLines, signal);
			const header = `[sessionId=${id} | status=${statusText(session)}${params.waitFor ? ` | matched=${matched}` : ""}]`;
			return {
				content: [{ type: "text", text: `${header}\n${output || "(no output)"}` }],
				details: { sessionId: id, status: statusText(session), exitCode: session.exitCode, matched },
			};
		},
	});

	pi.registerCommand("shells", {
		description: "List or kill active interactive_shell ConPTY sessions",
		handler: async (_args, ctx: ExtensionContext) => {
			if (ctx.mode !== "tui") return;
			if (sessions.size === 0) {
				ctx.ui.notify("No active interactive_shell sessions", "info");
				return;
			}
			const list = [...sessions.values()];
			const labels: string[] = [];
			for (const s of list) {
				labels.push(`${s.id} [${statusText(s)}, ${formatDuration(Date.now() - s.startedAt)}] ${s.command}`);
			}
			labels.push("Kill ALL sessions");
			const picked = await ctx.ui.select("Interactive Shell Sessions (select to kill)", labels);
			if (!picked) return;
			if (picked === "Kill ALL sessions") {
				cleanupAll();
				ctx.ui.notify("Killed all interactive_shell sessions", "info");
				return;
			}
			const idx = labels.indexOf(picked);
			const target = list[idx];
			if (!target) return;
			const action = await ctx.ui.select(`Session ${target.id}`, ["Kill session"]);
			if (action === "Kill session") {
				killSession(target);
				sessions.delete(target.id);
				ctx.ui.notify(`Killed session ${target.id}`, "info");
			}
		},
	});
}

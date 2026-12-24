import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/**
 * Keep the newest user prompt anchored at the top of the fullscreen transcript
 * instead of letting the viewport run at the very bottom while the reply grows.
 *
 * Flow:
 *   1. When an interactive prompt is submitted, jump to the end so the new
 *      prompt is immediately visible (this also handles sending while scrolled
 *      up in history).
 *   2. Wait until enough reply content exists below that prompt to fill the
 *      viewport, then scroll exactly to the OSC-133 prompt-start row with
 *      follow disabled. The prompt stays at the top while content streams in.
 *   3. If the whole exchange fits on screen, no top-anchor is needed; if the
 *      user scrolls manually while we wait, respect that and cancel.
 *
 * This is UI-only and does not alter prompts, model output, or stored messages.
 */

const WIDGET_KEY = "prompt-anchor-probe";
const POLL_MS = 60;
const MAX_WAIT_MS = 3 * 60 * 1000;
const PROMPT_START_RE = /^\x1b\]133;A(?:\x07|\x1b\\)/;
const ANSI_BACKGROUND_RE = /\x1b\[48(?:;[0-9]+)*m/;

interface ScrollViewLike {
	scrollTop: number;
	isFollowingEnd?: boolean;
	followingEnd?: boolean;
	viewportHeight: number;
	contentHeight: number;
	scrollTo(scrollTop: number, options?: { disableFollow?: boolean }): void;
}

interface ViewportTuiLike {
	getPrimaryScrollView?: () => ScrollViewLike | undefined;
	currentLayout?: unknown;
	scrollToBottom?: () => void;
	requestRender?: () => void;
	requestViewRender?: () => void;
}

interface BoxLike {
	scrollView?: unknown;
	scrollContentLines?: string[];
	children?: BoxLike[];
}

interface PendingAnchor {
	baselineCount: number;
	baselineLastRow: number;
	armedAt: number;
	sawNewPrompt?: boolean;
	timer?: ReturnType<typeof setInterval>;
}

function getScrollView(tui: ViewportTuiLike | undefined): ScrollViewLike | undefined {
	if (!tui || typeof tui.getPrimaryScrollView !== "function") return undefined;
	try {
		return tui.getPrimaryScrollView();
	} catch {
		return undefined;
	}
}

function findScrollBox(box: unknown, scrollView: ScrollViewLike): BoxLike | undefined {
	if (!box || typeof box !== "object") return undefined;
	const current = box as BoxLike;
	if (current.scrollView === scrollView) return current;
	if (!Array.isArray(current.children)) return undefined;
	for (const child of current.children) {
		const found = findScrollBox(child, scrollView);
		if (found) return found;
	}
	return undefined;
}

/**
 * Rows in the full transcript that start a user message.
 *
 * Pi marks both user and assistant zones with OSC 133;A. A real user message
 * starts a background-colored padding row (its userMessageBg), while an
 * assistant zone begins with the bare marker and no background. Filtering by
 * that background avoids mistaking the assistant's first row for the prompt.
 */
export function findPromptRows(tui: ViewportTuiLike | undefined): number[] | undefined {
	const scrollView = getScrollView(tui);
	if (!scrollView || !tui) return undefined;
	const frame = tui.currentLayout as { root?: unknown } | undefined;
	const box = findScrollBox(frame?.root ?? frame, scrollView);
	const lines = box?.scrollContentLines;
	if (!Array.isArray(lines)) return undefined;
	const rows: number[] = [];
	for (let row = 0; row < lines.length; row++) {
		const line = lines[row] ?? "";
		if (!PROMPT_START_RE.test(line)) continue;
		const afterMarker = line.replace(PROMPT_START_RE, "");
		if (ANSI_BACKGROUND_RE.test(afterMarker)) rows.push(row);
	}
	return rows;
}

function isFollowingEnd(scrollView: ScrollViewLike): boolean {
	if (typeof scrollView.isFollowingEnd === "boolean") return scrollView.isFollowingEnd;
	return scrollView.followingEnd === true;
}

function requestPaint(tui: ViewportTuiLike): void {
	try {
		if (typeof tui.requestViewRender === "function") tui.requestViewRender();
		else if (typeof tui.requestRender === "function") tui.requestRender();
	} catch {
		// Rendering is owned by the host; a failed nudge is harmless.
	}
}

/**
 * Try to anchor at `promptRow`. Returns true when the viewport was changed or
 * is already anchored there; false means more content is needed below it.
 */
export function tryAnchorAtPrompt(tui: ViewportTuiLike | undefined, promptRow: number): boolean {
	const scrollView = getScrollView(tui);
	if (!scrollView || !tui) return false;
	if (!Number.isFinite(promptRow) || promptRow < 0) return false;
	const viewportHeight = Math.max(0, Math.floor(scrollView.viewportHeight ?? 0));
	const contentHeight = Math.max(0, Math.floor(scrollView.contentHeight ?? 0));
	if (viewportHeight <= 0 || contentHeight <= 0) return false;
	const maxScrollTop = Math.max(0, contentHeight - viewportHeight);
	if (promptRow > maxScrollTop) return false;
	const alreadyAnchored =
		!isFollowingEnd(scrollView) && scrollView.scrollTop === promptRow;
	if (alreadyAnchored) return true;
	scrollView.scrollTo(promptRow, { disableFollow: true });
	requestPaint(tui);
	return scrollView.scrollTop === promptRow && !isFollowingEnd(scrollView);
}

export default function promptAnchorExtension(pi: ExtensionAPI): void {
	let activeTui: ViewportTuiLike | undefined;
	let pending: PendingAnchor | undefined;

	const stopPolling = (): void => {
		if (pending?.timer) clearInterval(pending.timer);
		pending = undefined;
	};

	const poll = (): void => {
		const current = pending;
		if (!current) return;
		if (Date.now() - current.armedAt > MAX_WAIT_MS) {
			stopPolling();
			return;
		}
		const tui = activeTui;
		const rows = findPromptRows(tui);
		const scrollView = getScrollView(tui);
		if (!tui || !rows || !scrollView) return;
		const scrollHeight = Math.max(0, Math.floor(scrollView.contentHeight ?? 0));
		if (scrollHeight <= 0) return;

		let targetRow = -1;
		// A new prompt appends a row (and may also reflow older rows slightly).
		const newest = rows.length ? rows[rows.length - 1]! : -1;
		if (rows.length > current.baselineCount || newest > current.baselineLastRow) {
			targetRow = newest;
			current.sawNewPrompt = true;
		}
		if (targetRow < 0) return;

		// Following the end is the expected state right after arming. If the user
		// scrolled away while waiting, do not fight their manual scroll position.
		if (!isFollowingEnd(scrollView)) {
			stopPolling();
			return;
		}
		if (tryAnchorAtPrompt(tui, targetRow)) stopPolling();
	};

	const armForNextPrompt = (): void => {
		const tui = activeTui;
		const rows = findPromptRows(tui);
		stopPolling();
		if (!tui || !rows) return;
		const scrollView = getScrollView(tui);
		if (!scrollView) return;
		// Bring the newly submitted prompt into view immediately, including when
		// the user sent it while reading older history. The normal follow=end
		// behavior then keeps streaming until there is enough room to top-anchor.
		if (typeof tui.scrollToBottom === "function") tui.scrollToBottom();
		else scrollView.scrollTo(Number.MAX_SAFE_INTEGER);
		requestPaint(tui);

		const state: PendingAnchor = {
			baselineCount: rows.length,
			baselineLastRow: rows.length ? rows[rows.length - 1]! : -1,
			armedAt: Date.now(),
		};
		pending = state;
		state.timer = setInterval(poll, POLL_MS);
		(state.timer as unknown as { unref?: () => void }).unref?.();
	};

	const attachProbe = (ctx: ExtensionContext): void => {
		if (ctx.mode !== "tui") return;
		ctx.ui.setWidget(WIDGET_KEY, (tui) => {
			const host = tui as unknown as ViewportTuiLike;
			activeTui = host;
			return {
				render: () => [],
				invalidate: () => {},
				dispose: () => {
					if (activeTui === host) activeTui = undefined;
				},
			};
		});
	};

	pi.on("session_start", async (_event, ctx) => {
		stopPolling();
		activeTui = undefined;
		attachProbe(ctx);
	});

	pi.on("input", async (event) => {
		if (event.source !== "interactive") return;
		const text = typeof event.text === "string" ? event.text.trimStart() : "";
		const hasImages = Array.isArray(event.images) && event.images.length > 0;
		if ((!text && !hasImages) || text.startsWith("!")) return;
		armForNextPrompt();
	});

	pi.on("agent_end", async () => {
		// A short exchange that fits on one screen never reaches the top-anchor
		// condition. Stop polling when the turn is over; all content is visible.
		// If the submitted prompt is not in the transcript yet, it is a queued
		// follow-up; keep waiting for the next turn to render it.
		if (pending?.sawNewPrompt) stopPolling();
	});

	pi.on("session_shutdown", async () => {
		stopPolling();
		activeTui = undefined;
	});
}

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/**
 * Windows-native companion to upstream tmux-kitty-images.ts.
 *
 * Upstream's smart image paste has two separable parts:
 *   1. boxed-editor.ts turns a pasted local image path into an [Image #N]
 *      placeholder and records the path in a process-global registry.
 *   2. tmux-kitty-images.ts resolves those placeholders when a prompt is
 *      submitted and attaches the referenced image bytes to the model input.
 *
 * Only the second part is reproduced here. It is terminal-independent and
 * works in Windows Terminal through Pi's input hook. Kitty/tmux graphics
 * thumbnails are intentionally not emulated on Windows: Windows Terminal does
 * not implement Kitty's Unicode placeholder protocol. Image attachments still
 * reach image-capable models (and text-only models receive the local paths).
 */

const IMAGE_REGISTRY_SYM = Symbol.for("pi.pasted-image-registry.v1");
const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const IMAGE_TOKEN_RE = /\[Image #(\d+)\]/g;
const IMAGE_EXT_TO_MIME: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
};

// Absolute or explicitly relative image paths. Compared with upstream this
// also recognizes Windows drive-letter and UNC paths, backslash-relative
// paths, and backslash home shortcuts.
const IMAGE_PATH_RE =
	/(?:^|[\s"'(\[=，。：；（）【】])(@?(?:[A-Za-z]:[\\/]|\\\\|\/|~[\\/]|\.\/|\.\.\/|\.\\|\.\.\\)[^\s"'<>()[\]，。：；（）【】]+\.(?:png|jpe?g|webp|gif))(?=$|[\s"',;.)\]，。：；（）【】])/gi;
const FILE_URI_IMAGE_RE = /file:\/\/[^\s"'<>()[\]，。：；（）【】]+\.(?:png|jpe?g|webp|gif)/gi;

interface PastedImageEntry {
	id: number;
	path: string;
	mimeType: string;
	filename: string;
}

interface PastedImageRegistry {
	nextId: number;
	active: Map<number, PastedImageEntry>;
	submitted: Map<number, PastedImageEntry>;
	listeners: Set<() => void>;
}

export interface LocalImageItem {
	data: string;
	mimeType: string;
	filename?: string;
	labelId?: number;
}

function getImageRegistry(): PastedImageRegistry {
	const g = globalThis as Record<symbol, unknown>;
	let reg = g[IMAGE_REGISTRY_SYM] as PastedImageRegistry | undefined;
	if (!reg) {
		reg = { nextId: 1, active: new Map(), submitted: new Map(), listeners: new Set() };
		g[IMAGE_REGISTRY_SYM] = reg;
	} else if (!reg.listeners) {
		reg.listeners = new Set();
	}
	return reg;
}

function lookupPastedImage(id: number): PastedImageEntry | undefined {
	const reg = getImageRegistry();
	return reg.submitted.get(id) ?? reg.active.get(id);
}

export function normalizeImageFileUris(text: string): string {
	if (!text.includes("file://")) return text;
	return text.replace(FILE_URI_IMAGE_RE, (uri) => {
		try {
			const localPath = fileURLToPath(uri);
			return existsSync(localPath) ? localPath : uri;
		} catch {
			return uri;
		}
	});
}

export function resolveInlineImagePath(raw: string, cwd: string): string {
	let cleaned = raw.trim();
	if (cleaned.startsWith("@")) cleaned = cleaned.slice(1);
	if (cleaned === "~") return homedir();
	if (cleaned.startsWith("~/") || cleaned.startsWith("~\\")) return resolve(homedir(), cleaned.slice(2));
	return isAbsolute(cleaned) ? cleaned : resolve(cwd, cleaned);
}

function pathKey(fullPath: string): string {
	return process.platform === "win32" ? fullPath.toLowerCase() : fullPath;
}

export function readLocalImageItem(fullPath: string): LocalImageItem | null {
	const mimeType = IMAGE_EXT_TO_MIME[extname(fullPath).toLowerCase()];
	if (!mimeType || !existsSync(fullPath)) return null;
	try {
		const st = statSync(fullPath);
		if (!st.isFile() || st.size === 0 || st.size > MAX_IMAGE_BYTES) return null;
		return { data: readFileSync(fullPath).toString("base64"), mimeType, filename: fullPath };
	} catch {
		return null;
	}
}

export function extractImageTokensFromPrompt(prompt: string): LocalImageItem[] {
	if (!prompt.includes("[Image #")) return [];
	const items: LocalImageItem[] = [];
	const seen = new Set<string>();
	IMAGE_TOKEN_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = IMAGE_TOKEN_RE.exec(prompt)) !== null) {
		if (items.length >= MAX_IMAGES) break;
		const id = Number(match[1]);
		const entry = lookupPastedImage(id);
		if (!entry || seen.has(pathKey(entry.path))) continue;
		seen.add(pathKey(entry.path));
		const item = readLocalImageItem(entry.path);
		if (item) items.push({ ...item, labelId: id });
	}
	return items;
}

export function expandImageTokensToPaths(prompt: string): string {
	if (!prompt.includes("[Image #")) return prompt;
	return prompt.replace(IMAGE_TOKEN_RE, (full, idStr: string) => {
		const entry = lookupPastedImage(Number(idStr));
		return entry ? entry.path : full;
	});
}

export function extractImageFilesFromPrompt(prompt: string, cwd: string): LocalImageItem[] {
	const items: LocalImageItem[] = [];
	const seen = new Set<string>();
	IMAGE_PATH_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = IMAGE_PATH_RE.exec(prompt)) !== null) {
		if (items.length >= MAX_IMAGES) break;
		const candidate = match[1];
		if (!candidate || /^https?:\/\//i.test(candidate)) continue;
		const fullPath = resolveInlineImagePath(candidate, cwd);
		const key = pathKey(fullPath);
		if (seen.has(key)) continue;
		seen.add(key);
		const item = readLocalImageItem(fullPath);
		if (item) items.push(item);
	}
	return items;
}

export default function windowsImagesExtension(pi: ExtensionAPI): void {
	pi.on("input", async (event, ctx: ExtensionContext) => {
		if (event.source === "extension" || typeof event.text !== "string") return;

		const normalizedText = normalizeImageFileUris(event.text);
		const modelInput = (ctx.model as { input?: readonly string[] } | undefined)?.input;
		const supportsImages = Array.isArray(modelInput) && modelInput.includes("image");

		// Text-only models cannot consume image blocks. Give them readable paths
		// instead of leaving opaque [Image #N] placeholders in the prompt.
		if (!supportsImages) {
			const fallbackText = expandImageTokensToPaths(normalizedText);
			if (fallbackText === event.text) return;
			return { action: "transform", text: fallbackText, images: event.images };
		}

		const tokenItems = extractImageTokensFromPrompt(normalizedText);
		const pathItems = extractImageFilesFromPrompt(normalizedText, ctx.cwd);
		const combined: LocalImageItem[] = [];
		const seenPaths = new Set<string>();
		for (const item of [...tokenItems, ...pathItems]) {
			if (combined.length >= MAX_IMAGES) break;
			if (item.filename) {
				const key = pathKey(item.filename);
				if (seenPaths.has(key)) continue;
				seenPaths.add(key);
			}
			combined.push(item);
		}

		const textChanged = normalizedText !== event.text;
		if (combined.length === 0) {
			if (!textChanged) return;
			return { action: "transform", text: normalizedText, images: event.images };
		}

		const existingImages: Array<{ type: "image"; data: string; mimeType: string }> = Array.isArray(event.images)
			? [...event.images]
			: [];
		const existingData = new Set(existingImages.map((img) => img.data));
		let added = 0;
		for (const item of combined) {
			if (existingImages.length >= MAX_IMAGES) break;
			if (existingData.has(item.data)) continue;
			existingData.add(item.data);
			existingImages.push({ type: "image", data: item.data, mimeType: item.mimeType });
			added++;
		}

		if (added === 0 && !textChanged) return;
		return { action: "transform", text: normalizedText, images: existingImages };
	});
}

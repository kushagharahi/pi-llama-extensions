import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import fs from "node:fs";
import path from "node:path";

const LOG_FILE = "/tmp/llama-cpp-slots.log";
const DEBUG = process.env.LLAMA_CPP_SLOTS_DEBUG === "1";

const MAX_SAVED_SLOTS = 5;
const MIN_CONTEXT_TOKENS_FOR_SAVE = 1024;
// 90s: in Router Mode, restore autoloads the child model on demand (cold load + restore).
const SLOT_OP_TIMEOUT_MS = 90_000;

function log(...args: unknown[]) {
	if (!DEBUG) return;
	try {
		fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] [llama-cpp-slots] ${args.map(String).join(" ")}\n`);
	} catch {
		// logging must never break the session
	}
}

function isLlamaProvider(provider: string | undefined): boolean {
	return provider === "llama.cpp" || provider === "llama-cpp";
}

function sanitizeForFilename(value: string): string {
	return value.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function resolveRootUrl(ctx: ExtensionContext): string {
	let base = ctx.model?.baseUrl ?? process.env.LLAMA_BASE_URL ?? "http://127.0.0.1:8080";
	base = base.replace(/\/v1\/?$/, "").replace(/\/+$/, "");
	return base || "http://127.0.0.1:8080";
}

function slotHeaders(): Record<string, string> {
	const headers: Record<string, string> = { "Content-Type": "application/json" };
	if (process.env.LLAMA_API_KEY) {
		headers["Authorization"] = `Bearer ${process.env.LLAMA_API_KEY}`;
	}
	return headers;
}

function slotFilename(ctx: ExtensionContext): string {
	const sessionId = sanitizeForFilename(ctx.sessionManager.getSessionId());
	const modelId = sanitizeForFilename(ctx.model?.id ?? "unknown-model");
	return `pi-${sessionId}__${modelId}.bin`;
}

function slotCacheDir(ctx: ExtensionContext): string {
	return process.env.LLAMA_SLOT_CACHE_DIR || path.resolve(ctx.cwd, ".slot-cache");
}

interface SlotResponse {
	n_saved?: number;
	n_restored?: number;
	read_mb?: number;
	write_mb?: number;
	timings?: Record<string, number>;
}

async function slotAction(
	rootUrl: string,
	action: "save" | "restore" | "erase",
	modelId: string,
	filename: string,
): Promise<SlotResponse> {
	const res = await fetch(`${rootUrl}/slots/0?action=${action}`, {
		method: "POST",
		headers: slotHeaders(),
		body: JSON.stringify({ model: modelId, filename }),
		signal: AbortSignal.timeout(SLOT_OP_TIMEOUT_MS),
	});
	if (!res.ok) {
		throw new Error(`HTTP ${res.status} on /slots/0?action=${action}: ${(await res.text()).slice(0, 200)}`);
	}
	return (await res.json().catch(() => ({}))) as SlotResponse;
}

function fmtMiB(mb: number | undefined): string {
	return mb != null ? `${mb.toFixed(1)} MiB` : "?";
}

function pruneOldSlots(cacheDir: string): void {
	try {
		if (!fs.existsSync(cacheDir)) return;
		const files = fs
			.readdirSync(cacheDir)
			.filter((name) => name.startsWith("pi-") && name.endsWith(".bin"))
			.map((name) => {
				const full = path.join(cacheDir, name);
				return { name, full, mtimeMs: fs.statSync(full).mtimeMs };
			})
			.sort((a, b) => b.mtimeMs - a.mtimeMs);
		for (const stale of files.slice(MAX_SAVED_SLOTS)) {
			fs.unlinkSync(stale.full);
			log("Evicted old slot file:", stale.name);
		}
	} catch (err) {
		log("Slot GC skipped:", err instanceof Error ? err.message : String(err));
	}
}

export default function (pi: ExtensionAPI) {
	// Opt-in: the extension is inert unless LLAMA_SLOT_PERSIST=1 is set in the environment.
	if (process.env.LLAMA_SLOT_PERSIST !== "1") {
		log("Disabled (set LLAMA_SLOT_PERSIST=1 to opt in)");
		return;
	}

	let restoredKey: string | null = null;
	let lastSavedEntryId: string | null = null;
	let saveInFlight = false;

	function currentKey(ctx: ExtensionContext): string | null {
		if (!isLlamaProvider(ctx.model?.provider) || !ctx.model || !ctx.sessionManager.getSessionId()) return null;
		return `${ctx.sessionManager.getSessionId()}::${ctx.model.id}`;
	}

	async function doSave(ctx: ExtensionContext, notify: boolean): Promise<void> {
		const model = ctx.model;
		if (!isLlamaProvider(model?.provider) || !model) return;
		const filename = slotFilename(ctx);
		try {
			const result = await slotAction(resolveRootUrl(ctx), "save", model.id, filename);
			lastSavedEntryId = ctx.sessionManager.getLeafId();
			restoredKey = currentKey(ctx);
			pruneOldSlots(slotCacheDir(ctx));
			const detail = `${result.n_saved ?? "?"} tokens, ${fmtMiB(result.write_mb)}`;
			log("Saved slot:", filename, detail);
			if (notify && ctx.hasUI) {
				ctx.ui.notify(`Slot saved: ${detail} -> ${filename}`, "info");
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			log("Slot save failed:", message);
			if (notify && ctx.hasUI) {
				ctx.ui.notify(`Slot save failed: ${message}`, "error");
			}
		}
	}

	async function doRestore(ctx: ExtensionContext, notify: boolean): Promise<void> {
		const model = ctx.model;
		if (!isLlamaProvider(model?.provider) || !model) return;
		const filename = slotFilename(ctx);
		if (ctx.hasUI) {
			ctx.ui.setWorkingMessage("Restoring KV slot from NVMe...");
		}
		try {
			const result = await slotAction(resolveRootUrl(ctx), "restore", model.id, filename);
			restoredKey = currentKey(ctx);
			const detail = `${result.n_restored ?? "?"} tokens, ${fmtMiB(result.read_mb)}`;
			log("Restored slot:", filename, detail);
			if (notify && ctx.hasUI) {
				ctx.ui.notify(`Slot restored: ${detail} <- ${filename}`, "info");
			}
		} catch (err) {
			// Mark as attempted so we don't retry every turn (e.g. no file for this session yet).
			restoredKey = currentKey(ctx);
			const message = err instanceof Error ? err.message : String(err);
			log("Slot restore failed (falling back to prefill):", message);
			if (notify && ctx.hasUI) {
				ctx.ui.notify(`Slot restore failed (will prefill): ${message}`, "warning");
			}
		} finally {
			if (ctx.hasUI) {
				ctx.ui.setWorkingMessage();
			}
		}
	}

	pi.on("before_provider_request", (event, ctx) => {
		if (!isLlamaProvider(ctx.model?.provider)) return;
		const payload = event.payload as Record<string, unknown> | undefined;
		if (!payload || typeof payload !== "object") return;
		// Pin every completion to slot 0 so it hits the restored KV state.
		return { ...payload, id_slot: 0, cache_prompt: true };
	});

	pi.on("before_agent_start", async (_event, ctx) => {
		if (!isLlamaProvider(ctx.model?.provider)) return;
		const key = currentKey(ctx);
		if (!key || restoredKey === key) return;
		if (ctx.sessionManager.getEntries().length === 0) return; // fresh session, nothing to restore
		await doRestore(ctx, false);
	});

	pi.on("agent_end", async (_event, ctx) => {
		if (!isLlamaProvider(ctx.model?.provider)) return;
		if (saveInFlight) return;
		const leafId = ctx.sessionManager.getLeafId();
		if (leafId === lastSavedEntryId) return; // nothing new since last save
		const usage = ctx.getContextUsage();
		if (usage?.tokens != null && usage.tokens < MIN_CONTEXT_TOKENS_FOR_SAVE) return; // avoid disk churn on tiny chats
		saveInFlight = true;
		try {
			await doSave(ctx, false);
		} finally {
			saveInFlight = false;
		}
	});

	pi.on("model_select", (_event, ctx) => {
		const key = currentKey(ctx);
		if (key !== `${ctx.sessionManager.getSessionId()}::${_event.previousModel?.id ?? ""}`) {
			restoredKey = null;
			log("Model changed; reset slot tracking");
		}
	});

	pi.on("session_start", (event, ctx) => {
		// New session, fork, or resume: start tracking fresh; before_agent_start handles restore.
		restoredKey = null;
		lastSavedEntryId = null;
		log("session_start:", event.reason);
	});

	pi.registerCommand("slot-save", {
		description: "Save the llama.cpp KV slot state to disk (NVMe)",
		handler: async (_args, ctx) => {
			if (!isLlamaProvider(ctx.model?.provider)) {
				ctx.ui.notify("slot-save: active model is not llama.cpp", "warning");
				return;
			}
			await doSave(ctx, true);
		},
	});

	pi.registerCommand("slot-restore", {
		description: "Restore the llama.cpp KV slot state from disk (NVMe)",
		handler: async (_args, ctx) => {
			if (!isLlamaProvider(ctx.model?.provider)) {
				ctx.ui.notify("slot-restore: active model is not llama.cpp", "warning");
				return;
			}
			await doRestore(ctx, true);
		},
	});

	log("Extension loaded");
}

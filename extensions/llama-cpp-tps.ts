import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import fs from "node:fs";

const LOG_FILE = "/tmp/llama-cpp-tps.log";
const STATUS_KEY = "llama-cpp-tps";
const DEBUG = process.env.LLAMA_CPP_EXTENSION_DEBUG === "1";

function log(...args: unknown[]) {
	if (!DEBUG) return;
	fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] [llama-cpp-tps] ${args.map(String).join(" ")}\n`);
}

const downArrow = "↓";
const upArrow = "↑";

interface LlamaCppTimings {
	predicted_n?: number;
	predicted_ms?: number;
	predicted_per_second?: number;
	prompt_n?: number;
	prompt_ms?: number;
	prompt_per_second?: number;
}

interface ProgressData {
	total?: number;
	cache?: number;
	processed?: number;
	time_ms?: number;
}

interface LlamaCppStreamChunk {
	timings?: LlamaCppTimings;
	prompt_progress?: ProgressData;
	choices?: Array<{
		delta?: {
			content?: string | null;
			reasoning_content?: string | null;
			reasoning?: string | null;
			tool_calls?: unknown[];
		};
	}>;
}

function isLlamaProvider(provider: string | undefined): boolean {
	return provider === "llama.cpp" || provider === "llama-cpp";
}

function calcProgressPct(prog: ProgressData): number {
	const total = prog.total ?? 0;
	const cached = prog.cache ?? 0;
	const processed = prog.processed ?? 0;
	if (total <= 0) return 0;
	if (total <= cached) return 100;
	return Math.min(100, Math.max(0, Math.round(((processed - cached) / (total - cached)) * 100)));
}

function fmtTime(ms: number | undefined): string {
	if (!ms || ms <= 0) return "";
	if (ms < 1000) return `${Math.round(ms)}ms`;
	return `${(ms / 1000).toFixed(1).replace(/\.0$/, "")}s`;
}

function formatTps(data: LlamaCppTimings): string | null {
	const predicted = data.predicted_per_second;
	const prompt = data.prompt_per_second;
	const predictedMs = data.predicted_ms;
	const promptMs = data.prompt_ms;

	if (!predicted || predicted <= 0) return null;

	const outTime = fmtTime(predictedMs);
	const inTime = fmtTime(promptMs);
	if (prompt && prompt > 0) {
		return `Out: ${downArrow}${Number(predicted).toFixed(1)} tok/s${outTime ? ` (${outTime})` : ""} | In: ${upArrow}${Number(prompt).toFixed(1)} tok/s${inTime ? ` (${inTime})` : ""}`;
	}
	return `${downArrow}${Number(predicted).toFixed(1)} tok/s${outTime ? ` (${outTime})` : ""}`;
}

export default function (pi: ExtensionAPI) {
	let showingPromptProgress = false;
	let latestTimings: LlamaCppTimings | null = null;
	let lastTpsDisplay: string | null = null;
	let lastStatusUpdateMs = 0;

	function clearPromptProgress(ctx: ExtensionContext) {
		if (!showingPromptProgress) return;
		showingPromptProgress = false;
		if (ctx.hasUI) {
			ctx.ui.setWorkingMessage();
		}
	}

	function applyStatus(ctx: ExtensionContext, throttle = false) {
		if (!latestTimings || !ctx.hasUI) return;
		const now = Date.now();
		if (throttle && now - lastStatusUpdateMs < 200) return;
		const display = formatTps(latestTimings);
		if (display && display !== lastTpsDisplay) {
			lastTpsDisplay = display;
			lastStatusUpdateMs = now;
			ctx.ui.setStatus(STATUS_KEY, display);
			log("Updated status:", display);
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		try {
			await ctx.modelRegistry.refresh({ providers: ["llama.cpp"], allowNetwork: true });
			if (!ctx.model) {
				const available = ctx.modelRegistry.getAvailable().filter((m) => m.provider === "llama.cpp");
				if (available.length > 0) {
					pi.setModel(available[0]);
				}
			}
		} catch (err) {
			log("Catalog refresh skipped:", err instanceof Error ? err.message : String(err));
		}
	});

	pi.on("before_provider_request", (event, ctx) => {
		if (!isLlamaProvider(ctx.model?.provider)) return;
		const payload = event.payload as Record<string, unknown> | undefined;
		if (!payload || typeof payload !== "object") return;
		log("Injecting timings_per_token + return_progress for", ctx.model?.provider, ctx.model?.id);
		return { ...payload, timings_per_token: true, return_progress: true };
	});

	pi.on("provider_stream_event", (event, ctx) => {
		if (!isLlamaProvider(event.provider)) return;
		const chunk = event.data as LlamaCppStreamChunk | undefined;
		if (!chunk || typeof chunk !== "object") return;

		if (chunk.prompt_progress) {
			const pct = calcProgressPct(chunk.prompt_progress);
			log("Prompt progress:", chunk.prompt_progress.processed, "/", chunk.prompt_progress.total, `(${pct}%)`);
			if (pct < 100 && ctx.hasUI) {
				showingPromptProgress = true;
				ctx.ui.setWorkingMessage(`Working... | Prompt Processing ${pct}%`);
			} else if (pct >= 100) {
				clearPromptProgress(ctx);
			}
		}

		const delta = chunk.choices?.[0]?.delta;
		if (
			showingPromptProgress &&
			delta &&
			(delta.content || delta.reasoning_content || delta.reasoning || (delta.tool_calls && delta.tool_calls.length > 0))
		) {
			clearPromptProgress(ctx);
		}

		if (chunk.timings) {
			latestTimings = chunk.timings;
			log("Captured timings:", JSON.stringify(chunk.timings));
			applyStatus(ctx, true);
		}
	});

	pi.on("message_end", (event, ctx) => {
		if (event.message.role !== "assistant") return;
		clearPromptProgress(ctx);
		applyStatus(ctx);
	});

	pi.on("turn_end", (_event, ctx) => {
		clearPromptProgress(ctx);
		applyStatus(ctx);
	});

	pi.on("model_select", (_event, ctx) => {
		latestTimings = null;
		lastTpsDisplay = null;
		if (ctx.hasUI) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
		}
	});

	pi.on("session_shutdown", (_event, ctx) => {
		showingPromptProgress = false;
		latestTimings = null;
		lastTpsDisplay = null;
		if (ctx.hasUI) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
		}
	});

	log("Extension loaded");
}

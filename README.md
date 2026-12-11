# [Pi](https://github.com/earendil-works/pi) extension for [llama.cpp](https://github.com/ggml-org/llama.cpp)

[![npm version](https://badge.fury.io/js/@kushagharahi%2Fpi-llama-extensions.svg)](https://badge.fury.io/js/@kushagharahi%2Fpi-llama-extensions)

## Features
- Performance metrics in the Pi TUI (via Pi's `provider_stream_event` hook — no `fetch` monkey-patching)
  - Live **Prompt Processing %** indicator while prefilling context
  - **Tokens/second** (`Out` decode + `In` prompt eval) in the status footer
- **NVMe KV-slot persistence** (opt-in, `LLAMA_SLOT_PERSIST=1`): saves/restores the quantized KV + DeltaNet slot state to `.slot-cache/` across `llama-server` restarts, so resumed long sessions skip re-prefill. Adds `/slot-save` and `/slot-restore` commands.

> **Note:** Router model auto-discovery (`llama-cpp-auto.ts` in v0.1.0) is now built directly into `@earendil-works/pi-coding-agent` (`builtin:llama.cpp`) via `LLAMA_BASE_URL` and `/llama`.

![tok/s and prompt processing %](screenshot.png)

## Quick start
```bash
pi install npm:@kushagharahi/pi-llama-extensions
```

Point Pi at your `llama-server` router:
```bash
export LLAMA_BASE_URL=http://127.0.0.1:8080
pi
```

## KV-slot persistence (opt-in)
Requires `llama-server` started with [`--slot-save-path`](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md#common-params) pointing at an existing directory — e.g. `slot-save-path = ./.slot-cache` in the [`--models-preset`](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md#model-presets) `models.ini` under `[*]`. The directory must exist before the server boots (it throws otherwise), and must NOT live inside your `--models-dir`, which is scanned for GGUF models. Save/restore is driven through the `/slots/:id_slot?action=save|restore` endpoint documented in the [server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md).

```bash
export LLAMA_SLOT_PERSIST=1
pi
```

When enabled: completions are pinned to slot 0 (`id_slot: 0`, `cache_prompt: true`), resumed sessions auto-restore their KV slot from `.slot-cache/pi-<session>__<model>.bin`, and finished runs auto-save (contexts ≥ 1024 tokens, max 5 files kept). Manual control: `/slot-save`, `/slot-restore`. Tune the cache dir with `LLAMA_SLOT_CACHE_DIR`.

## Debug
Set `LLAMA_CPP_EXTENSION_DEBUG=1` to enable verbose logging to `/tmp/llama-cpp-tps.log`, and `LLAMA_CPP_SLOTS_DEBUG=1` for `/tmp/llama-cpp-slots.log`.
